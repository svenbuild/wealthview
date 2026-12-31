// Kraken ledger rows to normalized entries (DESIGN.md 3.1).
import Big from 'big.js';
import type { RawEntry, RawEntryKind } from '@wealthview/shared';
import { compareText } from '../../engine/lists';
import { decimalOf } from '../common';
import { mapAsset } from './assets';

/** Kraken has a single spot account per key. */
export const SPOT_ACCOUNT = 'spot';
/** The money put up for futures contracts. Kraken names neither its balance nor the open contracts to a spot key. */
export const FUTURES_ACCOUNT = 'futures';
/** Row types of the futures account start with this. */
const FUTURES = 'derivatives';

/** One row of `Ledgers` (`result.ledger[<ledger id>]`). */
export interface LedgerRow {
  refid: string;
  /** Unix seconds with fraction. */
  time: number;
  type: string;
  subtype?: string;
  aclass?: string;
  asset: string;
  amount: string;
  fee: string;
  balance?: string;
}

export interface LedgerGroup {
  /** Time of the earliest leg; decides the order. */
  time: string;
  refid: string;
  entries: RawEntry[];
}

const TRADE_TYPES = new Set(['trade', 'spend', 'receive', 'conversion', 'collateralconversion', `${FUTURES}flexconversion`]);
const INCOME_TYPES = new Set(['staking', 'reward', 'dividend']);
/**
 * Moves between spot, staking and Earn inside the same account, of type `transfer` or `earn`. The API sends
 * them as type transfer: spottostaking, stakingfromspot, stakingtospot, autoallocation (Earn auto allocation to and
 * from the .F balance) and migration (ETH2.S to ETH2.S).
 */
const INTERNAL_SUBTYPES = new Set([
  'spottostaking',
  'stakingfromspot',
  'stakingtospot',
  'spotfromstaking',
  'allocation',
  'deallocation',
  'autoallocation',
  'migration',
]);
/** Longest time between the two halves of a move that Kraken booked under two refids. */
export const SPLIT_MOVE_MS = 5 * 60 * 1000;

/** The subtype of the other half of a move booked under two refids: the spot side and the staking side. */
const OTHER_HALF: Record<string, string> = {
  spottostaking: 'stakingfromspot',
  stakingfromspot: 'spottostaking',
  stakingtospot: 'spotfromstaking',
  spotfromstaking: 'stakingtospot',
};

/** What a futures booking was. */
const FUTURES_NOTES: Record<string, string> = {
  [`${FUTURES}crossexchangetransfer`]: 'Futures: collateral',
  [`${FUTURES}flexconversion`]: 'Futures: changed to pay a cost',
  [`${FUTURES}fundingratechange`]: 'Futures: funding',
  [`${FUTURES}interestpayment`]: 'Futures: interest',
  [`${FUTURES}futurestrade`]: 'Futures: contract traded',
};

/** Entry kind of a ledger row from its type and subtype; unknown activity (margin, rollover, NFT, ...) is an adjustment. */
export function entryKind(type: string, subtype = '', amount = ''): RawEntryKind {
  const sub = subtype.toLowerCase();
  if (TRADE_TYPES.has(type)) return 'trade';
  if (type === 'deposit' || type === 'withdrawal') return type;
  const out = amount.startsWith('-');
  // To the futures account and back: a transfer between two own accounts.
  if (type === `${FUTURES}crossexchangetransfer` || (type === 'transfer' && sub.includes('futures'))) return out ? 'withdrawal' : 'deposit';
  // Funding, interest and what a contract made: a cost or a gain.
  if (type.startsWith(FUTURES)) return out ? 'fee' : 'income';
  if (INCOME_TYPES.has(type) || (type === 'earn' && sub === 'reward')) return 'income';
  if ((type === 'transfer' || type === 'earn') && INTERNAL_SUBTYPES.has(sub)) return 'internal';
  return 'adjustment';
}

/** Decimal string without exponent and trailing zeros. */
function decimal(value: string): string {
  return new Big(value).toFixed();
}

export function ledgerTime(seconds: number): string {
  return new Date(Math.round(seconds * 1000)).toISOString();
}

/** Futures rows come without a refid of their own: the two sides of a conversion share their time, any other row stands alone. */
const groupOf = (ledgerId: string, row: LedgerRow) =>
  !row.type.startsWith(FUTURES) ? row.refid : row.type === `${FUTURES}flexconversion` ? `${FUTURES}:${row.time}` : ledgerId;

/** The principal leg of a row plus a `fee` leg (`<ledger id>:fee`) when the row has a fee. KFEE rows give nothing. */
function rowToEntries(ledgerId: string, row: LedgerRow): RawEntry[] {
  const asset = mapAsset(row.asset);
  if (asset === null) return [];
  const futures = row.type.startsWith(FUTURES);
  const base = {
    accountExternalId: futures ? FUTURES_ACCOUNT : SPOT_ACCOUNT,
    time: ledgerTime(row.time),
    groupId: groupOf(ledgerId, row),
    asset,
    ...(futures ? { note: FUTURES_NOTES[row.type] ?? 'Futures' } : {}),
    raw: { id: ledgerId, ...row },
  };
  const entries: RawEntry[] = [];
  const amount = decimalOf('Kraken', row.amount, 'amount');
  // A row with amount 0 only carries a fee (or nothing); it gets no principal leg.
  if (!amount.eq(0)) entries.push({ ...base, externalId: ledgerId, kind: entryKind(row.type, row.subtype, row.amount), amount: decimal(row.amount) });
  const fee = decimalOf('Kraken', row.fee || '0', 'fee');
  // One of a contract stands alone: beside the gain it would look like a fee of staking.
  if (!fee.eq(0)) entries.push({ ...base, ...(futures ? { groupId: `${ledgerId}:fee` } : {}), externalId: `${ledgerId}:fee`, kind: 'fee', amount: fee.neg().toFixed() });
  return entries;
}

/**
 * True when the group looks incomplete: a single Kraken row of a kind that comes in pairs (a trade leg, or one side
 * of an internal move), whose other row may still follow. Deposits, withdrawals, rewards and adjustments are single rows.
 */
export function looksIncomplete(group: LedgerGroup): boolean {
  const row = group.entries[0]!.raw as LedgerRow;
  const rows = new Set(group.entries.map((entry) => (entry.raw as { id: string }).id));
  const kind = entryKind(row.type, row.subtype);
  return rows.size === 1 && (kind === 'trade' || kind === 'internal');
}

/** Groups rows by refid and orders the groups oldest first (then by refid), legs by time and id. */
export function groupLedger(rows: Map<string, LedgerRow>): LedgerGroup[] {
  const groups = new Map<string, LedgerGroup>();
  for (const [ledgerId, row] of rows) {
    for (const entry of rowToEntries(ledgerId, row)) {
      const group = groups.get(entry.groupId);
      if (!group) groups.set(entry.groupId, { time: entry.time, refid: entry.groupId, entries: [entry] });
      else {
        group.entries.push(entry);
        if (entry.time < group.time) group.time = entry.time;
      }
    }
  }
  for (const { entries } of groups.values()) {
    // The other side of a tiny futures conversion can round to nothing: a cost or a gain then, no trade.
    if (entries.length === 1 && entries[0]!.accountExternalId === FUTURES_ACCOUNT && entries[0]!.kind === 'trade') entries[0]!.kind = entries[0]!.amount.startsWith('-') ? 'fee' : 'income';
  }
  const joined = joinSplitMoves([...groups.values()].sort(compareGroupKey));
  for (const group of joined) {
    group.entries.sort((a, b) => compareText(a.time, b.time) || compareText(a.externalId, b.externalId));
  }
  return joined;
}

interface HalfMove {
  group: LedgerGroup;
  asset: string;
  total: Big;
  subtype: string;
}

/**
 * A group that is one half of a spot/staking move: only `internal` legs (besides fees) of one asset and one of the
 * subtypes in OTHER_HALF, not summing to zero.
 */
function halfMove(group: LedgerGroup): HalfMove | null {
  const legs = group.entries.filter((entry) => entry.kind !== 'fee');
  const subtypeOf = (entry: (typeof legs)[number]) => ((entry.raw as LedgerRow).subtype ?? '').toLowerCase();
  const first = legs[0];
  if (!first || !OTHER_HALF[subtypeOf(first)]) return null;
  if (legs.some((entry) => entry.kind !== 'internal' || entry.asset !== first.asset || subtypeOf(entry) !== subtypeOf(first))) return null;
  const total = legs.reduce((sum, entry) => sum.plus(entry.amount), new Big(0));
  return total.eq(0) ? null : { group, asset: first.asset, total, subtype: subtypeOf(first) };
}

/**
 * Older spot/staking moves come as two refids, one per side (spottostaking -X ETH from XETH.F, then some
 * seconds later stakingfromspot +X ETH into ETH2.S). Alone each half would not balance. The later half joins the group of the
 * earlier one when it is the other side (OTHER_HALF), moves the same asset by the opposite amount, comes within
 * 5 minutes and exactly one earlier half fits; with two candidates nothing is joined. Groups must be sorted oldest first.
 */
function joinSplitMoves(groups: LedgerGroup[]): LedgerGroup[] {
  const open: HalfMove[] = [];
  const result: LedgerGroup[] = [];
  for (const group of groups) {
    const half = halfMove(group);
    const matches = half
      ? open.filter(
          (item) =>
            item.subtype === OTHER_HALF[half.subtype] &&
            item.asset === half.asset &&
            item.total.plus(half.total).eq(0) &&
            Date.parse(group.time) - Date.parse(item.group.time) <= SPLIT_MOVE_MS,
        )
      : [];
    if (matches.length === 1) {
      const match = matches[0]!;
      match.group.entries.push(...group.entries.map((entry) => ({ ...entry, groupId: match.group.refid })));
      open.splice(open.indexOf(match), 1);
      continue;
    }
    if (half) open.push(half);
    result.push(group);
  }
  return result;
}

interface GroupKey {
  time: string;
  refid: string;
}

function compareGroupKey(a: GroupKey, b: GroupKey): number {
  return compareText(a.time, b.time) || compareText(a.refid, b.refid);
}

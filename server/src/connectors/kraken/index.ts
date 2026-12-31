// Kraken connector (DESIGN.md 3.1): read-only key, balances from BalanceEx, entries from Ledgers.
import Big from 'big.js';
import type { Connector, EntryPage, FetchStart, RawAccount, RawBalance, RawEntry, SyncContext } from '@wealthview/shared';
import { decimalOf } from '../common';
import { testFailed } from '../errors';
import { assetInfo, mapAsset } from './assets';
import { createClient, HISTORY_COST, type ClientOptions, type KrakenClient } from './client';
import { checkKeyInfo, type ApiKeyInfo, type KeyCheck } from './keyInfo';
import { checkFuturesKey, futuresBalances, hasFuturesKey, POSITION_IDS, positionEntries, readFutures, type FuturesState } from './futures';
import { groupLedger, ledgerTime, looksIncomplete, SPLIT_MOVE_MS, FUTURES_ACCOUNT, SPOT_ACCOUNT, type LedgerGroup, type LedgerRow } from './ledger';

/**
 * Checkpoint: end of the last finished window (the next window starts one day before it, for late settlements), the
 * history limits of the key that read it and the mapping version. When the limits change (e.g. a new key without
 * query_from), the next sync is a full backfill, so history the old key could not see is read. So is a checkpoint of
 * an older mapping: the upserts then store every row with the current mapping.
 */
export interface KrakenCheckpoint {
  lastTime: string;
  queryFrom: string | null;
  queryTo: string | null;
  mapping: number;
}

/**
 * Raise by one whenever `assets.ts` or `ledger.ts` map a row differently (kind, asset, group), so stored rows are read
 * again. 2: transfer/autoallocation and migration are internal, .HOLD and bonded staking codes map to the base asset,
 * split spot/staking moves share one group (November 2026). 3: futures rows have an account and
 * kinds of their own (December 2026).
 */
export const MAPPING_VERSION = 3;

/**
 * Position inside a window that is still being read: every row read so far (newest first, so they cover the window
 * from its end down to the oldest of them). Saved with each progress page, so a restart reads on from there instead of
 * from the end again. Rows at the oldest second are asked for again (the end filter is inclusive) and kept once.
 */
interface KrakenCursor {
  rows: Record<string, LedgerRow>;
  /** Mapping version and key limits the window was started with: a full re-read after a mapping change resumes too. */
  mapping: number;
  queryFrom: string | null;
  queryTo: string | null;
}

/** Start of a full backfill (Kraken opened in 2013). */
const HISTORY_START = '2013-01-01T00:00:00.000Z';
const OVERLAP_MS = 24 * 60 * 60 * 1000;
/**
 * A lone row of a trade or move starting this close to the window end is held back: its other row may lie after the
 * end. The next window starts a day earlier and emits the group complete. Complete groups and single-row entries
 * (deposits, withdrawals, rewards) are emitted at once, so reconciliation does not see them missing.
 */
const HOLD_BACK_MS = 15 * 60 * 1000;
/** A page of the ledger is saved when the rows grew by this factor: each one up to 2,500 rows. */
const SAVE_AFTER = 1.02;
/** Entries per emitted page; a group is never split, so a page can be a bit larger. */
const PAGE_SIZE = 500;

interface LedgersResult {
  ledger?: unknown;
  /** Left out (or null) on the last page. */
  cursor?: { next?: unknown } | null;
  /** Null with with_cursor; a number means Kraken ignored with_cursor. */
  count?: number | null;
}

/** Next cursor of a Ledgers answer, null on the last page; throws on a shape that could end the window wrongly. */
function nextCursor(result: LedgersResult, rowsRead: number): string | null {
  const cursor: unknown = result.cursor;
  if (cursor !== undefined && cursor !== null && (typeof cursor !== 'object' || Array.isArray(cursor))) {
    throw new Error('Kraken Ledgers answer has an invalid cursor');
  }
  const next = result.cursor?.next;
  if (next !== undefined && next !== null && typeof next !== 'string') throw new Error('Kraken Ledgers answer has an invalid cursor');
  if (!next && typeof result.count === 'number' && rowsRead < result.count) throw new Error('Kraken Ledgers answer has no cursor before the last entry');
  return next || null;
}

type BalanceExResult = Record<string, { balance: string | number }>;

function unixSeconds(iso: string): string {
  return String(Math.floor(Date.parse(iso) / 1000));
}

/** True when a saved checkpoint or cursor was read with the current mapping and the same key limits. */
function readTheSame(value: unknown, check: KeyCheck): boolean {
  const saved = value as Partial<KrakenCheckpoint & KrakenCursor> | null;
  return saved?.mapping === MAPPING_VERSION && saved.queryFrom === check.queryFrom && saved.queryTo === check.queryTo;
}

/** The checkpoint if it is complete and was read with the same key limits; else null (full backfill). */
function usableCheckpoint(value: unknown, check: KeyCheck): KrakenCheckpoint | null {
  const last = value as Partial<KrakenCheckpoint> | null;
  if (!last || typeof last.lastTime !== 'string' || !Number.isFinite(Date.parse(last.lastTime))) return null;
  if (!readTheSame(last, check)) return null;
  return last as KrakenCheckpoint;
}

/** The rows of a saved cursor, or an empty map when there is none or it cannot be read (the window starts over). */
function savedRows(cursor: unknown): Map<string, LedgerRow> {
  const rows = (cursor as Partial<KrakenCursor> | null)?.rows;
  if (typeof rows !== 'object' || rows === null || Array.isArray(rows)) return new Map();
  return new Map(Object.entries(rows).filter(([, row]) => typeof row?.time === 'number' && Number.isFinite(row.time)));
}

/** Asks `GetApiKeyInfo` and checks the answer (permissions, expiry, history limits). */
async function checkKey(ctx: SyncContext, call: KrakenClient): Promise<KeyCheck> {
  return checkKeyInfo(await call<ApiKeyInfo>('GetApiKeyInfo'), ctx.now());
}

const refusedKey = (problems: string[]) => `The Kraken key cannot be used: ${problems.join('; ')}`;

/** Key check before every sync call (cost +1): refuses keys with more than read permissions. */
async function usableKey(ctx: SyncContext, options: ClientOptions): Promise<{ call: KrakenClient; check: KeyCheck }> {
  const call = createClient(ctx, options);
  const check = await checkKey(ctx, call);
  if (check.problems.length > 0) throw new Error(refusedKey(check.problems));
  return { call, check };
}

/**
 * Reads every ledger row of the window (newest first, 50 per call) into `rows`; yields an empty progress page per
 * call that carries all rows read so far as the cursor, so the UI shows how far a long backfill is and a restart goes
 * on from the oldest row read. Rows already in `rows` (a resumed window) are not asked for again.
 */
async function* readWindow(
  ctx: SyncContext,
  call: KrakenClient,
  window: { from: string; to: string },
  start: string,
  rows: Map<string, LedgerRow>,
  check: KeyCheck,
): AsyncGenerator<EntryPage> {
  let next: string | null = null;
  const seen = new Set<string>();
  // A resumed window goes on at the oldest row read. Row times have fractions and end is inclusive, so it asks up to
  // the next full second: every row of the oldest second comes again (kept once by id), none older is missed.
  // A loop, not Math.min(...rows): a very large ledger would pass more arguments than a call takes.
  let oldest = Infinity;
  for (const row of rows.values()) if (row.time < oldest) oldest = row.time;
  const end = rows.size > 0 ? String(Math.min(Math.floor(oldest) + 1, Number(unixSeconds(window.to)))) : unixSeconds(window.to);
  let saved = rows.size;
  /** Rows this read returned: Kraken's `count` describes them, not the rows saved before a restart. */
  const returned = new Set<string>();
  do {
    // start is exclusive: one second earlier keeps a row at exactly the start (e.g. at query_from).
    const params: Record<string, string> = { with_cursor: 'true', start: String(Number(unixSeconds(start)) - 1), end };
    if (next) params.cursor = next;
    const result: LedgersResult = await call<LedgersResult>('Ledgers', params, HISTORY_COST);
    // A malformed answer must never end the window: that would store a checkpoint over history never read.
    if (typeof result.ledger !== 'object' || result.ledger === null || Array.isArray(result.ledger)) {
      throw new Error('Kraken Ledgers answer has no ledger');
    }
    for (const [id, row] of Object.entries(result.ledger as Record<string, LedgerRow>)) {
      rows.set(id, row);
      returned.add(id);
    }
    next = nextCursor(result, returned.size);
    if (next !== null && seen.has(next)) throw new Error('Kraken Ledgers returned a cursor twice');
    if (next !== null) seen.add(next);
    ctx.signal.throwIfAborted();
    // Every page saves all rows again: with many of them only now and then, else a large account writes gigabytes.
    if (next && rows.size >= saved * SAVE_AFTER) {
      saved = rows.size;
      const cursor: KrakenCursor = { rows: Object.fromEntries(rows), mapping: MAPPING_VERSION, queryFrom: check.queryFrom, queryTo: check.queryTo };
      yield { window, entries: [], cursor, windowDone: false, progress: { done: rows.size, label: 'Kraken ledger entries read' } };
    }
  } while (next);
}

/**
 * Emits the groups oldest first, in pages that never split a group; the last page ends the window. Every page keeps
 * the rows as the cursor, so a restart while pages are sent does not read the window again.
 */
function* emitWindow(
  ctx: SyncContext,
  window: { from: string; to: string },
  groups: LedgerGroup[],
  cursor: KrakenCursor,
  checkpoint: KrakenCheckpoint,
): Generator<EntryPage> {
  let index = 0;
  do {
    ctx.signal.throwIfAborted();
    const entries: RawEntry[] = [];
    while (index < groups.length && (entries.length === 0 || entries.length + groups[index]!.entries.length <= PAGE_SIZE)) {
      entries.push(...groups[index++]!.entries);
    }
    const page: EntryPage = {
      window,
      entries,
      cursor,
      windowDone: index >= groups.length,
      progress: { done: index, total: groups.length, label: 'Kraken ledger groups' },
      assets: [...new Set(entries.map((entry) => entry.asset))].map(assetInfo),
    };
    if (page.windowDone) page.checkpoint = checkpoint;
    yield page;
  } while (index < groups.length);
}

export function createKrakenConnector(options: ClientOptions = {}): Connector {
  /** What the futures account holds, read once per sync: its balances and its entries tell the same moment. */
  const futures = new WeakMap<SyncContext, Promise<FuturesState>>();
  const spotBalances = new WeakMap<SyncContext, RawBalance[]>();
  const futuresOf = (ctx: SyncContext) => {
    const known = futures.get(ctx) ?? readFutures(ctx);
    futures.set(ctx, known);
    return known;
  };

  async function* fetchEntries(ctx: SyncContext, start: FetchStart): AsyncIterable<EntryPage> {
    const { call, check } = await usableKey(ctx, options);
    const last = usableCheckpoint(start.checkpoint, check);
    // One window: all history on the first sync or after the key's limits changed (also a saved window is then
    // dropped, it was planned for the old limits), else from one day before the last window's end up to now.
    // A window of a full re-read after a mapping change (old checkpoint, cursor of the current mapping) resumes as well.
    const resume = start.window && (last !== null || readTheSame(start.cursor, check)) ? start.window : null;
    const window = resume ?? {
      // Never from the future: the clock may have been ahead at the last sync.
      from: last ? new Date(Math.min(Date.parse(last.lastTime), ctx.now().getTime()) - OVERLAP_MS).toISOString() : HISTORY_START,
      to: ctx.now().toISOString(),
    };
    // A key with query_from cannot ask for older history.
    const queryStart = check.queryFrom && check.queryFrom > window.from ? check.queryFrom : window.from;
    // Ledgers pages come newest first; the window is read completely before anything is emitted, so pages go oldest
    // first and a refid cut at a Kraken page end is always complete. A window resumed after a restart goes on from
    // the rows its cursor saved, then is emitted from its start (upserts make a second emit harmless).
    // Saved rows are reused only when read with the same mapping and key limits (another key may see other rows).
    const rows = resume && readTheSame(start.cursor, check) ? savedRows(start.cursor) : new Map<string, LedgerRow>();
    // Five minutes before the window are read as well, so the earlier half of a move split under two refids (ledger.ts)
    // is there to join a later half inside the window. Groups entirely before the window were emitted by the last one.
    const context = new Date(Date.parse(queryStart) - SPLIT_MOVE_MS).toISOString();
    const readFrom = check.queryFrom && check.queryFrom > context ? check.queryFrom : context;
    yield* readWindow(ctx, call, window, readFrom, rows, check);
    // Only a live end moves; when query_to ends what the key can read, a cut group can never complete and is kept.
    const liveEnd = !check.queryTo || check.queryTo > window.to;
    const holdBackFrom = new Date(Date.parse(window.to) - HOLD_BACK_MS).toISOString();
    const groups = groupLedger(rows).filter(
      (group) => group.entries.some((entry) => entry.time >= window.from) && (!liveEnd || group.time < holdBackFrom || !looksIncomplete(group)),
    );
    const cursor: KrakenCursor = { rows: Object.fromEntries(rows), mapping: MAPPING_VERSION, queryFrom: check.queryFrom, queryTo: check.queryTo };
    // The ledger and the spot balances come in even when the futures cannot be read; the run says so at its end.
    let futuresError: unknown = null;
    const known = ctx.knownIds(FUTURES_ACCOUNT, POSITION_IDS);
    const tradedAt = [...rows.values()].filter((row) => row.type === 'derivativesfuturestrade').reduce((last, row) => Math.max(last, row.time), 0);
    const positions = (state: Pick<FuturesState, 'time' | 'positions'>) => positionEntries(state, known, tradedAt ? ledgerTime(tradedAt) : null);
    try {
      // Without a key nobody says any more what a position is worth: it goes.
      const page = hasFuturesKey(ctx) ? positions(await futuresOf(ctx)) : known.length > 0 ? positions({ time: ctx.now().toISOString(), positions: [] }) : null;
      if (page) yield { window, ...page, cursor, windowDone: false };
    } catch (error) {
      futuresError = error;
      yield { window, entries: [], balances: spotBalances.get(ctx) ?? [], cursor, windowDone: false };
    }
    // While the futures fail, the next run reads this time again: a position closed meanwhile is booked at its trade.
    yield* emitWindow(ctx, window, groups, cursor, { lastTime: futuresError && last ? last.lastTime : window.to, queryFrom: check.queryFrom, queryTo: check.queryTo, mapping: MAPPING_VERSION });
    if (futuresError) throw futuresError;
  }

  return {
    kind: 'kraken',
    displayName: 'Kraken',
    configFields: [
      { key: 'apiKey', label: 'API key', type: 'text', secret: true, required: true },
      {
        key: 'apiSecret',
        label: 'Private key',
        type: 'text',
        secret: true,
        required: true,
        help: 'Read-only key: Funds "Query", Data "Query ledger entries", Orders and trades "Query closed orders & trades". Nothing else. An IP allowlist with the server IP is recommended.',
      },
      {
        key: 'futuresKey',
        label: 'Futures: public key (only for open futures positions)',
        type: 'text',
        secret: true,
        removableAs: 'Futures key',
        help: 'Shows what an open position has made or lost. Kraken Pro, Settings, API, at the bottom "Futures trading API", Create API key: General API "Read only", Withdrawal API "No access".',
      },
      { key: 'futuresSecret', label: 'Futures: private key', type: 'text', secret: true, removableAs: 'Futures key' },
    ],

    async test(ctx) {
      try {
        const check = await checkKey(ctx, createClient(ctx, options));
        const problems = [...(check.problems.length > 0 ? [refusedKey(check.problems)] : []), ...(hasFuturesKey(ctx) ? await checkFuturesKey(ctx) : [])];
        if (problems.length > 0) return { ok: false, message: problems.join('. '), warnings: check.warnings };
        return { ok: true, message: `Kraken key works and is read-only${hasFuturesKey(ctx) ? ', the Futures key too' : ''}`, warnings: check.warnings };
      } catch (error) {
        return testFailed(ctx, 'Kraken', error);
      }
    },

    async checkSettings(ctx) {
      await usableKey(ctx, options);
      const problems = hasFuturesKey(ctx) ? await checkFuturesKey(ctx) : [];
      if (problems.length > 0) throw new Error(problems.join('; '));
    },

    async listAccounts(ctx): Promise<RawAccount[]> {
      const { check } = await usableKey(ctx, options);
      const account = { type: 'exchange', chain: null, historyComplete: !check.restricted } as const;
      return [
        { ...account, externalId: SPOT_ACCOUNT, name: 'Kraken' },
        { ...account, externalId: FUTURES_ACCOUNT, name: 'Kraken Futures', balanceUnknown: !hasFuturesKey(ctx) },
      ];
    },

    async fetchBalances(ctx): Promise<RawBalance[]> {
      const { call, check } = await usableKey(ctx, options);
      const result = await call<BalanceExResult>('BalanceEx');
      // A report or balance that cannot be read must fail the sync: counted as 0 it would look like a drift.
      if (typeof result !== 'object' || result === null || Array.isArray(result)) throw new Error('Kraken sent an unreadable balance report');
      // Codes of the same asset (ETH, ETH.S, ETH2.S) are summed into one row.
      const totals = new Map<string, Big>();
      for (const [code, item] of Object.entries(result)) {
        const asset = mapAsset(code);
        if (asset === null) continue;
        const balance = decimalOf('Kraken', item?.balance, `balance for ${code}`);
        totals.set(asset, (totals.get(asset) ?? new Big(0)).plus(balance));
      }
      const time = ctx.now().toISOString();
      const spot = [...totals].map(([asset, amount]) => ({
        accountExternalId: SPOT_ACCOUNT,
        asset,
        amount: amount.toFixed(),
        time,
        // A key with query_from/query_to cannot see all entries, so its balance cannot be reconciled.
        aligned: !check.restricted,
        assetInfo: assetInfo(asset),
      }));
      spotBalances.set(ctx, spot);
      return hasFuturesKey(ctx) ? [...spot, ...futuresBalances(await futuresOf(ctx))] : spot;
    },

    fetchEntries,
  };
}

export const krakenConnector: Connector = createKrakenConnector();

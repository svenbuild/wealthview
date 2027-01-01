// The statement a user downloads in the Revolut app (Statement, Excel): the bookings of one or more currencies as CSV.
// Amount and fee are apart, the balance is the one after both. Other languages have other words in the same columns.
import Big from 'big.js';
import { FIAT_CURRENCIES, HELD_BEFORE_NOTE, pairHint, type ImportResult, type RawAccount, type RawEntry, type SyncContext } from '@wealthview/shared';
import { groupBy } from '../../engine/lists';
import { rowsOf, TAKE_ORIGINAL, textOf } from '../csv';
import { exchangePair, MAIN } from './convert';

/** Ids of bookings from a file start with it: `csv:<started>:<currency>:<number>`. */
export const FILE_IDS = 'csv:';
const START_IDS = `${FILE_IDS}start:`;
const POTS = 'statement:';

const COLUMNS = 10;
const TIME = /^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d(?::\d\d)?)$/;
/** Product of an account beside the main one: savings, a pocket or a deposit, in the languages of the app. */
const POT = /sav|pocket|vault|deposit|spar|tresor|einlage|épargne|epargne|coffre|risparm|deposito|ahorr|hucha|poupan/i;
/** Never booked, or taken back. */
const UNDONE = /revert|declin|fail|rückg|abgelehnt|annul|refus|rifiut/i;

interface Row {
  type: string;
  product: string;
  /** ISO times. */
  started: string;
  completed: string;
  text: string;
  /** What it changed: the amount without the fee. */
  change: Big;
  currency: string;
  balance: Big;
}

const isStatement = (rows: string[][]) => {
  const [head, first] = rows;
  if (!head || head.length < COLUMNS) return false;
  if (head[0] === 'Type' && head[1] === 'Product' && head[2] === 'Started Date') return true;
  // In another language the head has other words: the first booking tells.
  return first !== undefined && first.length >= COLUMNS && /^\d/.test(first[2]!) && /^[A-Z]{3}$/.test(first[7]!) && /^-?\d/.test(first[5]!) && /^-?\d/.test(first[6]!);
};

export const isStatementFile = (data: Uint8Array): boolean => isStatement(rowsOf(textOf(data.subarray(0, 4000))));

function timeOf(cell: string): string {
  const [, day, time] = TIME.exec(cell.trim()) ?? [];
  if (!day) throw new Error(`The day "${cell.slice(0, 30)}" was not understood. ${TAKE_ORIGINAL}`);
  return new Date(`${day}T${time!.length === 5 ? `${time}:00` : time}Z`).toISOString();
}

function numberOf(cell: string): Big {
  if (!/^-?\d+(\.\d+)?$/.test(cell.trim())) throw new Error(`The amount "${cell.slice(0, 30)}" was not understood. ${TAKE_ORIGINAL}`);
  return new Big(cell.trim());
}

/** The booked rows, in the order of the file. */
function rowsIn(data: Uint8Array): Row[] {
  const cells = rowsOf(textOf(data));
  if (!isStatement(cells)) throw new Error('This is not a Revolut statement (in the app: the account, More, Statement, Excel)');
  return cells.slice(1).flatMap((row): Row[] => {
    const [type, product, started, completed, text, amount, fee, currency, state, balance] = row as [string, string, string, string, string, string, string, string, string, string];
    if (row.length < COLUMNS) throw new Error('A line of the file is cut off. Download the statement again');
    // Without its day or balance it is not booked yet.
    if (completed.trim() === '' || balance.trim() === '' || UNDONE.test(state)) return [];
    return [{ type: type.trim().toUpperCase().replaceAll(' ', '_'), product: product.trim(), started: timeOf(started), completed: timeOf(completed), text: text.trim(), change: numberOf(amount).minus(numberOf(fee)), currency: currency.trim(), balance: numberOf(balance) }];
  });
}

const accountOf = (product: string): RawAccount => {
  const own = POT.test(product);
  return { externalId: own ? `${POTS}${product.toLowerCase()}` : MAIN, name: own ? `Revolut ${product}` : 'Revolut', type: 'bank', chain: null, historyComplete: true };
};

/** The last booked one. Of several in one second it is the one no other goes on from. */
function lastOf(rows: Row[]): Row {
  const time = rows.map((row) => row.completed).sort().at(-1)!;
  const newest = rows.filter((row) => row.completed === time);
  return newest.find((row) => !newest.some((next) => next !== row && next.balance.minus(next.change).eq(row.balance))) ?? newest.at(-1)!;
}

const SINGLE_KINDS: Record<string, RawEntry['kind']> = { FEE: 'fee', CHARGE: 'fee', INTEREST: 'income', REWARD: 'income', CASHBACK: 'income' };

/** What an exchange was against; null: the file does not say. */
function exchangedWith(row: Row, rows: Row[]): string | null {
  const named = /\b([A-Z]{3,5})$/.exec(row.text)?.[1];
  if (named && named !== row.currency) return named;
  return rows.find((other) => other.type === 'EXCHANGE' && other.started === row.started && other.currency !== row.currency)?.currency ?? null;
}

function entryOf(row: Row, rows: Row[], id: string): RawEntry {
  const base = { accountExternalId: accountOf(row.product).externalId, externalId: id, time: row.completed, asset: row.currency, amount: row.change.toFixed(), note: row.text, raw: null };
  if (row.type === 'EXCHANGE') {
    const other = exchangedWith(row, rows);
    // The other currency may come with its own statement: the time both have joins them.
    if (other === null || FIAT_CURRENCIES.has(other)) return { ...base, groupId: `${FILE_IDS}${row.started}:exchange`, kind: 'trade' };
  }
  const moved = row.change.lt(0) ? 'withdrawal' : 'deposit';
  const kind = SINGLE_KINDS[row.type] ?? moved;
  const isToPot = accountOf(row.product).externalId !== MAIN || (/^(to|from) /i.test(row.text) && POT.test(row.text));
  const pair = kind !== moved ? undefined : isToPot ? pairHint(null) : exchangePair(row.type, row.text);
  return { ...base, groupId: id, kind, ...(pair ? { pair } : {}) };
}

/** `known`: accounts of earlier files, kept in the settings of the source. */
export function readStatement(ctx: Pick<SyncContext, 'knownIds' | 'isKnown'>, data: Uint8Array, known: RawAccount[]): Pick<ImportResult, 'accounts' | 'entries' | 'balances'> {
  const rows = rowsIn(data);
  if (rows.length === 0) throw new Error('The file contains no transactions. Select a longer period for the statement');
  const accounts = new Map([...known, ...rows.map((row) => accountOf(row.product))].map((account) => [account.externalId, account]));
  const entries: RawEntry[] = [];
  const balances: NonNullable<ImportResult['balances']> = [];
  const pockets = groupBy(rows, (row) => `${accountOf(row.product).externalId} ${row.currency}`);
  for (const pocket of pockets.values()) {
    const { currency, product } = pocket[0]!;
    const account = accountOf(product).externalId;
    const counts = new Map<string, number>();
    const own = pocket.map((row) => {
      const count = counts.get(row.started) ?? 0;
      counts.set(row.started, count + 1);
      return entryOf(row, rows, `${FILE_IDS}${row.started}:${currency}:${count}`);
    });
    entries.push(...own.filter((entry) => !new Big(entry.amount).eq(0)));
    const last = lastOf(pocket);
    balances.push({ accountExternalId: account, asset: currency, amount: last.balance.toFixed(), time: last.completed, aligned: true });
    // What was there before the first booking of all files.
    const first = pocket.map((row) => row.started).sort()[0]!;
    const earliest = ctx.knownIds(account, `${FILE_IDS}2`).filter((id) => id.includes(`:${currency}:`)).map((id) => id.slice(FILE_IDS.length, FILE_IDS.length + first.length)).sort()[0];
    const startId = `${START_IDS}${currency}`;
    if (earliest !== undefined && earliest <= first) continue;
    const before = pocket.reduce((rest, row) => rest.minus(row.change), last.balance);
    if (before.eq(0) && !ctx.isKnown(account, startId)) continue;
    const time = new Date(Date.parse(pocket.map((row) => row.completed).sort()[0]!) - 1000).toISOString();
    entries.push({ accountExternalId: account, externalId: startId, time, groupId: startId, kind: 'deposit', asset: currency, amount: before.toFixed(), note: HELD_BEFORE_NOTE, raw: null });
  }
  return { accounts: [...accounts.values()], entries: entries.sort((a, b) => a.time.localeCompare(b.time)), balances };
}

/** The ids of files that bookings from `since` on (read from the bank itself) replace; the start too when nothing older is left. */
export function replacedBy(since: string, ids: string[]): string[] {
  // The bank's own times are cut to the second.
  const from = new Date(Date.parse(since) - 5000).toISOString();
  const startedAt = (id: string) => id.slice(FILE_IDS.length, FILE_IDS.length + from.length);
  const bookings = ids.filter((id) => !id.startsWith(START_IDS));
  const older = bookings.filter((id) => startedAt(id) < from);
  return older.length > 0 ? bookings.filter((id) => !older.includes(id)) : ids;
}

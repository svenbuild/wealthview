// Window walker for GET /1.0/transactions (DESIGN.md 2.6, 3.2): 30-day windows from 2024-01-01 forward to now,
// one EntryPage per API page, details fetched once per new completed transaction.
import { DAY_MS, type EntryPage, type FetchStart, type RawEntry, type SyncContext } from '@wealthview/shared';
import { HttpError } from '../../http/index';
import { DETAIL_BUCKET, HISTORY_BUCKET, type RevolutXClient } from './client';
import { assetInfo, decimalOf } from '../common';
import { mainExternalId, mapTransaction, producesEntries, ACCOUNT_ID, type Transaction } from './mapping';

/** Revolut X launched in 2024. */
export const BACKFILL_START = Date.parse('2024-01-01T00:00:00.000Z');
/** The API accepts at most 30 days between start_date and end_date. */
export const WINDOW_MS = 30 * DAY_MS;
/** A new sync restarts 7 days before the checkpoint, for late settlements. */
export const OVERLAP_MS = 7 * DAY_MS;

/** Statuses after which a transaction never completes. */
const FINAL_STATUSES = new Set(['completed', 'cancelled', 'failed', 'reverted']);

/**
 * Stored when a window is done. `pending` holds ids of transactions that were not completed yet; each sync re-checks
 * them, because it is not documented whether start_date filters on creation or completion time (VERIFY, README.md).
 */
interface Checkpoint {
  to: string;
  pending: string[];
}

/** Position inside a window: the API cursor of the next page (passed through unchanged) and the pending ids so far. */
interface Cursor {
  next: string | null;
  pending: string[];
}

interface TransactionsResponse {
  data: Transaction[];
  metadata?: { next_cursor?: string };
}

interface Window {
  from: number;
  to: number;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function parseCheckpoint(value: unknown): Checkpoint | null {
  const checkpoint = value as Partial<Checkpoint> | null;
  if (!checkpoint || typeof checkpoint.to !== 'string' || Number.isNaN(Date.parse(checkpoint.to))) return null;
  return { to: checkpoint.to, pending: stringList(checkpoint.pending) };
}

function parseCursor(value: unknown): Cursor {
  const cursor = value as Partial<Cursor> | null;
  return { next: typeof cursor?.next === 'string' && cursor.next ? cursor.next : null, pending: stringList(cursor?.pending) };
}

/** Start of the first window of a fresh run: the backfill start, or the checkpoint minus the overlap. */
function firstFrom(checkpoint: Checkpoint | null, now: number): number {
  // Never from the future: the clock may have been ahead at the last sync.
  return checkpoint ? Math.max(BACKFILL_START, Math.min(Date.parse(checkpoint.to), now) - OVERLAP_MS) : BACKFILL_START;
}

function windowAt(from: number, now: number): Window {
  return { from, to: Math.max(from, Math.min(from + WINDOW_MS, now)) };
}

export async function* fetchEntryPages(ctx: SyncContext, client: RevolutXClient, start: FetchStart): AsyncIterable<EntryPage> {
  const now = ctx.now().getTime();
  const checkpoint = parseCheckpoint(start.checkpoint);
  const resumed = start.window ? { from: Date.parse(start.window.from), to: Date.parse(start.window.to) } : null;
  let window = resumed ?? windowAt(firstFrom(checkpoint, now), now);
  let cursor: Cursor = resumed ? parseCursor(start.cursor) : { next: null, pending: checkpoint?.pending ?? [] };
  // Pending ids of the checkpoint are re-checked once, on the first page of a fresh run.
  let recheck = !resumed && cursor.pending.length > 0;
  // Cursors of the current window: one coming back means a loop.
  const seenCursors = new Set<string>(cursor.next ? [cursor.next] : []);
  // The first window (fresh or resumed) plus the windows after it up to now.
  const total = 1 + Math.ceil(Math.max(0, now - window.to) / WINDOW_MS);
  let done = 0;

  for (;;) {
    const label = `${iso(window.from).slice(0, 10)} to ${iso(window.to).slice(0, 10)}`;
    let windowDone = false;
    while (!windowDone) {
      ctx.signal.throwIfAborted();
      const response =
        window.to > window.from
          ? await client.get<TransactionsResponse>(
              '/1.0/transactions',
              { start_date: String(window.from), end_date: String(window.to), cursor: cursor.next ?? undefined },
              HISTORY_BUCKET,
              Math.ceil((window.to - window.from) / DAY_MS),
            )
          : { data: [], metadata: { next_cursor: '' } };
      // A malformed answer must never close a window: the checkpoint would move past transactions never seen.
      // `metadata` is required in the spec, `next_cursor` is not: missing or empty means the last page (VERIFY 11).
      const metadata = response.metadata;
      const next = metadata?.next_cursor === undefined ? '' : metadata.next_cursor;
      const validMetadata = typeof metadata === 'object' && metadata !== null && !Array.isArray(metadata);
      if (!Array.isArray(response.data) || !response.data.every(isTransaction) || !validMetadata || typeof next !== 'string') {
        throw new Error('Revolut X transactions: unexpected response');
      }
      if (next !== '' && seenCursors.has(next)) throw new Error('Revolut X returned a cursor again');
      seenCursors.add(next);
      const listed = response.data;
      const pending = new Set(cursor.pending);
      const entries: RawEntry[] = [];
      const handled = new Set<string>();

      /** Books one listed transaction; `details` is passed when they were already fetched. */
      const emit = async (tx: Transaction, details?: Transaction) => {
        if (handled.has(tx.id)) return;
        handled.add(tx.id);
        pending.delete(tx.id);
        const main = mainExternalId(tx);
        const known = main !== null && ctx.isKnown(ACCOUNT_ID, main);
        if (tx.status !== 'completed') {
          if (!FINAL_STATUSES.has(tx.status)) pending.add(tx.id);
          else if (known) {
            ctx.log.warn('Revolut X transaction changed after it was booked', { id: tx.id, status: tx.status });
            entries.push(...takenBack(tx, ctx.knownIds(ACCOUNT_ID, `${tx.id}:`)));
          }
          return;
        }
        if (!producesEntries(tx) || known) return;
        const full = details ?? (await getDetails(client, tx.id));
        if (full.status !== 'completed') {
          // The list says completed, the details not yet: keep it pending, never lose it.
          ctx.log.warn('Revolut X list and detail status differ', { id: tx.id, listed: tx.status, details: full.status });
          if (!FINAL_STATUSES.has(full.status)) pending.add(tx.id);
          return;
        }
        if (!details) warnIfAmountsDiffer(ctx, tx, full);
        const mapped = mapTransaction(withListedAccounts(full, tx),(warning) => ctx.log.warn(warning.message, warning.data));
        if (mapped.length === 0) ctx.log.warn('Revolut X transaction produced no entries', { id: tx.id, type: tx.type });
        entries.push(...mapped);
      };

      for (const tx of listed) await emit(tx);
      if (recheck) {
        for (const id of [...pending]) {
          if (handled.has(id)) continue;
          const details = await getDetails(client, id).catch((error: unknown) => {
            // A transaction Revolut X no longer knows can never complete: forget it instead of failing every sync.
            // Any other error fails the sync, so the id stays in the checkpoint.
            if (error instanceof HttpError && error.status === 404) {
              ctx.log.warn('Revolut X pending transaction dropped', { id, status: error.status });
              return null;
            }
            throw error;
          });
          if (details) await emit(details, details);
          else pending.delete(id);
        }
        recheck = false;
      }

      windowDone = next === '';
      cursor = { next: windowDone ? null : next, pending: [...pending] };
      if (windowDone) done++;
      const page: EntryPage = {
        window: { from: iso(window.from), to: iso(window.to) },
        entries,
        cursor,
        windowDone,
        progress: { done, total, label },
      };
      if (windowDone) page.checkpoint = { to: iso(window.to), pending: cursor.pending } satisfies Checkpoint;
      const assets = [...new Set(entries.map((entry) => entry.asset))].map(assetInfo);
      if (assets.length > 0) page.assets = assets;
      yield page;
    }
    if (window.to >= now) return;
    window = windowAt(window.to, now);
    cursor = { next: null, pending: cursor.pending };
    seenCursors.clear();
  }
}

/**
 * `account` is optional in the details: a leg without it takes the account type the list reported, so a buy paid
 * from the regular Revolut account keeps its funding deposit.
 */
function withListedAccounts(details: Transaction, listed: Transaction): Transaction {
  const result = { ...details };
  for (const side of ['source', 'destination'] as const) {
    const leg = details[side];
    const account = listed[side]?.account;
    if (leg && !leg.account?.type && account?.type) result[side] = { ...leg, account };
  }
  return result;
}

/** The stored entries of a transaction Revolut X reverted later: they stay to be seen, and move nothing any more. */
function takenBack(tx: Transaction, ids: string[]): RawEntry[] {
  const time = new Date(tx.processed_date ?? tx.created_date).toISOString();
  return ids.map((externalId) => ({ accountExternalId: ACCOUNT_ID, externalId, time, groupId: externalId, kind: 'adjustment', asset: externalId.split(':')[1]!, amount: '0', note: 'Taken back by Revolut X', raw: tx }));
}

/** The fields every transaction must have (required in the spec). */
function isTransaction(value: unknown): value is Transaction {
  const tx = value as Partial<Transaction> | null;
  return typeof tx?.id === 'string' && typeof tx.status === 'string' && typeof tx.type === 'string';
}

/**
 * The spec's examples show the list without the fee on the source leg (0.5) and the details with it (0.5001), which is
 * what the mapping expects. Any other difference (e.g. on a destination leg) means the mapping may be wrong (README
 * VERIFY 3) and is logged.
 */
function warnIfAmountsDiffer(ctx: SyncContext, listed: Transaction, details: Transaction): void {
  for (const side of ['source', 'destination'] as const) {
    const a = listed[side]?.amount;
    const b = details[side]?.amount;
    if (a === undefined || b === undefined) continue;
    const difference = decimalOf('Revolut X', b, 'amount').abs().minus(decimalOf('Revolut X', a, 'amount').abs());
    const leg = details[side]!;
    const fee = leg.fee;
    const ownFee = fee !== undefined && (leg.fee_currency ?? leg.currency) === leg.currency;
    const expected = side === 'source' && ownFee && difference.eq(decimalOf('Revolut X', fee, 'fee').abs());
    if (!difference.eq(0) && !expected) {
      ctx.log.warn('Revolut X list and detail amounts differ', { id: listed.id, side, listed: String(a), details: String(b), fee });
    }
  }
}

/** Details of one transaction; an answer that does not describe the requested transaction fails the sync. */
async function getDetails(client: RevolutXClient, id: string): Promise<Transaction> {
  const details = await client.get<unknown>(`/1.0/transactions/${encodeURIComponent(id)}`, {}, DETAIL_BUCKET);
  if (!isTransaction(details) || details.id !== id) throw new Error('Revolut X transaction details: unexpected response');
  return details;
}

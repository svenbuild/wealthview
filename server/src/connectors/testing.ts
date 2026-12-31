// Test helpers every connector's tests share. Not used by the app.
import Big from 'big.js';
import type { Connector, EntryPage, FetchStart, RawEntry, SyncContext } from '@wealthview/shared';

/** Runs fetchEntries to the end (or for `stopAfter` pages). `pages` keeps what was read when it throws. */
export async function collect(
  connector: Connector,
  ctx: SyncContext,
  start: FetchStart = { checkpoint: null, window: null, cursor: null },
  { stopAfter = Infinity, pages = [] }: { stopAfter?: number; pages?: EntryPage[] } = {},
): Promise<EntryPage[]> {
  for await (const page of connector.fetchEntries!(ctx, start)) {
    pages.push(page);
    if (pages.length >= stopAfter) break;
  }
  return pages;
}

/** Net quantity per asset of the entries, as the engine sums them. */
export function totals(entries: RawEntry[]): Record<string, string> {
  const sums = new Map<string, Big>();
  for (const entry of entries) sums.set(entry.asset, (sums.get(entry.asset) ?? new Big(0)).plus(entry.amount));
  return Object.fromEntries([...sums].map(([asset, sum]) => [asset, sum.toFixed()]));
}

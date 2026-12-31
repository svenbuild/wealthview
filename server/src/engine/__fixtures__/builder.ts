// Small builders for hand-computed engine fixtures: entries, prices and a recompute call with sensible defaults.
import { TRANSIT_ACCOUNT_ID, TRANSIT_SOURCE_ID, type Account, type Asset, type DisplayCurrency, type TransferLink } from '@wealthview/shared';
import type { EngineEntry, EngineLatestPrice, EnginePrice, EngineResult } from '../index';
import { replay, type ReplayObserver } from '../replay';

function asset(id: string, kind: Asset['kind']): Asset {
  return { id, symbol: id, name: id, kind, decimals: 8, priceRef: null, hidden: false };
}

export const ASSETS: Asset[] = [
  asset('CHF', 'fiat'),
  asset('USD', 'fiat'),
  asset('EUR', 'fiat'),
  asset('BTC', 'crypto'),
  asset('ETH', 'crypto'),
  asset('SOL', 'crypto'),
  asset('TOKEN', 'crypto'),
];

function account(id: string, type: Account['type']): Account {
  return { id, sourceId: id === TRANSIT_ACCOUNT_ID ? TRANSIT_SOURCE_ID : `source-${id}`, externalId: id, name: id, type, chain: null, backfillComplete: true };
}

/** Exchanges A, B, K; wallets W, V; and the transit account. */
export const ACCOUNTS: Account[] = [
  account(TRANSIT_ACCOUNT_ID, 'transit'),
  account('A', 'exchange'),
  account('B', 'exchange'),
  account('K', 'exchange'),
  account('W', 'wallet'),
  account('V', 'wallet'),
];

export interface EntrySpec {
  id: string;
  account: string;
  /** ISO time; a bare day means 12:00 UTC of that day. */
  time: string;
  kind: EngineEntry['kind'];
  asset: string;
  amount: string;
  /** Defaults to the entry id (a group of one). */
  group?: string;
  txHash?: string;
  quoteChf?: number;
  override?: number;
}

export function entry(spec: EntrySpec): EngineEntry {
  return {
    id: spec.id,
    accountId: spec.account,
    externalId: spec.id,
    time: spec.time.length === 10 ? `${spec.time}T12:00:00.000Z` : spec.time,
    groupId: spec.group ?? spec.id,
    kind: spec.kind,
    assetId: spec.asset,
    amount: spec.amount,
    txHash: spec.txHash ?? null,
    quoteChf: spec.quoteChf ?? null,
    note: null,
    chfValueOverride: spec.override ?? null,
  };
}

/** Prices from a compact table: { BTC: { '2025-01-01': 10000 } }. */
export function prices(table: Record<string, Record<string, number>>): EnginePrice[] {
  return Object.entries(table).flatMap(([assetId, days]) => Object.entries(days).map(([day, price]) => ({ assetId, day, price })));
}

export interface RunOptions {
  today: string;
  prices?: EnginePrice[];
  latest?: EngineLatestPrice[];
  links?: TransferLink[];
  currency?: DisplayCurrency;
  observer?: ReplayObserver;
  accounts?: Account[];
}

export function run(entries: EngineEntry[], options: RunOptions): EngineResult {
  return replay(
    {
      currency: options.currency ?? 'CHF',
      today: options.today,
      assets: ASSETS,
      accounts: options.accounts ?? ACCOUNTS,
      entries,
      userLinks: options.links ?? [],
      prices: options.prices ?? [],
      latest: options.latest ?? [],
    },
    options.observer,
  );
}

/** Positions of one day as { "account|asset": { quantity, value, cost } }. */
export function positionsOn(result: EngineResult, day: string) {
  return Object.fromEntries(
    result.positions
      .filter((position) => position.day === day)
      .map((position) => [`${position.accountId}|${position.assetId}`, { quantity: position.quantity, value: position.value, cost: position.cost }]),
  );
}

export const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
export const realizedPnl = (result: EngineResult, assetId?: string) =>
  sum(result.realized.filter((row) => !assetId || row.assetId === assetId).map((row) => row.pnl));

/**
 * CPU time in ms that `work` used in this process, with its result. Time budgets use it instead of wall time, so other
 * work on the machine (the rest of the suite running in parallel) does not count.
 */
export function cpuTimeOf<T>(work: () => T): { result: T; ms: number } {
  const started = process.cpuUsage();
  const result = work();
  const used = process.cpuUsage(started);
  return { result, ms: (used.user + used.system) / 1000 };
}

// Repo for `price_daily` and `price_latest`. Prices are stored in CHF.
import { isFuturesPosition, type Asset, type PriceDaily, type PriceLatest } from '@wealthview/shared';
import type { Db } from '../db';
import { keepUntilChanged } from '../kept';
import { listAssets } from './assets';
import { firstEntryDayByAsset } from './entries';
import { deleteSetting, getSetting, setSetting } from './settings';
import { latestSnapshots } from './snapshots';

/** Inserts or replaces observations. Returns their number. One stored just like that already is not written (as in upsertEntries). */
export function upsertDailyPrices(db: Db, prices: PriceDaily[]): number {
  const statement = db.prepare(`INSERT INTO price_daily (asset_id, day, chf, provider) VALUES (@assetId, @day, @chf, @provider)
    ON CONFLICT (asset_id, day) DO UPDATE SET chf = excluded.chf, provider = excluded.provider WHERE (chf, provider) IS NOT (excluded.chf, excluded.provider)`);
  db.transaction(() => prices.forEach((price) => statement.run(price)))();
  return prices.length;
}

/**
 * Provider suffix of the market history fetched before the first entry (prices/index.ts fillHistory): for the asset
 * price chart only, never used to value holdings or flows.
 */
export const HISTORY_MARK = ':history';

/**
 * Real observations only (no gap filling), ordered by asset and day. `history: false` leaves out the market history
 * (HISTORY_MARK), i.e. reads what the valuation uses; `history: true` reads only the market history.
 */
export function listDailyPrices(db: Db, query: { assetIds?: string[]; from?: string; to?: string; history?: boolean } = {}): PriceDaily[] {
  const conditions: string[] = [];
  const values: string[] = [];
  if (query.history !== undefined) {
    conditions.push(query.history ? 'provider LIKE ?' : 'provider NOT LIKE ?');
    values.push(`%${HISTORY_MARK}`);
  }
  if (query.assetIds) {
    conditions.push(`asset_id IN (${query.assetIds.map(() => '?').join(', ') || 'NULL'})`);
    values.push(...query.assetIds);
  }
  if (query.from) {
    conditions.push('day >= ?');
    values.push(query.from);
  }
  if (query.to) {
    conditions.push('day <= ?');
    values.push(query.to);
  }
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : '';
  return db
    .prepare(`SELECT asset_id AS assetId, day, chf, provider FROM price_daily ${where} ORDER BY asset_id, day`)
    .all(...values) as PriceDaily[];
}

/** The last daily close (no market history) of each asset on or before a day; assets without one are left out. */
export function lastDailyPrices(db: Db, assetIds: string[], to: string): PriceDaily[] {
  const last = db.prepare('SELECT asset_id AS assetId, day, chf, provider FROM price_daily WHERE asset_id = ? AND day <= ? AND provider NOT LIKE ? ORDER BY day DESC LIMIT 1');
  return assetIds.map((id) => last.get(id, to, `%${HISTORY_MARK}`) as PriceDaily | undefined).filter((price) => price !== undefined);
}

/** Drops the latest quote of an asset unless it came from one of these providers. */
export function keepLatestPriceFrom(db: Db, assetId: string, providers: string[]): void {
  const latest = db.prepare('SELECT provider FROM price_latest WHERE asset_id = ?').get(assetId) as { provider: string } | undefined;
  if (latest && !providers.includes(latest.provider)) db.prepare('DELETE FROM price_latest WHERE asset_id = ?').run(assetId);
}

export function upsertLatestPrices(db: Db, prices: PriceLatest[]): number {
  const statement = db.prepare(`INSERT INTO price_latest (asset_id, chf, time, provider) VALUES (@assetId, @chf, @time, @provider)
    ON CONFLICT (asset_id) DO UPDATE SET chf = excluded.chf, time = excluded.time, provider = excluded.provider`);
  db.transaction(() => prices.forEach((price) => statement.run(price)))();
  return prices.length;
}

export function listLatestPrices(db: Db): PriceLatest[] {
  return db.prepare('SELECT asset_id AS assetId, chf, time, provider FROM price_latest ORDER BY asset_id').all() as PriceLatest[];
}

// ---- Price service bookkeeping ----

interface PriceTarget {
  asset: Asset;
  /** UTC day of the asset's oldest entry; null if no entry uses it. */
  firstDay: string | null;
}

/**
 * Assets the price service looks after: everything except CHF (always 1) and hidden assets that never had a price and
 * have no mapping (spam tokens). A hidden coin keeps its prices current for the tax report; money is never skipped.
 */
export function listPriceTargets(db: Db): PriceTarget[] {
  const firstDays = firstEntryDayByAsset(db);
  const priced = pricedAssetIds(db);
  return listAssets(db)
    .filter((asset) => asset.id !== 'CHF' && !isFuturesPosition(asset.id) && (!asset.hidden || asset.kind === 'fiat' || priced.has(asset.id) || asset.priceRef !== null))
    .map((asset) => ({ asset: { ...asset, hidden: false }, firstDay: firstDays.get(asset.id) ?? null }));
}

/** Kinds of the sources whose accounts have entries or reported balances of each asset (where it is held, or was). */
export function sourceKindsByAsset(db: Db): Map<string, string[]> {
  const kindOf = new Map(db.prepare('SELECT account.id, source.kind FROM account JOIN source ON source.id = account.source_id').raw().all() as [string, string][]);
  const held = db.prepare('SELECT DISTINCT account_id AS accountId, asset_id AS assetId FROM entry').all() as { accountId: string; assetId: string }[];
  const kinds = new Map<string, Set<string>>();
  for (const { accountId, assetId } of [...held, ...latestSnapshots(db)]) kinds.set(assetId, (kinds.get(assetId) ?? new Set()).add(kindOf.get(accountId)!));
  return new Map([...kinds].map(([assetId, list]) => [assetId, [...list].sort()]));
}

/** UTC day of the oldest entry of any asset (CHF included), null without entries. */
export function firstEntryDay(db: Db): string | null {
  return [...firstEntryDayByAsset(db).values()].sort()[0] ?? null;
}

/** Last day (up to `to`) with a real observation of the asset. */
export function lastDailyPriceDay(db: Db, assetId: string, to: string): string | null {
  return lastDailyPrices(db, [assetId], to)[0]?.day ?? null;
}

const dailyPricedIds = keepUntilChanged(
  ['price_daily'],
  (db: Db) => db.prepare('SELECT DISTINCT asset_id FROM price_daily WHERE provider NOT LIKE ?').pluck().all(`%${HISTORY_MARK}`) as string[],
);

/** Who the prices of each asset come from, also the ones only its chart shows. */
export const priceProviders = keepUntilChanged(['price_daily'], (db: Db): { assetId: string; provider: string }[] =>
  (db.prepare('SELECT DISTINCT asset_id AS assetId, provider FROM price_daily').all() as { assetId: string; provider: string }[]).map(({ assetId, provider }) => ({ assetId, provider: provider.replace(HISTORY_MARK, '') })),
);

/** Assets with at least one daily (not market history) or latest price. */
export function pricedAssetIds(db: Db): Set<string> {
  return new Set([...dailyPricedIds(db), ...(db.prepare('SELECT asset_id FROM price_latest').pluck().all() as string[])]);
}

/** Days for which every provider has been asked already, so a re-run makes no calls. */
interface PriceCoverage {
  from: string;
  to: string;
}

const coverageKey = (assetId: string) => `price_coverage:${assetId}`;
const historyKey = (assetId: string) => `price_history:${assetId}`;
const mappingKey = (assetId: string) => `price_mapping:${assetId}`;

/** Kept in the `setting` table, so no table of its own is needed. */
export function getPriceCoverage(db: Db, assetId: string): PriceCoverage | null {
  const value = getSetting(db, coverageKey(assetId));
  return value ? (JSON.parse(value) as PriceCoverage) : null;
}

export function setPriceCoverage(db: Db, assetId: string, coverage: PriceCoverage): void {
  setSetting(db, coverageKey(assetId), JSON.stringify(coverage));
}

/**
 * The market history fetched completely before the covered days (for the asset price chart): its first day and the
 * providers asked ("2017-07-01|binance-usd,kraken-usd"), null when none. Kept apart from the coverage, which stays the
 * days the daily fill asked the whole chain for.
 */
export function getPriceHistory(db: Db, assetId: string): string | null {
  return getSetting(db, historyKey(assetId));
}

export function setPriceHistory(db: Db, assetId: string, history: string): void {
  setSetting(db, historyKey(assetId), history);
}

/** The price mapping (resolved PriceRef as JSON) the stored prices of an asset come from. */
export function getPriceMapping(db: Db, assetId: string): string | null {
  return getSetting(db, mappingKey(assetId));
}

export function setPriceMapping(db: Db, assetId: string, mapping: string): void {
  setSetting(db, mappingKey(assetId), mapping);
}

/** Forgets everything stored about the prices of an asset (when its price mapping changes). */
export function clearPrices(db: Db, assetId: string): void {
  db.transaction(() => {
    db.prepare('DELETE FROM price_daily WHERE asset_id = ?').run(assetId);
    db.prepare('DELETE FROM price_latest WHERE asset_id = ?').run(assetId);
    deleteSetting(db, coverageKey(assetId));
    deleteSetting(db, historyKey(assetId));
  })();
}

// Price service (DESIGN.md 2.4). Prices are stored in CHF. USD values are derived from the USD row (USD in CHF) of the
// same day, so they are exact.
import {
  addDays,
  DAY_MS,
  dayRange,
  PRICE_VENUES,
  type Asset,
  type Market,
  type PriceVenue,
  type DisplayCurrency,
  type Logger,
  type PriceDaily,
  type PriceLatest,
  type RateLimitedHttp,
} from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { keepUntilChanged } from '../db/kept';
import {
  firstEntryDay as firstEntryDayOf,
  clearPrices,
  getPriceCoverage,
  getPriceHistory,
  getPriceMapping,
  HISTORY_MARK,
  lastDailyPriceDay,
  lastDailyPrices,
  listDailyPrices,
  listLatestPrices,
  listPriceTargets,
  keepLatestPriceFrom,
  pricedAssetIds,
  sourceKindsByAsset,
  setPriceCoverage,
  setPriceHistory,
  setPriceMapping,
  upsertDailyPrices,
  upsertLatestPrices,
} from '../db/repo/prices';
import type { EngineLatestPrice, EnginePrice } from '../engine/index';
import { answersBeforeSilence, SwitchedOffError } from '../http/index';
import { COINGECKO_MONTHLY_CREDITS, coingeckoMarkets, createCoinGeckoProvider, estimateMonthlyCredits, type CoinMarket } from './coingecko';
import { createFrankfurterProvider } from './frankfurter';
import { getAsset, setAutoPrice } from '../db/repo/assets';
import { groupBy } from '../engine/lists';
import type { MasterKey } from '../secrets/index';
import { createLock } from '../sync/lock';
import { KNOWN_COINS, priceSourceKey, resolvePriceRef } from './assets';
import { readCoingeckoKey } from './key';
import { loadListings } from './listings';
import { binanceData, createMarketProvider, createUsdPegProvider, krakenData, MARKET_PROVIDERS, revolutxData, USD_PEG_PROVIDER, usdTickers } from './markets';
import { candidateMarkets, coingeckoCandidates, resolvePrice } from './resolve';
import { createYahooProvider } from './yahoo';
import { dayOf, isAuthError, isEcbClosingDay, isJump, isWeekend, lastClosedDay, ProviderUnavailableError, spikeDays } from './util';

export interface PriceProvider {
  name: string;
  supports(asset: Asset): boolean;
  /** Daily CHF prices, `day` = end of that UTC day. */
  daily(asset: Asset, from: string, to: string): Promise<{ day: string; chf: number }[]>;
  latest?(assets: Asset[]): Promise<Map<string, number>>;
}

export interface PriceRefreshResult {
  /** Rows written to price_daily. */
  daily: number;
  /** Rows written to price_latest. */
  latest: number;
  /** Assets no provider could price. */
  unpriced: string[];
}

export interface PriceService {
  /**
   * "daily": fill missing completed days for every asset seen (and always USD, needed for the USD view).
   * "latest": refresh price_latest (every 15 min; off in demo mode). "all": both.
   * `onNeeded`: called once the days the valuation needs are stored, before the market history is fetched (never when
   * the run fails earlier, in "latest" and in the demo).
   */
  refresh(kind: 'daily' | 'latest' | 'all', onNeeded?: () => void): Promise<PriceRefreshResult>;
}

interface PriceServiceDeps {
  db: Db;
  http: RateLimitedHttp;
  config: Config;
  /** For provider failures and unpriced assets. */
  log: Logger;
  /** Opens the CoinGecko key entered in Settings; null: only one in a file counts. */
  masterKey?: MasterKey | null;
  providers?: PriceProvider[];
}

/** Money, funds and shares have no price on weekends and holidays, so the first needed day starts a week earlier. */
const FIAT_LOOKBACK_DAYS = 7;
const restsOnWeekends = (asset: Asset) => asset.kind !== 'crypto';

/**
 * First day of the market history the analytics read for public price changes (24h ... 1Y, performers): a week
 * before the first entry; the older history is read by the asset detail only (priceHistory).
 */
function marketPricesFrom(db: Db): string | undefined {
  const first = firstEntryDayOf(db);
  return first === null ? undefined : addDays(first, -FIAT_LOOKBACK_DAYS);
}

/** Providers asked for the market history: the exchanges and the ECB (no CoinGecko credits, no USD peg). */
const HISTORY_PROVIDERS = new Set<string>([...Object.values(MARKET_PROVIDERS), 'ecb']);

/** Prices older than this many days are marked stale. */
export const STALE_PRICE_DAYS = 3;
/** A fund's price of Friday may stay the newest until Wednesday. */
export const staleAfterDays = (asset: Asset) => (asset.kind === 'fund' || asset.kind === 'stock' ? 7 : STALE_PRICE_DAYS);

/** Providers whose prices are a USD price times the USD rate of the day. */
const USD_BASED = new Set<string>([...Object.values(MARKET_PROVIDERS), USD_PEG_PROVIDER]);

/**
 * An asset id that is an exchange ticker: up to 20 upper-case letters, digits, or letters of a script without case (an
 * exchange lists e.g. 币安人生). Contract tokens (EVM:...) and anything with punctuation are never matched by symbol.
 * A small x at the end: a share as a token (Kraken's xStocks).
 */
const TICKER = /^[\p{Lu}\p{Lo}\p{N}]{1,20}x?$/u;

/** A source that found nothing is looked for again after this long (a new listing may have appeared). */
const RESOLVE_AGAIN_MS = DAY_MS;

/** A crypto day this close to today may still be published late (CoinGecko: after 00:35 UTC the next day). */
const RECENT_DAYS = 2;
/** A weekday without a rate or a fund price stays open this long (a delay). */
const FIAT_RECENT_DAYS = 5;

/** As JSON brings it, a price can be anything; 1e999 is read as endless. */
const isPrice = (chf: unknown): chf is number => typeof chf === 'number' && Number.isFinite(chf) && chf > 0;

/** Splits sorted days into runs of consecutive days: [first, last] of each. */
function stretches(days: string[]): [string, string][] {
  const result: [string, string][] = [];
  for (const day of days) {
    const last = result[result.length - 1];
    if (last && addDays(last[1], 1) === day) last[1] = day;
    else result.push([day, day]);
  }
  return result;
}

/** Days of [start, end] that no earlier fetch covered: the part before and the part after the covered span. */
function missingRanges(start: string, end: string, covered: { from: string; to: string } | null): [string, string][] {
  const ranges: [string, string][] = covered
    ? [
        [start, addDays(covered.from, -1)],
        [addDays(covered.to, 1), end],
      ]
    : [[start, end]];
  return ranges.map(([from, to]): [string, string] => [from < start ? start : from, to > end ? end : to]).filter(([from, to]) => from <= to);
}

interface Target {
  asset: Asset;
  /** First day with an entry (what rests on weekends: a week earlier). */
  start: string;
}

/** State of one refresh run. */
interface Run {
  /** Providers that cannot be used (no key, key refused, host silent) for the rest of the run. */
  unavailable: Set<PriceProvider>;
  /** Those of them that only were silent: still asked for USD. */
  skippedSilent: Set<PriceProvider>;
  /** Providers with a request that got no answer at all: the last asset it was for, and the answers of the host before. */
  silent: Map<PriceProvider, { asset: string; answers: number }>;
  /** The USD rate could not be completed, so Binance history (close x USD rate) may have holes. */
  usdFailed: boolean;
  /** First recent weekday the USD rate is still missing: Binance prices from then on use a carried rate. */
  usdOpenFrom: string | null;
  /** The USD history could not be completed: crypto history (close x USD rate) waits for the next run. */
  usdHistoryFailed: boolean;
}

export function createPriceService(deps: PriceServiceDeps): PriceService {
  const { db, http, config, log } = deps;
  const now = () => config.now();

  /** USD in CHF for every day of the range that has a rate, the last known rate carried forward. */
  function usdRates(from: string, to: string): Map<string, number> {
    return new Map(getDailyPrices(db, { assetIds: ['USD'], from, to }).map((price) => [price.day, price.chf]));
  }

  /** Same choice as the USD display: the newer of the latest quote and the last daily rate. */
  function usdRateNow(): number | null {
    const latest = listLatestPrices(db).filter((price) => price.assetId === 'USD');
    // Never a rate of the market history: those days are long gone.
    const lastDaily = listDailyPrices(db, { assetIds: ['USD'], history: false }).slice(-1);
    return latestInCurrency(latest, lastDaily, 'CHF').find((price) => price.assetId === 'USD')?.price ?? null;
  }

  // Read once per run. A file that cannot be read for a moment keeps the key of the last read, so a short error never
  // looks like a removed key.
  let lastKey: string | null = null;
  const refreshKey = () => {
    try {
      lastKey = readCoingeckoKey({ db, config, masterKey: deps.masterKey ?? null });
    } catch (error) {
      log.warn('The CoinGecko key cannot be read, the last one is kept', { error: String(error) });
    }
  };
  const coingeckoKey = () => lastKey;
  const marketData = [binanceData(http, now), krakenData(http, now), revolutxData(http, now)];
  // Order of the chain: each provider only gets the days the earlier ones did not have.
  const providers = deps.providers ?? [
    createFrankfurterProvider(http, now),
    createCoinGeckoProvider({ http, apiKey: coingeckoKey, now }),
    ...marketData.map((data) => createMarketProvider(data, { usdRates, usdRateNow })),
    createUsdPegProvider({ usdRates, usdRateNow }),
    createYahooProvider(http),
  ];

  const unavailableLogged = new Set<string>(); // provider and reason, so a new reason is logged again

  /** Place of a provider in the chain (earlier is better); a market history row ranks after every provider. */
  const rank = (provider: string | undefined) => {
    const index = providers.findIndex((p) => p.name === provider);
    return index < 0 ? Infinity : index;
  };

  /** The stored prices belong to the current source (or there are none yet). */
  function sourceUnchanged(asset: Asset): boolean {
    const stored = getPriceMapping(db, asset.id);
    if (stored === null || stored === priceSourceKey(asset)) return true;
    // A key of the version before automatic sources (it has binanceSymbol) is the same coin while its CoinGecko id is
    // the one in use now; a source that became none, or another coin, is not.
    try {
      const old = JSON.parse(stored) as { coingeckoId?: string; binanceSymbol?: string } | null;
      return old?.binanceSymbol !== undefined && old.coingeckoId !== undefined && old.coingeckoId === resolvePriceRef(asset)?.coingeckoId;
    } catch {
      return false;
    }
  }

  /** False when the asset's price source changed (Settings) while its prices were fetched: those prices are dropped. */
  function sameSource(asset: Asset): boolean {
    const current = getAsset(db, asset.id);
    return current !== null && priceSourceKey(current) === priceSourceKey(asset);
  }

  /** Fiat first (Binance needs the USD rate), then crypto. Assets no entry uses are skipped, USD never. */
  function targets(): Target[] {
    const firstEntryDay = firstEntryDayOf(db) ?? dayOf(now());
    return listPriceTargets(db)
      .flatMap(({ asset, firstDay }) => {
        const first = asset.id === 'USD' ? firstEntryDay : firstDay;
        return first === null ? [] : [{ asset, start: restsOnWeekends(asset) ? addDays(first, -FIAT_LOOKBACK_DAYS) : first }];
      })
      .sort((a, b) => Number(b.asset.kind === 'fiat') - Number(a.asset.kind === 'fiat'));
  }

  /** True if the provider cannot be used (no key, key refused, switched off): it is skipped for the rest of the run. */
  function markUnavailable(provider: PriceProvider, error: unknown, run: Run): boolean {
    if (!(error instanceof ProviderUnavailableError || error instanceof SwitchedOffError || isAuthError(error))) return false;
    run.unavailable.add(provider);
    const reason = `${provider.name}: ${String(error)}`;
    if (!unavailableLogged.has(reason)) {
      unavailableLogged.add(reason);
      log.warn(`Price provider ${provider.name} is not available, using the next one`, { reason: String(error) });
    }
    return true;
  }

  /**
   * A silent host costs minutes of retries per request. After two assets without any answer of the host, also none in
   * between, its provider is skipped until the next run. One asset that always hangs never holds back the others; two that
   * ask one right after the other can (rare: their host answers everybody else). USD is asked all the same (fetchRange).
   */
  function noteSilence(provider: PriceProvider, asset: Asset, error: unknown, run: Run): void {
    const answers = answersBeforeSilence(error);
    if (answers === null || run.unavailable.has(provider)) return;
    const before = run.silent.get(provider);
    run.silent.set(provider, { asset: asset.id, answers });
    if (!before || before.asset === asset.id || before.answers !== answers) return;
    run.unavailable.add(provider);
    run.skippedSilent.add(provider);
    // In each run it happens: a later outage is a new one.
    log.warn(`Price provider ${provider.name} is not responding, skipped until the next refresh`, { error: String(error) });
  }

  /**
   * Walks the provider chain for one range; each provider only gets the days the earlier ones did not have.
   * A provider that fails is skipped (rows of the others are kept) and `failed` is set. `provisionalFrom` = the oldest
   * recent day that only a fallback had (CoinGecko publishes a day after 00:35 UTC), to be asked again next time.
   * `history`: only the HISTORY_PROVIDERS.
   */
  async function fetchRange(asset: Asset, from: string, to: string, run: Run, history = false) {
    const found = new Map<string, PriceDaily>();
    let failed = false;
    for (const provider of providers) {
      if (!provider.supports(asset) || (history && !HISTORY_PROVIDERS.has(provider.name))) continue;
      const missing = dayRange(from, to).filter((day) => !found.has(day));
      if (missing.length === 0) break;
      // The coins of the exchanges need the USD rate: a host that was only silent for a moment is asked for it once more.
      if (run.unavailable.has(provider) && !(asset.id === 'USD' && run.skippedSilent.has(provider))) {
        failed = true;
        continue;
      }
      const wanted = new Set(missing);
      // One call per stretch of missing days, so a fallback is not asked for days an earlier provider delivered.
      for (const [first, last] of stretches(missing)) {
        try {
          for (const { day, chf } of await provider.daily(asset, first, last)) {
            if (wanted.has(day) && isPrice(chf)) found.set(day, { assetId: asset.id, day, chf, provider: provider.name });
          }
        } catch (error) {
          noteSilence(provider, asset, error, run);
          if (!markUnavailable(provider, error, run)) {
            log.warn('Price provider failed', { provider: provider.name, asset: asset.id, error: String(error) });
          }
          failed = true;
          break;
        }
      }
    }
    const preferred = providers.find((provider) => provider.supports(asset))?.name;
    const recent = addDays(dayOf(now()), -RECENT_DAYS);
    // Provisional: a recent day only a fallback had, or a Binance price that used a carried USD rate.
    const provisionalFrom =
      [...found.values()]
        .filter(
          (row) =>
            (row.provider !== preferred && row.day >= recent) ||
            (USD_BASED.has(row.provider) && run.usdOpenFrom !== null && row.day >= run.usdOpenFrom),
        )
        .map((row) => row.day)
        .sort()[0] ?? null;
    return { rows: [...found.values()], failed, provisionalFrom };
  }

  /**
   * Last day that needs no further question. Recent days stay open while they may still arrive: a weekday without a
   * rate or a fund price (the ECB publishes in the afternoon; its closing days and weekends have none), a crypto close that
   * is not published yet (after 00:35 UTC). A coin without data for the last days, or that no provider knows, is as
   * settled as it will get. A first entry of the last days may just be waiting for its close (nothing settled: `to` before
   * `start`).
   */
  function settledUpTo(asset: Asset, lastDay: string | null, start: string, end: string): string {
    const rests = restsOnWeekends(asset);
    const recentFrom = addDays(dayOf(now()), rests ? -FIAT_RECENT_DAYS : -RECENT_DAYS);
    const window = recentFrom > start ? recentFrom : start;
    // A market history row is no price of the chain: such a day stays open like one without a price.
    const hasPrice = new Set(listDailyPrices(db, { assetIds: [asset.id], from: window, to: end, history: false }).map((price) => price.day));
    // The day before the oldest day of the open window without a price (a later day having one does not close the
    // gap; fiat has none on weekends and ECB closing days), or `whenClosed`.
    const beforeGap = (to: string, whenClosed: string) => {
      const gap = dayRange(window, to).find((day) => !hasPrice.has(day) && !(rests && (isWeekend(day) || isEcbClosingDay(day))));
      return gap ? addDays(gap, -1) : whenClosed;
    };
    let settled: string;
    if (!lastDay) settled = start < recentFrom ? end : addDays(start, -1);
    else if (rests) settled = beforeGap(end, end);
    else if (lastDay < recentFrom) settled = end;
    else settled = beforeGap(lastDay, lastDay);
    if (rests) return settled;
    // The close of yesterday may not be published yet: a later refresh must still ask for it.
    const closed = lastClosedDay(now());
    return settled < closed ? settled : closed;
  }

  /**
   * Fills the days of one asset nobody asked for yet. Returns the rows written and whether a provider failed.
   * A new price source (a mapping in Settings, a source found by the server; record: price_mapping) fetches every day
   * again, and only a complete fetch replaces the stored prices of the old source, in one transaction. So an outage
   * never leaves a gap, and prices of two coins are never mixed. A source that became "none" (e.g. two coins under
   * one ticker) removes the old prices at once.
   */
  async function fillDaily({ asset, start }: Target, end: string, run: Run): Promise<{ written: number; failed: boolean }> {
    const changed = !sourceUnchanged(asset);
    const replace = () => {
      clearPrices(db, asset.id);
      setPriceMapping(db, asset.id, priceSourceKey(asset));
    };
    // A source that became none, or one nobody can use, has no old prices to keep; nor has a user mapping nobody can
    // use (a CoinGecko id without a key), even to the coin it had before: its prices would freeze while Settings says
    // that nothing prices it.
    const usable = providers.some((provider) => provider.supports(asset));
    if ((changed && (resolvePriceRef(asset) === null || !usable)) || (asset.priceRef && !usable)) {
      db.transaction(replace)();
      return { written: 0, failed: false };
    }
    if (!changed) setPriceMapping(db, asset.id, priceSourceKey(asset));
    // Coverage that does not reach the first needed day (its entries were removed and others came later) would
    // claim the days in between.
    const stored = changed ? null : getPriceCoverage(db, asset.id);
    const covered = stored && start <= addDays(stored.to, 1) ? stored : null;
    const ranges = missingRanges(start, end, covered);
    // No closed day yet (first held today): a new source takes over at once, so its latest price can be quoted.
    if (ranges.length === 0) {
      if (changed) db.transaction(replace)();
      return { written: 0, failed: false };
    }
    // Nobody can price it now (e.g. a CoinGecko id without a key): nothing is settled, a key added later still asks.
    if (!usable) return { written: 0, failed: false };
    const rows: PriceDaily[] = [];
    let failed = asset.kind === 'crypto' && run.usdFailed;
    let provisionalFrom: string | null = null;
    for (const [from, to] of ranges) {
      const range = await fetchRange(asset, from, to, run);
      rows.push(...range.rows);
      failed ||= range.failed;
      if (range.provisionalFrom && (!provisionalFrom || range.provisionalFrom < provisionalFrom)) provisionalFrom = range.provisionalFrom;
    }
    // A retry never replaces a price of an earlier (better) provider with one of a later provider.
    // The stored rows of an old source go with it, so they are no reason to keep a new row out.
    const known = changed ? [] : listDailyPrices(db, { assetIds: [asset.id], from: start, to: end });
    const present = new Map(known.map((price) => [price.day, price.provider]));
    const fetched = new Set(rows.map((row) => row.day));
    const spikes = spikeDays([...known.filter((price) => !fetched.has(price.day)), ...rows], end);
    if (spikes.size > 0) log.warn('Prices left out: they jump and come back', { asset: asset.id, days: [...spikes] });
    const kept = rows.filter((row) => !spikes.has(row.day) && (!present.has(row.day) || rank(row.provider) <= rank(present.get(row.day))));
    const saved = db.transaction(() => {
      // A new source that failed, or a found one that delivered nothing, keeps the old prices for a later try; a user
      // mapping that delivered nothing (e.g. a misspelled CoinGecko id) replaces them, so the asset shows as unpriced.
      if (!sameSource(asset) || (changed && (failed || (kept.length === 0 && !asset.priceRef)))) return false;
      if (changed) replace();
      upsertDailyPrices(db, kept);
      if (!failed) {
        const lastDay = lastDailyPriceDay(db, asset.id, end);
        // A day only a fallback had stays open (not covered); the days before it are done. An asset nobody has a
        // price for (e.g. a misspelled CoinGecko id) is settled too; fixing its mapping starts over.
        const from = covered && covered.from < start ? covered.from : start;
        let to = settledUpTo(asset, lastDay, start, end);
        if (provisionalFrom && addDays(provisionalFrom, -1) < to) to = addDays(provisionalFrom, -1);
        if (asset.id === 'USD') run.usdOpenFrom = to < end ? addDays(to, 1) : null;
        if (to >= from) setPriceCoverage(db, asset.id, { from, to });
      }
      return true;
    })();
    return { written: saved ? kept.length : 0, failed };
  }

  /**
   * Market history of crypto, and of the USD rate it is converted with, from config.priceHistoryFrom to the day before
   * the first needed day, for the asset price chart (DESIGN.md 2.4). Runs after the daily fill, only adds days without a
   * price, marks its rows (HISTORY_MARK: the valuation never reads them) and never moves the coverage, so an older
   * entry that arrives later gets its days from the whole chain. Fetched once (getPriceHistory); a failed fetch
   * keeps what came and asks again next time.
   */
  async function fillHistory({ asset, start: firstNeeded }: Target, run: Run): Promise<number> {
    const historyFrom = config.priceHistoryFrom;
    if (historyFrom === null || !(asset.id === 'USD' || asset.kind === 'crypto')) return 0;
    // The USD history follows a complete USD rate (the rates of today never come from it); crypto follows both.
    if (run.usdFailed || (asset.id !== 'USD' && run.usdHistoryFailed)) return 0;
    // Only the exchanges and the ECB have it. Done once for the providers that can price the asset now: a pair found
    // later (an older listing) fetches the days still missing.
    const asked = providers.filter((provider) => HISTORY_PROVIDERS.has(provider.name) && provider.supports(asset)).map((provider) => provider.name);
    if (asked.length === 0) return 0;
    const start = asset.id === 'USD' ? addDays(historyFrom, -FIAT_LOOKBACK_DAYS) : historyFrom;
    const done = `${start}|${asked.join(',')}`;
    const covered = getPriceCoverage(db, asset.id);
    const end = addDays(covered && covered.from < firstNeeded ? covered.from : firstNeeded, -1);
    if (end < start || getPriceHistory(db, asset.id) === done || !sourceUnchanged(asset)) return 0;
    const { rows, failed } = await fetchRange(asset, start, end, run, true);
    if (asset.id === 'USD' && failed) run.usdHistoryFailed = true;
    return db.transaction(() => {
      // The price source changed meanwhile (Settings): this history belongs to the old one.
      if (!sameSource(asset)) return 0;
      const present = new Map(listDailyPrices(db, { assetIds: [asset.id], from: start, to: end }).map((price) => [price.day, price.provider]));
      // A day without a price, or a history day a better provider has now (Binance back after a Kraken-only try).
      const better = (row: PriceDaily) => {
        const old = present.get(row.day);
        return old === undefined || (old.endsWith(HISTORY_MARK) && rank(row.provider) < rank(old.slice(0, -HISTORY_MARK.length)));
      };
      const added = rows.filter(better).map((row) => ({ ...row, provider: `${row.provider}${HISTORY_MARK}` }));
      upsertDailyPrices(db, added);
      if (!failed) setPriceHistory(db, asset.id, done);
      return added.length;
    })();
  }

  async function refreshDaily(all: Target[], run: Run, onNeeded?: () => void): Promise<number> {
    const end = addDays(dayOf(now()), -1);
    const cryptoAssets = all.filter(({ asset }) => resolvePriceRef(asset)?.coingeckoId).length;
    if (estimateMonthlyCredits(cryptoAssets) > COINGECKO_MONTHLY_CREDITS) {
      log.warn('CoinGecko Demo budget is too small for this many assets', { assets: cryptoAssets, limit: COINGECKO_MONTHLY_CREDITS });
    }
    let written = 0;
    for (const target of all) {
      try {
        const result = await fillDaily(target, end, run);
        written += result.written;
        if (target.asset.id === 'USD' && result.failed) run.usdFailed = true;
      } catch (error) {
        log.warn('Storing daily prices failed', { asset: target.asset.id, error: String(error) });
        if (target.asset.id === 'USD') run.usdFailed = true;
      }
    }
    onNeeded?.();
    // The last asset above and the first one below did not ask one after the other.
    run.silent.clear();
    for (const target of all) {
      try {
        written += await fillHistory(target, run);
      } catch (error) {
        log.warn('Storing price history failed', { asset: target.asset.id, error: String(error) });
        if (target.asset.id === 'USD') run.usdHistoryFailed = true;
      }
    }
    return written;
  }

  /** Quotes far off the last close: taken when the next one says the same (a coin can really crash). */
  const doubted = new Map<string, number>();
  function isBelievable(assetId: string, chf: number): boolean {
    const [last] = lastDailyPrices(db, [assetId], '9999-12-31');
    if (!last || last.day < addDays(dayOf(now()), -FIAT_LOOKBACK_DAYS) || !isJump(chf, last.chf)) {
      doubted.delete(assetId);
      return true;
    }
    const before = doubted.get(assetId);
    doubted.set(assetId, chf);
    return before !== undefined && !isJump(chf, before);
  }

  /** Each provider that offers latest prices quotes the assets the ones before it could not. */
  async function refreshLatest(all: Target[], run: Run): Promise<number> {
    const time = now().toISOString();
    let pending = all.map((target) => target.asset);
    let written = 0;
    for (const provider of providers) {
      const wanted = pending.filter((asset) => provider.supports(asset));
      if (!provider.latest || wanted.length === 0 || run.unavailable.has(provider)) continue;
      try {
        const quotes = await provider.latest(wanted);
        const rows = wanted.flatMap((asset) => {
          const chf = quotes.get(asset.id);
          return isPrice(chf) && sameSource(asset) && isBelievable(asset.id, chf) ? [{ assetId: asset.id, chf, time, provider: provider.name }] : [];
        });
        db.transaction(() => {
          written += upsertLatestPrices(db, rows);
          // A first quote records its source, so a later change of source is noticed.
          for (const row of rows) if (getPriceMapping(db, row.assetId) === null) setPriceMapping(db, row.assetId, priceSourceKey(getAsset(db, row.assetId)!));
        })();
        const quoted = new Set(rows.map((row) => row.assetId));
        // An asset whose price source changed meanwhile is not asked again either (its quotes would be dropped).
        pending = pending.filter((asset) => !quoted.has(asset.id) && sameSource(asset));
      } catch (error) {
        if (!markUnavailable(provider, error, run)) log.warn('Fetching latest prices failed', { provider: provider.name, error: String(error) });
      }
    }
    return written;
  }

  /** Exchanges with listings each asset is held on (or was), from its entries and reported balances. */
  function heldVenues(): (asset: Asset) => PriceVenue[] {
    const held = sourceKindsByAsset(db);
    // Source kinds and venues share their names (a Kraken source holds on venue kraken).
    return (asset) => PRICE_VENUES.filter((venue) => held.get(asset.id)?.includes(venue));
  }

  /**
   * Crypto assets without a user mapping that need a price source: none found yet, held on other exchanges than when
   * it was found, found with another CoinGecko key state, or "nothing found" / found with missing data a day ago.
   * Stablecoins keep their USD peg, contract tokens need a mapping.
   */
  function needsResolving(asset: Asset, heldOn: PriceVenue[]): boolean {
    if (asset.kind !== 'crypto' || asset.priceRef || KNOWN_COINS[asset.id]?.usdPeg || !TICKER.test(asset.id)) return false;
    const auto = asset.autoPrice;
    if (!auto || (auto.heldOn ?? []).join() !== heldOn.join()) return true;
    // A registry coin has its CoinGecko id already, so a key added or removed changes nothing.
    if (auto.withCoingecko !== (coingeckoKey() !== null) && !KNOWN_COINS[asset.id]) return true;
    return (auto.ref === null || auto.settled === false) && now().getTime() - Date.parse(auto.resolvedAt) >= RESOLVE_AGAIN_MS;
  }

  /**
   * Finds a price source for the assets that need one (resolve.ts) and stores it on the asset. An asset held on an
   * exchange whose listing cannot be read waits, and a price that cannot be read stops this for the run, so a network
   * problem never marks an asset as "not found". Another missing listing or CoinGecko gives an unsettled result.
   */
  async function resolveSources(all: Target[]): Promise<void> {
    const key = coingeckoKey();
    const heldOn = heldVenues();
    const due = all.map((target) => target.asset).filter((asset) => needsResolving(asset, heldOn(asset)));
    if (due.length === 0) return;
    try {
      const listings = await loadListings({ db, http, now, log, coingeckoKey: key });
      const pending = due.filter((asset) => !heldOn(asset).some((venue) => listings.missing.includes(venue)));
      const candidates = new Map(pending.map((asset) => [asset.id, candidateMarkets(asset.id, listings)]));
      const usd = new Map<string, number>();
      const coingeckoIds = new Map<string, string[]>();
      for (const data of marketData) {
        const markets = [...candidates.values()].flat().filter((candidate) => candidate.market.venue === data.venue);
        if (markets.length === 0) continue;
        const prices = await usdTickers(
          data,
          markets.map((candidate) => candidate.market),
        );
        for (const [symbol, price] of prices) usd.set(`${data.venue}:${symbol}`, price);
      }
      // A registry coin keeps its CoinGecko id; the others are looked up by symbol.
      for (const asset of pending) {
        if (listings.coingecko && !KNOWN_COINS[asset.id]) coingeckoIds.set(asset.id, coingeckoCandidates(asset.symbol, listings.coingecko));
      }
      // CoinGecko failing (e.g. a refused key) leaves it out for this run; the exchanges still decide.
      let coins: Map<string, CoinMarket> | null = null;
      if (key && listings.coingecko) {
        coins = await coingeckoMarkets(http, key, [...new Set([...coingeckoIds.values()].flat())]).catch((error: unknown) => {
          log.warn('Reading CoinGecko markets failed', { error: String(error) });
          return null;
        });
      }
      /** Whether a pair trades now: from its listing entry, or its stored state while that listing is missing or old. */
      const trades = (market: Market) =>
        listings.missing.includes(market.venue) || listings.stale.includes(market.venue)
          ? !market.delisted
          : (listings.markets[market.venue].find((item) => item.symbol === market.symbol)?.active ?? false);
      for (const asset of pending) {
        const found = resolvePrice({
          symbol: asset.symbol,
          heldOn: heldOn(asset),
          candidates: candidates.get(asset.id)!.map((candidate) => ({ ...candidate, usd: usd.get(`${candidate.market.venue}:${candidate.market.symbol}`) })),
          coingecko: coins && new Map((coingeckoIds.get(asset.id) ?? []).flatMap((id) => (coins.has(id) ? [[id, coins.get(id)!] as const] : []))),
          withCoingecko: key !== null,
          complete: listings.complete && (key === null || coins !== null),
          stale: listings.stale,
          registryCoingeckoId: KNOWN_COINS[asset.id]?.coingeckoId,
          now: now(),
        });
        // A result with something missing never replaces a source found before: it is only asked again in a day. Nor
        // does "nothing found" for a coin no exchange lists while CoinGecko cannot be asked (the key was removed):
        // its CoinGecko id stays, and so does its history. The kept pairs take their trading state from the listing.
        const before = asset.autoPrice;
        const kept = before?.ref && {
          ...before.ref,
          markets: before.ref.markets?.map((market): Market => {
            const { delisted: _stored, ...pair } = market;
            return trades(market) ? pair : { ...pair, delisted: true };
          }),
        };
        const unaskable = found.ref === null && key === null && candidates.get(asset.id)!.length === 0 && Boolean(before?.ref?.coingeckoId);
        const unaskableNote = `Only CoinGecko prices ${asset.symbol}, and no CoinGecko key is set. A free key is enough: Settings, Price sources.`;
        const auto = kept && (!found.settled || unaskable) ? { ...found, ref: kept, note: unaskable ? unaskableNote : before!.note } : found;
        // The stored latest quote stays only if the new source can still quote it: its CoinGecko id, the exchange of a
        // pair that trades, the USD peg. So a stopped pair's last trade is never a current price. A settled "none"
        // (e.g. two coins under one ticker) removes the old prices at once, also in a latest-only run.
        const quoting = [
          ...(auto.ref?.coingeckoId ? ['coingecko'] : []),
          ...(auto.ref?.markets ?? []).filter((market) => !market.delisted).map((market) => MARKET_PROVIDERS[market.venue]),
          ...(auto.ref?.usdPeg ? [USD_PEG_PROVIDER] : []),
        ];
        db.transaction(() => {
          // A mapping set in Settings meanwhile wins: the search result is not used.
          if (getAsset(db, asset.id)?.priceRef) return;
          setAutoPrice(db, asset.id, auto);
          if (auto.ref === null && auto.settled) clearPrices(db, asset.id);
          // A first search with something missing keeps a quote stored before (it is searched again in a day).
          else if (before || auto.settled) keepLatestPriceFrom(db, asset.id, quoting);
        })();
        if (!auto.ref) log.warn('No price source found', { asset: asset.id, note: auto.note });
      }
    } catch (error) {
      log.warn('Finding price sources failed, trying again at the next refresh', { error: String(error) });
    }
  }

  async function run(kind: 'daily' | 'latest' | 'all', onNeeded?: () => void): Promise<PriceRefreshResult> {
    // The demo has fixed prices and makes no network calls.
    if (config.demo) return { daily: 0, latest: 0, unpriced: [] };
    refreshKey();
    await resolveSources(targets());
    // An asset still waiting for its source, or whose new source is not settled while it has prices of another one,
    // keeps what it has until a later run settles it (an asset without prices has nothing to keep).
    const heldOn = heldVenues();
    const withPrices = pricedAssetIds(db);
    const all = targets().filter(
      ({ asset }) =>
        !needsResolving(asset, heldOn(asset)) &&
        (asset.priceRef !== null || asset.autoPrice?.settled !== false || sourceUnchanged(asset) || !withPrices.has(asset.id)),
    );
    // A latest quote of a new source waits until its days are fetched (fillDaily replaces the old ones).
    const run: Run = { unavailable: new Set(), skippedSilent: new Set(), silent: new Map(), usdFailed: false, usdOpenFrom: null, usdHistoryFailed: false };
    const daily = kind === 'latest' ? 0 : await refreshDaily(all, run, onNeeded);
    const latest = kind === 'daily' ? 0 : await refreshLatest(all.filter(({ asset }) => sourceUnchanged(asset)), run);
    const priced = pricedAssetIds(db);
    const unpriced = all.map(({ asset }) => asset.id).filter((id) => !priced.has(id));
    // Said once per change, not at every refresh.
    if (unpriced.join() !== lastUnpriced && unpriced.length > 0) log.warn('Assets without a price', { assets: unpriced });
    lastUnpriced = unpriced.join();
    return { daily, latest, unpriced };
  }

  let lastUnpriced = '';
  // Refreshes never overlap: the coverage bookkeeping and the USD rate need the earlier run to be finished.
  const lock = createLock();
  return { refresh: (kind, onNeeded) => lock.run(() => run(kind, onNeeded)) };
}

/** A daily price after gap filling: `sourceDay` is the day of the real observation used (stale after 3 days). */
export interface FilledDailyPrice {
  assetId: string;
  day: string;
  chf: number;
  sourceDay: string;
  provider: string;
}

/** Reads CHF prices for the given days, gaps filled with the last known price (original day kept). */
export function getDailyPrices(db: Db, query: { assetIds?: string[]; from: string; to: string }): FilledDailyPrice[] {
  const observed = groupBy(listDailyPrices(db, { assetIds: query.assetIds, to: query.to }), (price) => price.assetId);
  const days = dayRange(query.from, query.to);
  const result: FilledDailyPrice[] = [];
  for (const [assetId, prices] of observed) {
    let last: PriceDaily | undefined;
    let next = 0;
    for (const day of days) {
      while (next < prices.length && prices[next]!.day <= day) last = prices[next++];
      if (last) result.push({ assetId, day, chf: last.chf, sourceDay: last.day, provider: last.provider });
    }
  }
  return result;
}

/** The last daily close of each asset (days compare as text; the first of equal days wins). */
function lastCloses(daily: PriceDaily[]): PriceDaily[] {
  const last = new Map<string, PriceDaily>();
  for (const price of daily) {
    const known = last.get(price.assetId);
    if (!known || price.day > known.day) last.set(price.assetId, price);
  }
  return [...last.values()];
}

interface ValuationPrices {
  /** pricesInCurrency of every daily price the valuation uses. */
  prices: Record<DisplayCurrency, EnginePrice[]>;
  /** All latestInCurrency needs of the daily prices. */
  closes: PriceDaily[];
}

/**
 * The daily prices holdings and flows are valued with (no market history, HISTORY_MARK) up to `today`, in both display
 * currencies. Kept in memory until a daily price changes and shared by the engine and the pages: never change it.
 */
export const valuationPrices = keepUntilChanged(['price_daily'], (db: Db, today: string): ValuationPrices => {
  const daily = listDailyPrices(db, { to: today, history: false });
  return { prices: inBothCurrencies(daily, today), closes: lastCloses(daily) };
});

const marketPricesSince = keepUntilChanged(['price_daily'], (db: Db, today: string, from: string) =>
  inBothCurrencies([...listDailyPrices(db, { to: today, history: false }), ...listDailyPrices(db, { from, to: today, history: true })], today),
);

/** The daily prices of valuationPrices plus the market history from marketPricesFrom on. Kept and shared like those. */
export const marketPrices = (db: Db, today: string) => marketPricesSince(db, today, marketPricesFrom(db) ?? '');

function inBothCurrencies(daily: PriceDaily[], until: string): Record<DisplayCurrency, EnginePrice[]> {
  return { CHF: pricesInCurrency(daily, 'CHF', until), USD: pricesInCurrency(daily, 'USD', until) };
}

/**
 * Converts stored CHF prices into engine prices of a display currency.
 *
 * CHF: rows as stored (CHF itself is 1 and has no rows); the engine fills gaps with the last known price.
 * USD: one row per day from each asset's first observation to `until`: the last known CHF price of that day divided
 * by the last known USD-in-CHF rate of that day (weekends carried forward). So a carried CHF price is always valued
 * at the FX rate of the valuation day, never at the rate of its observation day. CHF gets rows of 1 / rate; USD itself
 * is 1 and has no rows. Days before the first USD rate have no USD price. The engine sees no gaps up to `until`.
 */
export function pricesInCurrency(prices: PriceDaily[], currency: DisplayCurrency, until: string): EnginePrice[] {
  if (currency === 'CHF') {
    return prices
      .filter((price) => price.assetId !== 'CHF' && price.day <= until)
      .map(({ assetId, day, chf }) => ({ assetId, day, price: chf }));
  }
  const byAsset = new Map<string, Map<string, number>>();
  for (const price of prices) {
    if (price.assetId === 'CHF' || price.day > until) continue;
    if (!byAsset.has(price.assetId)) byAsset.set(price.assetId, new Map());
    byAsset.get(price.assetId)!.set(price.day, price.chf);
  }
  const usd = byAsset.get('USD');
  if (!usd || usd.size === 0) return [];
  const firstRateDay = [...usd.keys()].sort()[0]!;
  // USD rate of every day from the first rate to `until`, carried forward.
  const rates = new Map<string, number>();
  let rate = 0;
  for (const day of dayRange(firstRateDay, until)) {
    rate = usd.get(day) ?? rate;
    rates.set(day, rate);
  }

  const result: EnginePrice[] = [];
  for (const [day, value] of rates) result.push({ assetId: 'CHF', day, price: 1 / value });
  for (const [assetId, observed] of byAsset) {
    if (assetId === 'USD') continue;
    let last: number | null = null;
    for (const day of dayRange([...observed.keys()].sort()[0]!, until)) {
      last = observed.get(day) ?? last;
      const dayRate = rates.get(day);
      if (last !== null && dayRate !== undefined) result.push({ assetId, day, price: last / dayRate });
    }
  }
  return result;
}

/**
 * Current prices in a display currency, for today's values. Each asset uses the newer of its latest quote and its last
 * daily close (`time` tells how old it is). In USD all of them, and CHF, are converted at the
 * same current USD rate (latest USD quote, else the last daily one), so today's values never mix two FX rates.
 */
export function latestInCurrency(latest: PriceLatest[], daily: PriceDaily[], currency: DisplayCurrency): EngineLatestPrice[] {
  // The newer observation wins, so a stale latest quote never hides a newer daily close.
  const current = new Map<string, { chf: number; time: string }>();
  const offer = (assetId: string, chf: number, time: string) => {
    const known = current.get(assetId);
    if (!known || Date.parse(time) > Date.parse(known.time)) current.set(assetId, { chf, time });
  };
  for (const price of lastCloses(daily)) offer(price.assetId, price.chf, `${price.day}T23:59:59.999Z`);
  for (const price of latest) offer(price.assetId, price.chf, price.time);
  current.delete('CHF');
  const toEngine = (rate: number) =>
    [...current]
      .filter(([assetId]) => assetId !== currency)
      .map(([assetId, { chf, time }]) => ({ assetId, price: chf / rate, time }));

  if (currency === 'CHF') return toEngine(1);
  const usd = current.get('USD');
  if (!usd) return [];
  return [...toEngine(usd.chf), { assetId: 'CHF', price: 1 / usd.chf, time: usd.time }];
}

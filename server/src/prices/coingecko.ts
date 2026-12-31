// Crypto prices in CHF from the CoinGecko Demo API (DESIGN.md 2.4). Free key, 10k credits per month.
import { DAY_MS, type Asset, type RateLimitedHttp } from '@wealthview/shared';
import { pushTo } from '../sync/maps';
import { resolvePriceRef } from './assets';
import type { PriceProvider } from './index';
import { dayOf, endOfDayMs, isUnknownAssetError, lastClosedDay, ProviderUnavailableError, PUBLISH_DELAY_MS } from './util';

export const COINGECKO_API = 'https://api.coingecko.com/api/v3';
/** The header a Demo key is sent in. */
export const coingeckoKeyHeader = (key: string) => ({ 'x-cg-demo-api-key': key });
const HOUR_MS = 3_600_000;
/** A chart point counts as the end-of-day price when it lies this close to 00:00 UTC. */
const MIDNIGHT_TOLERANCE_MS = HOUR_MS / 2;
/** The Demo plan only serves the last 365 days; two minutes of margin so a request never crosses the limit. */
const HISTORY_MS = 365 * DAY_MS - 2 * 60_000;

/** A latest quote not updated for this long is not the current price (CoinGecko updates every few minutes). */
const STALE_QUOTE_MS = HOUR_MS;

export const COINGECKO_MONTHLY_CREDITS = 10_000;

/**
 * Credits per month: one call for all latest prices every `latestEveryMinutes`, one top-up call per asset and day,
 * and the one-time backfill (one call per asset, as the Demo history is a single 365-day range).
 */
export function estimateMonthlyCredits(assetCount: number, latestEveryMinutes = 15): number {
  // 31 days: the longest month.
  const latestCalls = (31 * 24 * 60) / latestEveryMinutes;
  return latestCalls + assetCount * 31 + assetCount;
}

type ChartPoint = [timestampMs: number, price: number];

/** Picks per day the point closest to the end of that day (00:00 UTC of the next day) within the tolerance. */
function endOfDayPrices(points: ChartPoint[], from: string, to: string, newest: number): { day: string; chf: number }[] {
  const best = new Map<string, { distance: number; chf: number }>();
  for (const [time, price] of points) {
    if (time > newest) continue;
    const midnight = Math.round(time / DAY_MS) * DAY_MS;
    const distance = Math.abs(time - midnight);
    const day = dayOf(new Date(midnight - DAY_MS));
    if (distance > MIDNIGHT_TOLERANCE_MS || day < from || day > to || !(price > 0)) continue;
    if (distance < (best.get(day)?.distance ?? Infinity)) best.set(day, { distance, chf: price });
  }
  return [...best].map(([day, { chf }]) => ({ day, chf })).sort((a, b) => a.day.localeCompare(b.day));
}

export function createCoinGeckoProvider(deps: {
  http: RateLimitedHttp;
  /** Reads the Demo key; null = no key configured. */
  apiKey: () => string | null;
  now: () => Date;
}): PriceProvider {
  const { http, apiKey, now } = deps;
  // The Demo plan allows 100 calls per minute: 1 a second after a burst of 5 is at most 65 in any 60 seconds.
  http.configure('api.coingecko.com', { capacity: 5, refillPerSec: 1 });
  const get = <T>(path: string): Promise<T> => {
    const key = apiKey();
    if (!key) throw new ProviderUnavailableError('No CoinGecko API key configured');
    return http.json<T>(`${COINGECKO_API}${path}`, { headers: coingeckoKeyHeader(key) });
  };
  const coingeckoId = (asset: Asset) => (asset.kind === 'crypto' ? resolvePriceRef(asset)?.coingeckoId : undefined);

  return {
    name: 'coingecko',
    // Without a key CoinGecko is not part of the chain at all, so the days the next providers deliver are settled.
    supports: (asset) => Boolean(coingeckoId(asset)) && apiKey() !== null,
    async daily(asset, from, to) {
      const id = coingeckoId(asset);
      // Oldest day whose end-of-day point lies inside the 365 days.
      const limit = now().getTime() - HISTORY_MS;
      const earliest = dayOf(new Date(limit - 1));
      const start = from < earliest ? earliest : from;
      // Newest day whose close is published: its 00:00 point is at least 35 minutes old (the data of the last day
      // from the current time is 5-minutely, so an unpublished close would be replaced by a point from 23:40).
      const published = lastClosedDay(now());
      const end = to > published ? published : to;
      if (!id || start > end) return [];
      // Ranges above 90 days come as daily points at 00:00 UTC, shorter ones hourly: both contain the midnight points.
      const fromSeconds = Math.floor(Math.max(endOfDayMs(start) - HOUR_MS, limit) / 1000);
      const toSeconds = Math.floor((endOfDayMs(end) + HOUR_MS) / 1000);
      try {
        const chart = await get<{ prices: ChartPoint[] }>(
          `/coins/${encodeURIComponent(id)}/market_chart/range?vs_currency=chf&from=${fromSeconds}&to=${toSeconds}`,
        );
        return endOfDayPrices(chart.prices, start, end, now().getTime() - PUBLISH_DELAY_MS);
      } catch (error) {
        if (isUnknownAssetError(error, [404])) return [];
        throw error;
      }
    },
    async latest(assets) {
      // Several assets can share one CoinGecko id.
      const ids = new Map<string, string[]>();
      for (const asset of assets) {
        const id = coingeckoId(asset);
        if (id) pushTo(ids, id, asset.id);
      }
      const result = new Map<string, number>();
      if (ids.size === 0) return result;
      const prices = await get<Record<string, { chf?: number; last_updated_at?: number }>>(
        `/simple/price?ids=${[...ids.keys()].map(encodeURIComponent).join(',')}&vs_currencies=chf&include_last_updated_at=true`,
      );
      for (const [id, assetIds] of ids) {
        const { chf, last_updated_at: updated } = prices[id] ?? {};
        // A coin that stopped updating has no current price.
        const stale = updated !== undefined && now().getTime() - updated * 1000 > STALE_QUOTE_MS;
        if (chf !== undefined && chf > 0 && !stale) assetIds.forEach((assetId) => result.set(assetId, chf));
      }
      return result;
    },
  };
}

/** A coin on CoinGecko: market cap rank and USD price now (null if CoinGecko has none). */
export interface CoinMarket {
  rank: number | null;
  usd: number | null;
}

/** Ids per /coins/markets call (the API's page size). */
const MARKETS_PER_CALL = 250;

/**
 * Market cap rank and USD price now of the given CoinGecko coins (`/coins/markets`), to tell coins with the same symbol
 * apart (resolve.ts). A coin without market data is left out.
 */
export async function coingeckoMarkets(http: RateLimitedHttp, key: string, ids: string[]): Promise<Map<string, CoinMarket>> {
  const result = new Map<string, CoinMarket>();
  for (let index = 0; index < ids.length; index += MARKETS_PER_CALL) {
    const page = ids.slice(index, index + MARKETS_PER_CALL);
    const rows = await http.json<{ id: string; market_cap_rank: number | null; current_price: number | null }[]>(
      `${COINGECKO_API}/coins/markets?vs_currency=usd&ids=${page.map(encodeURIComponent).join(',')}&per_page=${MARKETS_PER_CALL}`,
      { headers: coingeckoKeyHeader(key) },
    );
    for (const row of rows) result.set(row.id, { rank: row.market_cap_rank ?? null, usd: row.current_price ?? null });
  }
  return result;
}

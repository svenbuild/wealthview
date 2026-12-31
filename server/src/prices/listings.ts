// Public listings of the exchanges and of CoinGecko, so the price service finds a source for a new asset by itself
// (DESIGN.md 2.4). Cached in the setting table and read again about once a day. Endpoints checked with real calls on
// 2026-11-22: Binance /api/v3/exchangeInfo (spot docs), Kraken /0/public/AssetPairs, Revolut X
// /api/1.0/public/configuration/pairs (official OpenAPI spec 1.0.0), CoinGecko /api/v3/coins/list (needs the key here).
import { DAY_MS, type Logger, type PriceVenue, type RateLimitedHttp } from '@wealthview/shared';
import { mapAsset } from '../connectors/kraken/assets';
import type { Db } from '../db/db';
import { getSetting, setSetting } from '../db/repo/settings';
import { COINGECKO_API, coingeckoKeyHeader } from './coingecko';

/** One trading pair: `symbol` as the market data endpoints take it; base and quote as WealthView asset ids. */
interface Listing {
  symbol: string;
  base: string;
  quote: string;
  /** Trading now (Binance TRADING, Kraken online, Revolut X active); a delisted pair can still have history. */
  active: boolean;
}

export interface CoinListItem {
  id: string;
  symbol: string;
  name: string;
}

export interface Listings {
  /** Empty for an exchange whose listing could not be read (see `missing`). */
  markets: Record<PriceVenue, Listing[]>;
  /** null without a CoinGecko key, or when its list could not be read. */
  coingecko: CoinListItem[] | null;
  /** Exchanges whose listing could not be read and has no cache. */
  missing: PriceVenue[];
  /** Exchanges whose listing comes from a cache older than a day (its new read failed). */
  stale: PriceVenue[];
  /** Every listing (and the CoinGecko list, with a key) is there and not older than a day. */
  complete: boolean;
}

/** A cached listing older than this is read again. */
const LISTING_MAX_AGE_MS = DAY_MS;

interface Cached<T> {
  fetchedAt: string;
  items: T;
}

const settingKey = (name: string) => `price_listing:${name}`;

/** Binance spot pairs. showPermissionSets=false keeps the answer at about 7 MB instead of 18 MB. */
async function binanceListing(http: RateLimitedHttp): Promise<Listing[]> {
  const info = await http.json<{ symbols: { symbol: string; status: string; baseAsset: string; quoteAsset: string }[] }>(
    'https://api.binance.com/api/v3/exchangeInfo?showPermissionSets=false',
  );
  return info.symbols.map((item) => ({ symbol: item.symbol, base: item.baseAsset, quote: item.quoteAsset, active: item.status === 'TRADING' }));
}

/** Kraken pairs; base and quote are Kraken codes (XXBT, ZUSD), mapped like the connector maps them. */
async function krakenListing(http: RateLimitedHttp): Promise<Listing[]> {
  const pairs = async (query: string) => {
    const answer = await http.json<{ error: string[]; result?: Record<string, { base: string; quote: string; status?: string }> }>(`https://api.kraken.com/0/public/AssetPairs${query}`);
    if (answer.error.length > 0 || !answer.result) throw new Error(`Kraken AssetPairs failed: ${answer.error.join(', ')}`);
    return Object.entries(answer.result);
  };
  // Shares as tokens (xStocks) are listed only when asked for.
  return [...(await pairs('')), ...(await pairs('?aclass_base=tokenized_asset'))].flatMap(([symbol, pair]) => {
    const base = mapAsset(pair.base);
    const quote = mapAsset(pair.quote);
    return base && quote ? [{ symbol, base, quote, active: pair.status === 'online' }] : [];
  });
}

/** Revolut X pairs ("BTC/USD"); the candle and ticker endpoints take "BTC-USD". */
async function revolutxListing(http: RateLimitedHttp): Promise<Listing[]> {
  const pairs = await http.json<Record<string, { base: string; quote: string; status: string }>>(
    'https://revx.revolut.com/api/1.0/public/configuration/pairs',
  );
  return Object.values(pairs).map((pair) => ({ symbol: `${pair.base}-${pair.quote}`, base: pair.base, quote: pair.quote, active: pair.status === 'active' }));
}

async function coinList(http: RateLimitedHttp, key: string): Promise<CoinListItem[]> {
  const list = await http.json<CoinListItem[]>(`${COINGECKO_API}/coins/list`, { headers: coingeckoKeyHeader(key) });
  return list.map(({ id, symbol, name }) => ({ id, symbol, name }));
}

const FETCHERS: Record<PriceVenue, (http: RateLimitedHttp) => Promise<Listing[]>> = {
  binance: binanceListing,
  kraken: krakenListing,
  revolutx: revolutxListing,
};

/** A cached listing, null when there is none or it cannot be read. */
function cachedListing<T>(db: Db, name: string): Cached<T> | null {
  try {
    const cached = JSON.parse(getSetting(db, settingKey(name)) ?? 'null') as Cached<T> | null;
    return cached && typeof cached.fetchedAt === 'string' && Array.isArray(cached.items) ? cached : null;
  } catch {
    return null;
  }
}

/**
 * The listings, each from the cache while it is younger than a day, else read again (and cached). A listing that
 * cannot be read keeps its old cache; without one it is missing, and the caller resolves nothing that depends on it.
 */
export async function loadListings(deps: { db: Db; http: RateLimitedHttp; now: () => Date; log: Logger; coingeckoKey: string | null }): Promise<Listings> {
  const { db, http, now, log } = deps;
  /** Listings older than a day because their new read failed: usable, but a result from them is not settled. */
  const stale: string[] = [];
  const load = async <T>(name: string, fetch: () => Promise<T[]>): Promise<T[] | null> => {
    const cached = cachedListing<T[]>(db, name);
    if (cached && now().getTime() - Date.parse(cached.fetchedAt) < LISTING_MAX_AGE_MS) return cached.items;
    try {
      const items = await fetch();
      setSetting(db, settingKey(name), JSON.stringify({ fetchedAt: now().toISOString(), items } satisfies Cached<T[]>));
      return items;
    } catch (error) {
      log.warn('Reading a price listing failed', { listing: name, error: String(error) });
      if (cached) stale.push(name);
      return cached?.items ?? null;
    }
  };
  const markets = {} as Record<PriceVenue, Listing[]>;
  const missing: PriceVenue[] = [];
  for (const venue of Object.keys(FETCHERS) as PriceVenue[]) {
    const items = await load(venue, () => FETCHERS[venue](http));
    if (!items) missing.push(venue);
    markets[venue] = items ?? [];
  }
  const key = deps.coingeckoKey;
  const coingecko = key ? await load('coingecko', () => coinList(http, key)) : null;
  const staleVenues = (Object.keys(FETCHERS) as PriceVenue[]).filter((venue) => stale.includes(venue));
  return { markets, coingecko, missing, stale: staleVenues, complete: stale.length === 0 && missing.length === 0 && (!key || coingecko !== null) };
}

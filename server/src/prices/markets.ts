// Crypto prices from the public market data of the exchanges (DESIGN.md 2.4): the daily close in the quote asset times
// USD in CHF of the same day. USD stablecoin quotes count as 1 USD, a BTC quote (Binance only) goes through BTCUSDT of
// the same day. Endpoints checked with real calls on 2026-11-22:
// - Binance /api/v3/klines (1d, paged by 1000, full history) and /api/v3/ticker/price (all pairs);
// - Kraken /0/public/OHLC (1440, only the 720 newest days) and /0/public/Ticker (c = last trade);
// - Revolut X /api/1.0/public/candles/{symbol} (1440, at most 1000 per call, mid price without trades) and
//   /api/1.0/public/tickers (one row per pair and region).
import { DAY_MS, type Asset, type PriceVenue, type RateLimitedHttp } from '@wealthview/shared';
import { marketOf, resolvePriceRef } from './assets';
import type { PriceProvider } from './index';
import { dayOf, endOfDayMs, isUnknownAssetError } from './util';

/** Provider names in price_daily. All of them multiply by the USD rate of the day. */
export const MARKET_PROVIDERS: Record<PriceVenue, string> = { binance: 'binance-usd', kraken: 'kraken-usd', revolutx: 'revolutx-usd' };

/** The public market data of one exchange, prices in the pair's quote asset. */
export interface MarketData {
  venue: PriceVenue;
  /** Close of every completed day of [from, to] (the price at the end of that UTC day). */
  closes(symbol: string, from: string, to: string): Promise<Map<string, number>>;
  /** Current prices of the pairs that have one. */
  tickers(symbols: string[]): Promise<Map<string, number>>;
}

/** The pair a BTC quote is converted with, and the USD stablecoins counted as 1 USD. */
const BTC_PAIR = 'BTCUSDT';
const USD_QUOTES = new Set(['USD', 'USDT', 'USDC', 'FDUSD']);

export function binanceData(http: RateLimitedHttp, now: () => Date): MarketData {
  http.configure('api.binance.com', { capacity: 2, refillPerSec: 2 });
  const PER_CALL = 1000;
  type Kline = [number, string, string, string, string, string, number, ...unknown[]];
  return {
    venue: 'binance',
    async closes(symbol, from, to) {
      const result = new Map<string, number>();
      const end = endOfDayMs(to) - 1;
      let start = Date.parse(`${from}T00:00:00Z`);
      while (start <= end) {
        let klines: Kline[];
        try {
          klines = await http.json<Kline[]>(`https://api.binance.com/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d&startTime=${start}&endTime=${end}&limit=${PER_CALL}`);
        } catch (error) {
          if (isUnknownAssetError(error, [400])) return result; // "Invalid symbol"
          throw error;
        }
        // A candle still running has no final close yet.
        for (const [openTime, , , , close, , closeTime] of klines) if (closeTime < now().getTime()) result.set(dayOf(new Date(openTime)), Number(close));
        if (klines.length < PER_CALL) break;
        const next = klines[klines.length - 1]![0] + DAY_MS;
        if (!(next > start + DAY_MS)) throw new Error('Binance sent the same days again');
        start = next;
      }
      return result;
    },
    async tickers(symbols) {
      // All pairs in one call: one unknown symbol would fail a request that lists symbols.
      const all = await http.json<{ symbol: string; price: string }[]>('https://api.binance.com/api/v3/ticker/price');
      const wanted = new Set(symbols);
      return new Map(all.filter((ticker) => wanted.has(ticker.symbol)).map((ticker) => [ticker.symbol, Number(ticker.price)]));
    },
  };
}

interface KrakenAnswer<T> {
  error: string[];
  result?: T;
}

/** Kraken answers HTTP 200 with an error list; an unknown pair is "no data", anything else fails. */
function krakenResult<T>(answer: KrakenAnswer<T>): T | null {
  if (answer.error.some((error) => error.startsWith('EQuery:Unknown asset pair'))) return null;
  if (answer.error.length > 0 || !answer.result) throw new Error(`Kraken: ${answer.error.join(', ')}`);
  return answer.result;
}

/** Pairs of shares as tokens ("AAPLxUSD") are quoted only when their class is named. */
const classOf = (symbol: string) => (/x(USD|USDC|USDT)$/.test(symbol) ? '&asset_class=tokenized_asset' : '');

export function krakenData(http: RateLimitedHttp, now: () => Date): MarketData {
  http.configure('api.kraken.com', { capacity: 1, refillPerSec: 1 });
  return {
    venue: 'kraken',
    async closes(symbol, from, to) {
      // Kraken serves only the 720 newest daily candles, whatever `since` says; older days come from the next provider.
      const since = Date.parse(`${from}T00:00:00Z`) / 1000 - 1;
      type Candle = [number, string, string, string, string, ...unknown[]];
      const result = krakenResult(await http.json<KrakenAnswer<Record<string, Candle[] | number>>>(`https://api.kraken.com/0/public/OHLC?pair=${symbol}&interval=1440&since=${since}${classOf(symbol)}`));
      const candles = Object.values(result ?? {}).find(Array.isArray) ?? [];
      const closes = new Map<string, number>();
      for (const [time, , , , close] of candles) {
        const day = dayOf(new Date(time * 1000));
        if (day >= from && day <= to && (time + 86_400) * 1000 <= now().getTime()) closes.set(day, Number(close));
      }
      return closes;
    },
    async tickers(symbols) {
      type Tickers = Record<string, { c: [string, string] }>;
      const ask = async (pairs: string[]) => krakenResult(await http.json<KrakenAnswer<Tickers>>(`https://api.kraken.com/0/public/Ticker?pair=${pairs.join(',')}${classOf(pairs[0]!)}`));
      const result = new Map<string, number>();
      for (const group of [symbols.filter((symbol) => !classOf(symbol)), symbols.filter(classOf)]) {
        if (group.length === 0) continue;
        // One unknown pair (delisted since the listing was read) fails a call for several: then each is asked alone.
        const all: Tickers = (await ask(group)) ?? Object.assign({}, ...(await Promise.all(group.map(async (symbol) => (await ask([symbol])) ?? {}))));
        for (const [symbol, ticker] of Object.entries(all)) result.set(symbol, Number(ticker.c[0]));
      }
      return result;
    },
  };
}

export function revolutxData(http: RateLimitedHttp, now: () => Date): MarketData {
  http.configure('revx.revolut.com', { capacity: 1, refillPerSec: 1, retryAfterUnit: 'milliseconds' });
  const PER_CALL_DAYS = 1000;
  return {
    venue: 'revolutx',
    async closes(symbol, from, to) {
      const closes = new Map<string, number>();
      const end = Math.min(endOfDayMs(to), now().getTime());
      for (let since = Date.parse(`${from}T00:00:00Z`); since < end; since += PER_CALL_DAYS * DAY_MS) {
        const until = Math.min(since + PER_CALL_DAYS * DAY_MS - 1, end);
        let answer: { data: { start: number; close: string }[] };
        try {
          answer = await http.json(`https://revx.revolut.com/api/1.0/public/candles/${symbol}?interval=1440&since=${since}&until=${until}`);
        } catch (error) {
          if (isUnknownAssetError(error, [400, 404])) return closes;
          throw error;
        }
        for (const candle of answer.data) {
          const day = dayOf(new Date(candle.start));
          if (day >= from && day <= to && candle.start + DAY_MS <= now().getTime()) closes.set(day, Number(candle.close));
        }
      }
      return closes;
    },
    async tickers(symbols) {
      const answer = await http.json<{ data: { symbol: string; last_price: string }[] }>('https://revx.revolut.com/api/1.0/public/tickers');
      const wanted = new Set(symbols);
      const prices = new Map<string, number>();
      // One row per region; the first one is taken (they differ by fractions of a percent).
      for (const row of answer.data) {
        const symbol = row.symbol.replace('/', '-');
        if (wanted.has(symbol) && !prices.has(symbol)) prices.set(symbol, Number(row.last_price));
      }
      return prices;
    },
  };
}

/** Price of one unit of the quote asset in USD on a day (or now), null when unknown. */
function quoteInUsd(quote: string, btcInUsd: () => number | undefined): number | null {
  if (USD_QUOTES.has(quote)) return 1;
  if (quote === 'BTC') return btcInUsd() ?? null;
  return null;
}

/** Current USD price of every pair that has one, a BTC quote converted with the exchange's own BTCUSDT. */
export async function usdTickers(data: MarketData, markets: { symbol: string; quote: string }[]): Promise<Map<string, number>> {
  const needsBtc = markets.some((market) => market.quote === 'BTC');
  const prices = await data.tickers([...new Set([...markets.map((market) => market.symbol), ...(needsBtc ? [BTC_PAIR] : [])])]);
  const result = new Map<string, number>();
  for (const market of markets) {
    const price = prices.get(market.symbol);
    const factor = quoteInUsd(market.quote, () => prices.get(BTC_PAIR));
    if (price !== undefined && price > 0 && factor !== null) result.set(market.symbol, price * factor);
  }
  return result;
}

interface UsdRates {
  /** USD in CHF for every day of the range that has a rate (weekends carried forward). */
  usdRates: (from: string, to: string) => Map<string, number>;
  /** Current USD in CHF, or null if unknown. */
  usdRateNow: () => number | null;
}

/** A price provider on the market data of one exchange: close x quote in USD x USD in CHF, all of the same day. */
export function createMarketProvider(data: MarketData, deps: UsdRates): PriceProvider {
  const market = (asset: Asset) => marketOf(asset, data.venue);
  return {
    name: MARKET_PROVIDERS[data.venue],
    supports: (asset) => Boolean(market(asset)),
    async daily(asset, from, to) {
      const pair = market(asset);
      if (!pair) return [];
      const rates = deps.usdRates(from, to);
      const closes = await data.closes(pair.symbol, from, to);
      const btc = pair.quote === 'BTC' ? await data.closes(BTC_PAIR, from, to) : null;
      const result: { day: string; chf: number }[] = [];
      for (const [day, close] of closes) {
        const factor = quoteInUsd(pair.quote, () => btc?.get(day));
        const rate = rates.get(day);
        if (factor !== null && rate !== undefined) result.push({ day, chf: close * factor * rate });
      }
      return result.sort((a, b) => a.day.localeCompare(b.day));
    },
    async latest(assets) {
      const result = new Map<string, number>();
      const rate = deps.usdRateNow();
      const pairs = assets.flatMap((asset) => {
        const pair = market(asset);
        // The last trade of a delisted pair is no current price.
        return pair && !pair.delisted ? [{ asset, pair }] : [];
      });
      if (rate === null || pairs.length === 0) return result;
      const usd = await usdTickers(data, pairs.map(({ pair }) => pair));
      for (const { asset, pair } of pairs) {
        const price = usd.get(pair.symbol);
        if (price !== undefined) result.set(asset.id, price * rate);
      }
      return result;
    },
  };
}

export const USD_PEG_PROVIDER = 'usd-peg';

/** USD stablecoins: 1 USD, i.e. the USD rate in CHF of the day (DESIGN.md 2.4), where CoinGecko has no price. */
export function createUsdPegProvider(deps: UsdRates): PriceProvider {
  const pegged = (asset: Asset) => asset.kind === 'crypto' && Boolean(resolvePriceRef(asset)?.usdPeg);
  return {
    name: USD_PEG_PROVIDER,
    supports: pegged,
    async daily(_asset, from, to) {
      return [...deps.usdRates(from, to)].map(([day, chf]) => ({ day, chf }));
    },
    async latest(assets) {
      const rate = deps.usdRateNow();
      return new Map(rate === null ? [] : assets.filter(pegged).map((asset) => [asset.id, rate]));
    },
  };
}

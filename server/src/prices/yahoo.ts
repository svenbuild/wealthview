// Daily prices of funds and shares by ISIN from Yahoo Finance: no key. Other currencies are converted at the rate of the day.
import Big from 'big.js';
import { addDays, type Asset, type RateLimitedHttp } from '@wealthview/shared';
import type { Db } from '../db/db';
import { getSetting, setSetting } from '../db/repo/settings';
import { resolvePriceRef } from './assets';
import type { PriceProvider } from './index';
import { isUnknownAssetError } from './util';

const HOST = 'query1.finance.yahoo.com';
const OFF_SETTING = 'yahoo_off';
export const isYahooOff = (db: Db): boolean => getSetting(db, OFF_SETTING) === '1';
export const setYahooOff = (db: Db, off: boolean): void => setSetting(db, OFF_SETTING, off ? '1' : '0');
export const YAHOO_OFF = 'Prices from Yahoo Finance are off (Settings, Price sources)';
/** For createHttp: while it is off, no request to Yahoo leaves the server, whoever asks. */
export const yahooSwitch = (db: Db) => (host: string): string | null => (host === HOST && isYahooOff(db) ? YAHOO_OFF : null);
/** Without a browser's name every answer is a 429. */
const HEADERS = { 'User-Agent': 'Mozilla/5.0' };
/** The answer holds 32-bit numbers: digits after these are noise. */
const DECIMALS = 4;

/**
 * Listings whose older closes are in another currency than the answer names, up to a day (compared with another fund on the
 * same index). They count as such only while the closes still jump on that day: Yahoo may put it right.
 */
const MISNAMED: Record<string, { until: string; currency: string }> = { 'SP5C.PA': { until: '2026-06-29', currency: 'USD' } };
/** London quotes in pence, Johannesburg in cents, Tel Aviv in agorot. */
const SMALL_UNITS: Record<string, [currency: string, share: number]> = { GBp: ['GBP', 0.01], GBX: ['GBP', 0.01], ZAc: ['ZAR', 0.01], ILA: ['ILS', 0.01] };
/** No fund falls that much in a day; the two currencies are further apart. */
const JUMP = 1.08;

interface SearchAnswer {
  quotes?: { symbol?: string; longname?: string; shortname?: string }[];
}

interface ChartAnswer {
  chart: { result: { meta: { currency: string; exchangeTimezoneName: string }; timestamp?: number[]; events?: { splits?: Record<string, { date: number; numerator: number; denominator: number }> }; indicators: { quote: { close?: (number | null)[] }[] } }[] | null };
}

export interface DayPrice {
  day: string;
  price: number;
}

/** One share became `ratio` of them at the start of the day. */
export interface Split {
  day: string;
  ratio: number;
}
/** How many of today's shares one of a day is. */
export const sharesSince = (splits: Split[], day: string): Big => splits.filter((split) => split.day > day).reduce((product, split) => product.times(split.ratio), new Big(1));

/** The splits after a range are needed too: the closes before one are in shares of today. */
const UNTIL_NOW = 9_999_999_999;
const seconds = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;
/** A rate of the days before counts on a weekend or holiday. */
const RATE_LOOKBACK_DAYS = 7;

export interface Yahoo {
  /** The listing behind an ISIN; null when there is none. */
  find(isin: string): Promise<{ symbol: string; name: string } | null>;
  /** Closes of the days that have one, oldest first, in `currency` at the rate of the day, for one share of today (see splits). */
  prices(isin: string, currency: string, from: string, to: string): Promise<DayPrice[]>;
  /** The splits known since the first day prices() was asked for. */
  splits(isin: string): Split[];
  /** What one unit of a currency was worth in another. */
  rates(of: string, currency: string, from: string, to: string): Promise<DayPrice[]>;
}

export function createYahoo(http: RateLimitedHttp): Yahoo {
  http.configure(HOST, { capacity: 1, refillPerSec: 1 });
  const get = <T>(path: string) => http.json<T>(`https://${HOST}${path}`, { headers: HEADERS });
  const listings = new Map<string, { symbol: string; name: string }>();
  const splits = new Map<string, Split[]>();

  async function closes(symbol: string, from: string, to: string): Promise<{ currency: string; days: DayPrice[] }> {
    try {
      const { chart } = await get<ChartAnswer>(`/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${seconds(addDays(from, -1))}&period2=${UNTIL_NOW}&interval=1d&events=split`);
      const found = chart.result?.[0];
      if (!found) return { currency: '', days: [] };
      const values = found.indicators.quote[0]?.close ?? [];
      // Its offset today is not the one of every day (summer time).
      const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: found.meta.exchangeTimezoneName, dateStyle: 'short' });
      const news = Object.values(found.events?.splits ?? {}).map(({ date, numerator, denominator }) => ({ day: localDay.format(new Date(date * 1000)), ratio: numerator / denominator }));
      // A shorter range asked for later knows no more.
      const known = splits.get(symbol) ?? [];
      splits.set(symbol, [...known, ...news.filter((split) => split.ratio > 0 && split.ratio !== 1 && !known.some((item) => item.day === split.day))].sort((a, b) => a.day.localeCompare(b.day)));
      const days = (found.timestamp ?? []).flatMap((time, index) => {
        const day = localDay.format(new Date(time * 1000));
        const price = values[index];
        return price && day >= from && day <= to ? [{ day, price }] : [];
      });
      return { currency: found.meta.currency, days };
    } catch (error) {
      if (isUnknownAssetError(error, [404])) return { currency: '', days: [] };
      throw error;
    }
  }

  /** Until when the closes of a listing are in which other currency; null: they are what they say. */
  const misnamed = new Map<string, Promise<{ until: string; currency: string } | null>>();
  const misnamedOf = (symbol: string) => {
    const rule = MISNAMED[symbol];
    if (!rule) return null;
    const known = misnamed.get(symbol) ?? closes(symbol, addDays(rule.until, -RATE_LOOKBACK_DAYS), addDays(rule.until, RATE_LOOKBACK_DAYS)).then(({ days }) => {
      const [before, after] = [priceOn(days, rule.until), days.find((item) => item.day > rule.until)?.price];
      return before !== null && after !== undefined && before / after > JUMP ? rule : null;
    });
    misnamed.set(symbol, known);
    return known;
  };

  const yahoo: Yahoo = {
    async find(isin) {
      const known = listings.get(isin);
      if (known) return known;
      const quote = (await get<SearchAnswer>(`/v1/finance/search?q=${isin}&newsCount=0`)).quotes?.[0];
      if (!quote?.symbol) return null;
      const listing = { symbol: quote.symbol, name: quote.longname ?? quote.shortname ?? isin };
      listings.set(isin, listing);
      return listing;
    },
    splits: (isin) => splits.get(listings.get(isin)?.symbol ?? '') ?? [],
    async rates(of, currency, from, to) {
      if (of === currency) return [{ day: addDays(from, -RATE_LOOKBACK_DAYS), price: 1 }];
      return (await closes(`${of}${currency}=X`, addDays(from, -RATE_LOOKBACK_DAYS), to)).days;
    },
    async prices(isin, currency, from, to) {
      const listing = await yahoo.find(isin);
      if (!listing) return [];
      const { currency: quoted, days } = await closes(listing.symbol, from, to);
      if (days.length === 0) return [];
      const other = await misnamedOf(listing.symbol);
      const older = other ? days.filter((item) => item.day <= other.until) : [];
      const toQuoted = older.length > 0 ? await yahoo.rates(other!.currency, quoted, from, to) : [];
      const [unit, share] = SMALL_UNITS[quoted] ?? [quoted, 1];
      const rates = await yahoo.rates(unit, currency, from, to);
      return days.flatMap(({ day, price }) => {
        const rate = priceOn(rates, day);
        const right = other && day <= other.until ? priceOn(toQuoted, day) : 1;
        return rate === null || right === null ? [] : [{ day, price: Number((price * share * rate * right).toFixed(DECIMALS)) }];
      });
    },
  };
  return yahoo;
}

/** The last price on or before a day. */
export const priceOn = (prices: DayPrice[], day: string): number | null => prices.findLast((item) => item.day <= day)?.price ?? null;

export function createYahooProvider(http: RateLimitedHttp): PriceProvider {
  const yahoo = createYahoo(http);
  const isinOf = (asset: Asset) => resolvePriceRef(asset)?.isin;
  return {
    name: 'yahoo',
    supports: (asset) => isinOf(asset) !== undefined,
    /** Weekends and holidays have no price; the readers carry the last one forward. A holding has the shares of its day, so its price is the one of that day. */
    async daily(asset, from, to) {
      const isin = isinOf(asset)!;
      const days = await yahoo.prices(isin, 'CHF', from, to);
      const splits = yahoo.splits(isin);
      return days.map(({ day, price }) => ({ day, chf: splits.length === 0 ? price : sharesSince(splits, day).times(price).round(DECIMALS).toNumber() }));
    },
  };
}

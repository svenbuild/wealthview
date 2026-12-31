// The providers against recorded (Frankfurter, Binance, Kraken, Revolut X) and doc-shaped (CoinGecko) HTTP fixtures.
import { describe, expect, it } from 'vitest';
import { DAY_MS, dayRange, type RateLimitedHttp } from '@wealthview/shared';
import { COINGECKO_MONTHLY_CREDITS, createCoinGeckoProvider, estimateMonthlyCredits } from './coingecko';
import { createFrankfurterProvider } from './frankfurter';
import { priceSourceKey, priceSourceLabels, resolvePriceRef } from './assets';
import { binanceData, createMarketProvider, createUsdPegProvider, krakenData, revolutxData, type MarketData } from './markets';
import { binanceCoin, coin, fakeHttp, fiat, fixture, jsonResponse } from './testSupport';
import { ProviderUnavailableError } from './util';

const midnight = (day: string, plusDays = 0) => Date.parse(`${day}T00:00:00Z`) + plusDays * DAY_MS;

describe('Frankfurter', () => {
  const usd = fixture<unknown[]>('frankfurter-usd-chf.json');

  it('asks the ECB for the whole range in one call and keeps weekends empty', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse(usd));
    const provider = createFrankfurterProvider(http);
    const rows = await provider.daily(fiat('USD'), '2026-11-10', '2026-11-20');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get('providers')).toBe('ecb');
    expect(calls[0]!.url.searchParams.get('base')).toBe('USD');
    expect(calls[0]!.url.searchParams.get('quotes')).toBe('CHF');
    expect(rows).toHaveLength(9);
    expect(rows.find((row) => row.day === '2026-11-13')?.chf).toBe(0.8384);
    // Saturday 14th and Sunday 15th have no rate; the readers carry Friday forward.
    expect(rows.some((row) => row.day === '2026-11-14' || row.day === '2026-11-15')).toBe(false);
  });

  const now = () => new Date('2026-11-21T06:00:00Z');

  it('asks other central banks for a currency the ECB does not have', async () => {
    const { http, calls } = fakeHttp((url) => jsonResponse(url.pathname.includes('/rate/') ? { date: '2026-11-20', rate: 0.22 } : [{ date: '2026-11-20', rate: 0.22 }]));
    const provider = createFrankfurterProvider(http, now);
    expect(await provider.daily(fiat('AED'), '2026-11-20', '2026-11-20')).toEqual([{ day: '2026-11-20', chf: 0.22 }]);
    await provider.daily(fiat('THB'), '2026-11-20', '2026-11-20');
    expect((await provider.latest!([fiat('AED')])).get('AED')).toBe(0.22);
    expect(calls.map((call) => call.url.searchParams.get('providers'))).toEqual([null, 'ecb', null]);
  });

  it('supports fiat except CHF, answers unknown currencies with no data and quotes the latest rate', async () => {
    const { http, calls } = fakeHttp((url) =>
      url.pathname.endsWith('/XYZ/CHF') || url.searchParams.get('base') === 'XYZ' ? jsonResponse({ status: 422, message: 'invalid currency: XYZ' }, 422) : jsonResponse(fixture('frankfurter-rate-usd-chf.json')),
    );
    const provider = createFrankfurterProvider(http, now);
    expect(provider.supports(fiat('EUR'))).toBe(true);
    expect(provider.supports(fiat('CHF'))).toBe(false);
    expect(provider.supports(coin('BTC'))).toBe(false);
    const latest = await provider.latest!([fiat('USD'), fiat('XYZ')]);
    expect(latest.get('USD')).toBe(0.83922);
    expect(latest.has('XYZ')).toBe(false);
    expect(calls[0]!.url.pathname).toBe('/v2/rate/USD/CHF');
    expect(calls[0]!.url.searchParams.get('providers')).toBe('ecb');
    await expect(provider.daily(fiat('XYZ'), '2026-11-10', '2026-11-20')).resolves.toEqual([]);
  });

  it('quotes the currencies that work when another one fails, and fails only if none works', async () => {
    const { http } = fakeHttp((url) => (url.pathname.endsWith('/EUR/CHF') ? jsonResponse({}, 500) : jsonResponse(fixture('frankfurter-rate-usd-chf.json'))));
    const provider = createFrankfurterProvider(http, now);
    expect([...(await provider.latest!([fiat('EUR'), fiat('USD')]))]).toEqual([['USD', 0.83922]]);
    await expect(provider.latest!([fiat('EUR')])).rejects.toThrow('HTTP 500');
  });

  it('ignores a latest rate that is more than 4 days old', async () => {
    const { http } = fakeHttp(() => jsonResponse(fixture('frankfurter-rate-usd-chf.json'))); // dated 2026-11-20
    expect((await createFrankfurterProvider(http, () => new Date('2026-11-24T06:00:00Z')).latest!([fiat('USD')])).size).toBe(1);
    expect((await createFrankfurterProvider(http, () => new Date('2026-11-25T06:00:00Z')).latest!([fiat('USD')])).size).toBe(0);
  });

  it('fails on other errors', async () => {
    const { http } = fakeHttp(() => jsonResponse({}, 400));
    await expect(createFrankfurterProvider(http).daily(fiat('USD'), '2026-11-10', '2026-11-20')).rejects.toThrow('HTTP 400');
  });
});

describe('CoinGecko', () => {
  const now = () => new Date('2026-11-21T06:00:00Z');
  const bitcoin = coin('BTC');

  it('maps the point at 00:00 UTC of D+1 to day D and sends the key as header', async () => {
    // The fixture has points shortly after 00:00 UTC of the 11th to the 17th (the end of the 10th to the 16th) and a
    // live point at 13:42 on the 17th, which is not a day end.
    const { http, calls } = fakeHttp(() => jsonResponse(fixture('coingecko-bitcoin-range-daily.json')));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'secret-key', now });
    const rows = await provider.daily(bitcoin, '2026-11-10', '2026-11-17');
    expect(rows).toEqual([
      { day: '2026-11-10', chf: 61234.5 },
      { day: '2026-11-11', chf: 62011.25 },
      { day: '2026-11-12', chf: 60870.1 },
      { day: '2026-11-13', chf: 61500 },
      { day: '2026-11-14', chf: 61955.75 },
      { day: '2026-11-15', chf: 62500.3 },
      { day: '2026-11-16', chf: 62210.8 },
    ]);
    expect(calls[0]!.headers['x-cg-demo-api-key']).toBe('secret-key');
    expect(calls[0]!.url.pathname).toBe('/api/v3/coins/bitcoin/market_chart/range');
    expect(calls[0]!.url.searchParams.get('vs_currency')).toBe('chf');
    // No interval parameter: granularity is automatic.
    expect(calls[0]!.url.searchParams.has('interval')).toBe(false);
  });

  it('uses the hourly point closest to 00:00 in a short range and ignores a live point', async () => {
    const hour = 3_600_000;
    const chart = {
      prices: [
        [midnight('2026-11-20') + 22 * hour, 1],
        [midnight('2026-11-21') - hour, 2], // 23:00, an hour from the end of the 20th
        [midnight('2026-11-21') + 100_000, 3], // 00:01:40, the closest
        [midnight('2026-11-21') + hour, 4],
        [midnight('2026-11-21') + 5.2 * hour, 5], // live point of "now", not a day end
      ],
    };
    const { http } = fakeHttp(() => jsonResponse(chart));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    expect(await provider.daily(bitcoin, '2026-11-20', '2026-11-20')).toEqual([{ day: '2026-11-20', chf: 3 }]);
  });

  it('does not take a point that is far from midnight when the exact one is missing', async () => {
    const { http } = fakeHttp(() => jsonResponse({ prices: [[midnight('2026-11-21') - 3_600_000, 2]] }));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    expect(await provider.daily(bitcoin, '2026-11-20', '2026-11-20')).toEqual([]);
  });

  it('only asks for the last 365 days', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse({ prices: [] }));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    await provider.daily(bitcoin, '2020-01-01', '2026-11-20');
    // 365 days before 2026-11-21 06:00 is 2025-11-21 06:00. The end of 2025-11-21 (00:00 on the 22nd) is inside, so
    // that is the first day; the request starts an hour before it.
    expect(Number(calls[0]!.url.searchParams.get('from'))).toBe((midnight('2025-11-22') - 3_600_000) / 1000);
    expect(await provider.daily(bitcoin, '2020-01-01', '2025-11-20')).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('is unavailable without a key and does not call out', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse({}));
    const provider = createCoinGeckoProvider({ http, apiKey: () => null, now });
    await expect(provider.daily(bitcoin, '2026-11-10', '2026-11-12')).rejects.toBeInstanceOf(ProviderUnavailableError);
    await expect(provider.latest!([bitcoin])).rejects.toBeInstanceOf(ProviderUnavailableError);
    expect(calls).toHaveLength(0);
  });

  it('quotes the latest prices of all assets in one call', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse({ bitcoin: { chf: 70_000 }, ethereum: { chf: 2000 } }));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    const latest = await provider.latest!([bitcoin, coin('ETH'), coin('SOL'), fiat('EUR')]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get('ids')).toBe('bitcoin,ethereum,solana');
    expect(calls[0]!.url.searchParams.get('vs_currencies')).toBe('chf');
    expect([...latest]).toEqual([
      ['BTC', 70_000],
      ['ETH', 2000],
    ]);
  });

  it('quotes every asset that shares a CoinGecko id', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse({ bitcoin: { chf: 70_000 } }));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    const latest = await provider.latest!([bitcoin, coin('WBTC', { coingeckoId: 'bitcoin' })]);
    expect(calls[0]!.url.searchParams.get('ids')).toBe('bitcoin');
    expect([...latest]).toEqual([
      ['BTC', 70_000],
      ['WBTC', 70_000],
    ]);
  });

  it('encodes the ids of the latest call', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse({}));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    await provider.latest!([bitcoin, coin('ODD', { coingeckoId: 'a&b' })]);
    expect(calls[0]!.url.search).toContain('ids=bitcoin,a%26b&');
    expect(calls[0]!.url.searchParams.get('vs_currencies')).toBe('chf');
  });

  it('asks for the update time of latest quotes and drops a coin that stopped updating', async () => {
    const fresh = Date.parse('2026-11-21T05:50:00Z') / 1000;
    const old = Date.parse('2026-11-19T05:50:00Z') / 1000;
    const hoursAgo = Date.parse('2026-11-21T03:50:00Z') / 1000;
    const { http, calls } = fakeHttp(() =>
      jsonResponse({
        bitcoin: { chf: 70_000, last_updated_at: fresh },
        ethereum: { chf: 2000, last_updated_at: old },
        solana: { chf: 150, last_updated_at: hoursAgo },
      }),
    );
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    const latest = await provider.latest!([bitcoin, coin('ETH'), coin('SOL')]);
    expect(calls[0]!.url.searchParams.get('include_last_updated_at')).toBe('true');
    expect([...latest]).toEqual([['BTC', 70_000]]);
  });

  it('takes the close of a day only after CoinGecko publishes it (00:35 UTC), never the live price', async () => {
    const chart = { prices: [[midnight('2026-11-21'), 4], [midnight('2026-11-21') + 12 * 60_000, 5]] }; // close and a live point
    const at = (time: string) => createCoinGeckoProvider({ http: fakeHttp(() => jsonResponse(chart)).http, apiKey: () => 'k', now: () => new Date(time) });
    expect(await at('2026-11-21T00:15:00Z').daily(bitcoin, '2026-11-20', '2026-11-20')).toEqual([]);
    expect(await at('2026-11-21T00:34:00Z').daily(bitcoin, '2026-11-20', '2026-11-20')).toEqual([]);
    expect(await at('2026-11-21T00:40:00Z').daily(bitcoin, '2026-11-20', '2026-11-20')).toEqual([{ day: '2026-11-20', chf: 4 }]);
  });

  it('does not take a 5-minute point of the last hour as the close of yesterday', async () => {
    // 00:15 UTC: the data of the last day from now is 5-minutely; the points of 23:35 and 23:40 are not the close.
    const chart = { prices: [[midnight('2026-11-21') - 25 * 60_000, 1], [midnight('2026-11-21') - 20 * 60_000, 2], [midnight('2026-11-20') + 60_000, 3]] };
    const { http, calls } = fakeHttp(() => jsonResponse(chart));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now: () => new Date('2026-11-21T00:15:00Z') });
    expect(await provider.daily(bitcoin, '2026-11-20', '2026-11-20')).toEqual([]);
    expect(calls).toHaveLength(0); // yesterday is not published yet: not even asked
    // The day before is published: its close is asked for and taken.
    expect(await provider.daily(bitcoin, '2026-11-19', '2026-11-20')).toEqual([{ day: '2026-11-19', chf: 3 }]);
    expect(Number(calls[0]!.url.searchParams.get('to'))).toBe((midnight('2026-11-20') + 3_600_000 + 0) / 1000);
  });

  it('keeps the oldest close inside the 365 days also late in the day', async () => {
    // 23:30 UTC: 365 days back is 2025-11-21 23:30, so the close at 00:00 on the 22nd (day 2025-11-21) is still inside.
    const { http, calls } = fakeHttp(() => jsonResponse({ prices: [] }));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now: () => new Date('2026-11-21T23:30:00Z') });
    await provider.daily(bitcoin, '2020-01-01', '2026-11-20');
    expect(Number(calls[0]!.url.searchParams.get('from'))).toBe(Date.parse('2025-11-21T23:32:00Z') / 1000);
    expect(await provider.daily(bitcoin, '2020-01-01', '2025-11-20')).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it('knows nothing about assets without a CoinGecko id or fiat', () => {
    const { http } = fakeHttp(() => jsonResponse({}));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    expect(provider.supports(coin('MOON'))).toBe(false);
    expect(provider.supports(coin('MOON', { coingeckoId: 'moon-token' }))).toBe(true);
    expect(provider.supports(fiat('EUR'))).toBe(false);
  });

  it('paces a long load at 1 call a second, at most 65 in any 60 seconds', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse({ prices: [] }));
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    for (let i = 0; i < 150; i++) await provider.daily(bitcoin, '2026-11-20', '2026-11-20');
    const times = calls.map((call) => call.time);
    // The first load of many coins: a burst of 5, then 13 more a second apart (26 s at 30 calls a minute).
    expect(times[17]).toBe(13_000);
    expect(Math.max(...times.map((start) => times.filter((time) => time >= start && time < start + 60_000).length))).toBeLessThanOrEqual(65);
  });

  it('waits out a 429 and then delivers the same prices', async () => {
    let count = 0;
    const { http, calls } = fakeHttp(() =>
      ++count === 1
        ? new Response('', { status: 429, headers: { 'retry-after': '60' } })
        : jsonResponse({ prices: [[midnight('2026-11-21'), 3]] }),
    );
    const provider = createCoinGeckoProvider({ http, apiKey: () => 'k', now });
    expect(await provider.daily(bitcoin, '2026-11-20', '2026-11-20')).toEqual([{ day: '2026-11-20', chf: 3 }]);
    expect(calls.map((call) => call.time)).toEqual([0, 60_000]);
  });

  it('keeps the monthly credits of the Demo plan (budget calculator)', () => {
    // For a 31-day month: 2,976 latest calls (every 15 minutes) + one top-up per asset and day + one backfill per asset.
    expect(estimateMonthlyCredits(0)).toBe(2976);
    expect(estimateMonthlyCredits(100)).toBe(2976 + 3100 + 100);
    expect(estimateMonthlyCredits(220)).toBeGreaterThan(COINGECKO_MONTHLY_CREDITS); // 2,976 + 6,820 + 220
    expect(estimateMonthlyCredits(200)).toBeLessThan(COINGECKO_MONTHLY_CREDITS);
    expect(estimateMonthlyCredits(100, 60)).toBe(744 + 3100 + 100);
  });
});

const ratesOf = (from: string, to: string, rate = 0.8) => new Map(dayRange(from, to).map((day) => [day, rate]));
const farFuture = () => new Date('2027-01-01T00:00:00Z');

/** A market provider of one exchange with a fixed USD rate. */
function marketProvider(
  data: (http: RateLimitedHttp, now: () => Date) => MarketData,
  http: RateLimitedHttp,
  options: { rates?: (from: string, to: string) => Map<string, number>; rateNow?: number | null; now?: () => Date } = {},
) {
  return createMarketProvider(data(http, options.now ?? farFuture), {
    usdRates: options.rates ?? ((from, to) => ratesOf(from, to)),
    usdRateNow: () => (options.rateNow === undefined ? 0.8 : options.rateNow),
  });
}

describe('Binance', () => {
  const klines = fixture<[number, string, string, string, string, string, number][]>('binance-btcusdt-1d.json');
  const bitcoin = binanceCoin('BTC');

  it('takes the close of day D times the USD rate of D as the price of D', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse(klines));
    const provider = marketProvider(binanceData, http);
    expect(provider.name).toBe('binance-usd');
    const rows = await provider.daily(bitcoin, '2025-11-10', '2025-11-24');
    expect(rows).toHaveLength(15);
    expect(rows[0]).toEqual({ day: '2025-11-10', chf: 106011.13 * 0.8 });
    expect(rows[14]).toEqual({ day: '2025-11-24', chf: 88300.01 * 0.8 });
    const url = calls[0]!.url;
    expect(url.pathname).toBe('/api/v3/klines');
    expect(url.searchParams.get('symbol')).toBe('BTCUSDT');
    expect(url.searchParams.get('interval')).toBe('1d');
    expect(url.searchParams.get('startTime')).toBe(String(midnight('2025-11-10')));
    expect(url.searchParams.get('limit')).toBe('1000');
  });

  it('skips a candle that is not complete yet', async () => {
    const { http } = fakeHttp(() => jsonResponse(klines));
    // The candle of 2025-11-24 closes at 23:59:59.999; at 12:00 that day it is still running.
    const provider = marketProvider(binanceData, http, { now: () => new Date('2025-11-24T12:00:00Z') });
    const rows = await provider.daily(bitcoin, '2025-11-10', '2025-11-24');
    expect(rows.at(-1)?.day).toBe('2025-11-23');
    expect(rows).toHaveLength(14);
  });

  it('skips days without a USD rate', async () => {
    const { http } = fakeHttp(() => jsonResponse(klines));
    const provider = marketProvider(binanceData, http, { rates: () => ratesOf('2025-11-12', '2025-11-13'), rateNow: null });
    expect((await provider.daily(bitcoin, '2025-11-10', '2025-11-24')).map((row) => row.day)).toEqual(['2025-11-12', '2025-11-13']);
  });

  it('pages in ranges of 1000 days', async () => {
    const candle = (openTime: number): unknown[] => [openTime, '1', '1', '1', '2', '1', openTime + DAY_MS - 1];
    const { http, calls } = fakeHttp((url) => {
      const start = Number(url.searchParams.get('startTime'));
      const length = Math.min(1000, Math.round((Number(url.searchParams.get('endTime')) - start) / DAY_MS) + 1);
      return jsonResponse(Array.from({ length }, (_, index) => candle(start + index * DAY_MS)));
    });
    const provider = marketProvider(binanceData, http, { rates: (from, to) => ratesOf(from, to, 1), rateNow: 1 });
    const rows = await provider.daily(bitcoin, '2021-01-01', '2024-01-02');
    const days = new Set(rows.map((row) => row.day));
    expect(rows).toHaveLength(1097);
    expect(days.size).toBe(1097); // no duplicate day at the page boundary
    expect(calls).toHaveLength(2);
    expect(Number(calls[1]!.url.searchParams.get('startTime'))).toBe(midnight('2021-01-01', 1000));
  });

  it('ends when the exchange sends the same days again and again', async () => {
    const day = midnight('2021-01-01');
    let asked = 0;
    const { http } = fakeHttp(() => (++asked > 20 ? jsonResponse({}, 400) : jsonResponse(Array.from({ length: 1000 }, () => [day, '1', '1', '1', '2', '1', day + DAY_MS - 1]))));
    await expect(marketProvider(binanceData, http, { rates: (from, to) => ratesOf(from, to, 1), rateNow: 1 }).daily(bitcoin, '2021-01-01', '2024-01-02')).rejects.toThrow('same days');
    expect(asked).toBe(1);
  });

  it('answers an unknown symbol with no data, and supports only assets with a Binance pair', async () => {
    const { http } = fakeHttp(() => jsonResponse({ code: -1121, msg: 'Invalid symbol.' }, 400));
    const provider = marketProvider(binanceData, http);
    expect(await provider.daily(binanceCoin('MOON'), '2025-11-10', '2025-11-12')).toEqual([]);
    expect(provider.supports(coin('MOON'))).toBe(false);
    expect(provider.supports(coin('SUI', null, [{ venue: 'kraken', symbol: 'SUIUSD', quote: 'USD' }]))).toBe(false);
  });

  it('converts a BTC quote with BTCUSDT of the same day', async () => {
    const day = (date: string, close: string) => [midnight(date), '1', '1', '1', close, '1', midnight(date, 1) - 1];
    const { http, calls } = fakeHttp((url) =>
      jsonResponse(
        url.searchParams.get('symbol') === 'BTCUSDT'
          ? [day('2025-11-10', '100000'), day('2025-11-11', '90000')]
          : [day('2025-11-10', '0.001'), day('2025-11-11', '0.002')],
      ),
    );
    const provider = marketProvider(binanceData, http);
    const rows = await provider.daily(coin('ABC', null, [{ venue: 'binance', symbol: 'ABCBTC', quote: 'BTC' }]), '2025-11-10', '2025-11-11');
    expect(rows).toEqual([
      { day: '2025-11-10', chf: 0.001 * 100_000 * 0.8 },
      { day: '2025-11-11', chf: 0.002 * 90_000 * 0.8 },
    ]);
    expect(calls.map((call) => call.url.searchParams.get('symbol'))).toEqual(['ABCBTC', 'BTCUSDT']);
  });

  it('gives no latest price from a delisted pair (its last trade is old)', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse(fixture('binance-ticker.json')));
    const delisted = coin('BTC', null, [{ venue: 'binance', symbol: 'BTCUSDT', quote: 'USDT', delisted: true }]);
    expect((await marketProvider(binanceData, http).latest!([delisted])).size).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it('quotes the latest price from all tickers times the current USD rate', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse(fixture('binance-ticker.json')));
    const provider = marketProvider(binanceData, http, { rateNow: 0.5 });
    const latest = await provider.latest!([bitcoin, binanceCoin('SOL')]);
    expect(calls).toHaveLength(1);
    expect(latest.get('BTC')).toBeCloseTo(60178.2 * 0.5, 6);
    expect(latest.has('SOL')).toBe(false); // not in the recorded ticker list
    const noRate = marketProvider(binanceData, http, { rateNow: null });
    expect((await noRate.latest!([bitcoin])).size).toBe(0);
    expect(calls).toHaveLength(1);
  });
});

describe('Kraken public market data', () => {
  const tao = coin('TAO', null, [{ venue: 'kraken', symbol: 'TAOUSD', quote: 'USD' }]);

  it('takes the daily candles (only the 720 newest exist), skipping the running one (recorded OHLC)', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse(fixture('kraken-ohlc-taousd.json')));
    const provider = marketProvider(krakenData, http, { now: () => new Date('2026-11-22T09:00:00Z') });
    expect(provider.name).toBe('kraken-usd');
    const rows = await provider.daily(tao, '2026-11-19', '2026-11-22');
    // The candle of 2026-11-22 started today and is still running.
    expect(rows).toEqual([
      { day: '2026-11-19', chf: 192.128 * 0.8 },
      { day: '2026-11-20', chf: 180.4699 * 0.8 },
      { day: '2026-11-21', chf: 185.9551 * 0.8 },
    ]);
    expect(calls[0]!.url.pathname).toBe('/0/public/OHLC');
    expect(calls[0]!.url.searchParams.get('pair')).toBe('TAOUSD');
    expect(calls[0]!.url.searchParams.get('interval')).toBe('1440');
  });

  it('quotes the last trade of the asked pairs in one call (recorded Ticker)', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse(fixture('kraken-ticker.json')));
    const provider = marketProvider(krakenData, http, { rateNow: 0.8 });
    const sui = coin('SUI', null, [{ venue: 'kraken', symbol: 'SUIUSD', quote: 'USD' }]);
    const btc = coin('BTC', null, [{ venue: 'kraken', symbol: 'XXBTZUSD', quote: 'USD' }]);
    const latest = await provider.latest!([sui, btc]);
    expect(latest.get('SUI')).toBeCloseTo(0.6483 * 0.8, 6);
    expect(latest.get('BTC')).toBeCloseTo(59934.6 * 0.8, 6);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url.searchParams.get('pair')).toBe('SUIUSD,XXBTZUSD');
  });

  it('names the class of a share as a token, which Kraken does not know otherwise', async () => {
    const isShare = (url: URL) => url.searchParams.get('asset_class') === 'tokenized_asset';
    const { http, calls } = fakeHttp((url) => {
      const pair = url.searchParams.get('pair')!;
      if (isShare(url) !== pair.includes('x')) return jsonResponse({ error: ['EQuery:Unknown asset pair'], result: {} });
      if (url.pathname.endsWith('OHLC')) return jsonResponse({ error: [], result: { [pair]: [[Date.parse('2026-11-20') / 1000, '1', '1', '1', '340', '1', '1', 1]] } });
      return jsonResponse({ error: [], result: { [pair]: { c: [pair === 'AAPLxUSD' ? '335.05' : '60000', '1'] } } });
    });
    const share = coin('AAPLx', null, [{ venue: 'kraken', symbol: 'AAPLxUSD', quote: 'USD' }]);
    const btc = coin('BTC', null, [{ venue: 'kraken', symbol: 'XXBTZUSD', quote: 'USD' }]);
    const provider = marketProvider(krakenData, http, { rateNow: 0.5, now: () => new Date('2026-11-22T09:00:00Z') });
    expect(Object.fromEntries(await provider.latest!([share, btc]))).toEqual({ AAPLx: 335.05 * 0.5, BTC: 30_000 });
    expect((await provider.daily(share, '2026-11-20', '2026-11-20'))[0]!.chf).toBeCloseTo(340 * 0.8, 9);
    expect(calls.map((call) => isShare(call.url))).toEqual([false, true, true]);
  });

  it('answers an unknown pair (an error inside HTTP 200) with no data, and fails on other errors', async () => {
    const unknown = fakeHttp(() => jsonResponse({ error: ['EQuery:Unknown asset pair'] }));
    expect(await marketProvider(krakenData, unknown.http).daily(tao, '2026-11-19', '2026-11-21')).toEqual([]);
    const busy = fakeHttp(() => jsonResponse({ error: ['EService:Unavailable'] }));
    await expect(marketProvider(krakenData, busy.http).daily(tao, '2026-11-19', '2026-11-21')).rejects.toThrow('EService:Unavailable');
  });
});

describe('Revolut X public market data', () => {
  const sui = coin('SUI', null, [{ venue: 'revolutx', symbol: 'SUI-USD', quote: 'USD' }]);

  it('takes the daily candles in calls of at most 1000 days (recorded candles)', async () => {
    const { http, calls } = fakeHttp(() => jsonResponse(fixture('revolutx-candles-sui-usd.json')));
    const provider = marketProvider(revolutxData, http);
    expect(provider.name).toBe('revolutx-usd');
    const rows = await provider.daily(sui, '2025-11-17', '2025-11-21');
    expect(rows.map((row) => row.day)).toEqual(['2025-11-17', '2025-11-18', '2025-11-19', '2025-11-20', '2025-11-21']);
    expect(rows[0]!.chf).toBeCloseTo(1.6175 * 0.8, 9);
    expect(calls[0]!.url.pathname).toBe('/api/1.0/public/candles/SUI-USD');
    expect(calls[0]!.url.searchParams.get('interval')).toBe('1440');

    const long = fakeHttp(() => jsonResponse({ data: [] }));
    await marketProvider(revolutxData, long.http).daily(sui, '2023-01-01', '2026-11-20');
    const spans = long.calls.map((call) => Number(call.url.searchParams.get('until')) - Number(call.url.searchParams.get('since')));
    expect(spans).toHaveLength(2);
    expect(Math.max(...spans)).toBeLessThan(1000 * DAY_MS);
  });

  it('quotes the last price, the first row per pair when several regions answer (recorded tickers)', async () => {
    const { http } = fakeHttp(() => jsonResponse(fixture('revolutx-tickers.json')));
    const latest = await marketProvider(revolutxData, http, { rateNow: 1 }).latest!([sui]);
    const rows = fixture<{ data: { symbol: string; last_price: string }[] }>('revolutx-tickers.json').data.filter((row) => row.symbol === 'SUI/USD');
    expect(rows.length).toBeGreaterThan(1);
    expect(latest.get('SUI')).toBe(Number(rows[0]!.last_price));
  });
});

describe('USD stablecoins', () => {
  it('are worth 1 USD: the USD rate of each day and the current one', async () => {
    const provider = createUsdPegProvider({ usdRates: (from, to) => ratesOf(from, to, 0.85), usdRateNow: () => 0.84 });
    expect(provider.supports(coin('USDT'))).toBe(true);
    expect(provider.supports(coin('BTC'))).toBe(false);
    expect(await provider.daily(coin('USDT'), '2019-03-01', '2019-03-02')).toEqual([
      { day: '2019-03-01', chf: 0.85 },
      { day: '2019-03-02', chf: 0.85 },
    ]);
    expect((await provider.latest!([coin('USDT'), coin('BTC')])).get('USDT')).toBe(0.84);
  });
});

describe('asset registry', () => {
  it('resolves user mappings first, then found sources with the registry on top, fiat and unknown tokens', () => {
    const found = [{ venue: 'binance' as const, symbol: 'BTCUSDT', quote: 'USDT' }];
    expect(resolvePriceRef(coin('BTC'))).toEqual({ coingeckoId: 'bitcoin' });
    // A found source is used as found (the resolver adds the registry id itself); before the search the registry decides.
    expect(resolvePriceRef(coin('BTC', null, found))).toEqual({ markets: found });
    expect(resolvePriceRef(coin('MOON'))).toBeNull();
    expect(resolvePriceRef(coin('MOON', { coingeckoId: 'moon' }))).toEqual({ coingeckoId: 'moon' });
    // The user's mapping always wins, also over found pairs.
    expect(resolvePriceRef(coin('BTC', { coingeckoId: 'wrapped-bitcoin' }, found))).toEqual({ coingeckoId: 'wrapped-bitcoin' });
    expect(resolvePriceRef(fiat('EUR'))).toEqual({ fiat: 'EUR' });
    expect(resolvePriceRef(coin('USDT'))).toEqual({ coingeckoId: 'tether', usdPeg: true });
  });

  it('counts a CoinGecko id next to exchange pairs as the same source, but not a mapping', () => {
    const pairs = [{ venue: 'kraken' as const, symbol: 'SUIUSD', quote: 'USD' }];
    const found = coin('SUI', null, pairs);
    const withId = coin('SUI', null, pairs);
    withId.autoPrice!.ref!.coingeckoId = 'sui';
    expect(priceSourceKey(withId)).toBe(priceSourceKey(found));
    expect(priceSourceKey(coin('SUI', { coingeckoId: 'sui' }))).not.toBe(priceSourceKey(coin('SUI', { coingeckoId: 'sui-2' })));
  });

  it('counts a registry coin as its fixed CoinGecko id, whatever pairs were found', () => {
    const kraken = coin('MATIC', null, [{ venue: 'kraken', symbol: 'MATICUSD', quote: 'USD' }]);
    kraken.autoPrice!.ref!.coingeckoId = 'matic-network';
    const delisted = coin('MATIC', null, []);
    delisted.autoPrice!.ref = { coingeckoId: 'matic-network' };
    expect(priceSourceKey(kraken)).toBe(priceSourceKey(delisted));
    expect(priceSourceKey(kraken)).toBe(priceSourceKey(coin('MATIC')));
  });

  it('counts a pair that stopped trading as the same source', () => {
    const trading = coin('ABC', null, [{ venue: 'kraken', symbol: 'ABCUSD', quote: 'USD' }]);
    const paused = coin('ABC', null, [{ venue: 'kraken', symbol: 'ABCUSD', quote: 'USD', delisted: true }]);
    expect(priceSourceKey(paused)).toBe(priceSourceKey(trading));
  });

  it('names the sources in the order they are asked', () => {
    const sui = coin('SUI', null, [
      { venue: 'binance', symbol: 'SUIUSDT', quote: 'USDT' },
      { venue: 'kraken', symbol: 'SUIUSD', quote: 'USD' },
    ]);
    sui.autoPrice!.ref!.coingeckoId = 'sui';
    expect(priceSourceLabels(sui, true)).toEqual(['CoinGecko sui', 'Binance SUIUSDT', 'Kraken SUIUSD']);
    expect(priceSourceLabels(sui, false)).toEqual(['Binance SUIUSDT', 'Kraken SUIUSD']);
    expect(priceSourceLabels(coin('USDT'), false)).toEqual(['1 USD (stablecoin)']);
    expect(priceSourceLabels(fiat('EUR'), false)).toEqual(['ECB EUR']);
    expect(priceSourceLabels(coin('MOON'), true)).toEqual([]);
  });
});

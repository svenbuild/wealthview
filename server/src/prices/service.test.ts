// The price service end to end on the real HTTP layer with a fake fetch: provider chain per asset and day,
// day mapping at the provider boundary, idempotent re-runs, unpriced assets, fallbacks.
import { tmpdir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { DAY_MS, dayRange, type Asset } from '@wealthview/shared';
import { setAssetSettings } from '../db/repo/assets';
import { getPriceCoverage, getPriceHistory, listDailyPrices, listLatestPrices, upsertDailyPrices } from '../db/repo/prices';
import { recomputeAll } from '../sync/recompute';
import { createPriceService, getDailyPrices, pricesInCurrency, type PriceProvider } from './index';
import { addEntry, binanceCoin, coin, registryCoin, fakeHttp, fiat, fixture, jsonResponse, memoryDb, silentLog, testConfig } from './testSupport';
import { isEcbClosingDay, spikeDays } from './util';

const NOW = '2026-11-21T06:00:00Z'; // last complete day: 2026-11-20
const midnight = (day: string) => Date.parse(`${day}T00:00:00Z`);
const dayOfMs = (time: number) => new Date(time).toISOString().slice(0, 10);

/** USD in CHF on a business day: easy to recognise, changes every day. */
const usdRate = (day: string) => 0.8 + (midnight(day) / DAY_MS) * 0.0001 - 20_000 * 0.0001;
const isWeekend = (day: string) => [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
const btcClose = (day: string) => 50_000 + (midnight(day) - midnight('2025-01-01')) / DAY_MS;

/** The service with these providers instead of the real ones, and the warnings it logs. */
function serviceWith(db: ReturnType<typeof memoryDb>, providers: PriceProvider[]) {
  const warnings: string[] = [];
  const log = { ...silentLog, warn: (message: string) => void warnings.push(message) };
  return { service: createPriceService({ db, http: fakeHttp(() => jsonResponse({})).http, config: testConfig(NOW), log, providers }), warnings };
}

interface ExchangeOptions {
  /** CoinGecko answers with this error status. */
  coingeckoStatus?: number;
  /** CoinGecko has published points up to this time only (ms). */
  coingeckoUntil?: number;
  /** Frankfurter answers with a server error. */
  frankfurterDown?: boolean;
  /** Frankfurter answers a server error for ranges that end on this day or later. */
  frankfurterDownFrom?: string;
  /** Frankfurter has no rate after this day yet. */
  frankfurterUntil?: string;
  /** Frankfurter lacks the rate of this day (a later day has one). */
  frankfurterSkip?: string;
  /** CoinGecko lacks the close of this day (a later day has one). */
  coingeckoSkip?: string;
  /** Binance answers a server error for klines that start before this day. */
  binanceDownBefore?: string;
  /** Binance lacks the candle of this day. */
  binanceSkip?: string;
}

/** The three exchanges, answering like the real ones (shapes recorded from Frankfurter and Binance, from the docs for CoinGecko). */
function exchanges(options: ExchangeOptions) {
  return (url: URL): Response => {
    if (url.host === 'api.frankfurter.dev') {
      if (options.frankfurterDown) return jsonResponse({}, 500);
      if (url.pathname.startsWith('/v2/rate/')) return jsonResponse({ date: '2026-11-20', base: 'USD', quote: 'CHF', rate: 0.84 });
      if (options.frankfurterDownFrom && url.searchParams.get('to')! >= options.frankfurterDownFrom) return jsonResponse({}, 500);
      const base = url.searchParams.get('base')!;
      const factor = base === 'USD' ? 1 : 1.1;
      const days = dayRange(url.searchParams.get('from')!, url.searchParams.get('to')!).filter((day) => !isWeekend(day) && day <= (options.frankfurterUntil ?? '9999') && day !== options.frankfurterSkip);
      return jsonResponse(days.map((date) => ({ date, base, quote: 'CHF', rate: usdRate(date) * factor })));
    }
    if (url.host === 'api.coingecko.com') {
      if (options.coingeckoStatus) return jsonResponse({ error: 'denied' }, options.coingeckoStatus);
      if (url.pathname === '/api/v3/simple/price') return jsonResponse({ bitcoin: { chf: 71_000 }, ethereum: { chf: 21_000 } });
      const from = Number(url.searchParams.get('from')) * 1000;
      const to = Number(url.searchParams.get('to')) * 1000;
      // Above 90 days daily points at 00:00 UTC, shorter ranges hourly.
      const step = (to - from) / DAY_MS > 90 ? DAY_MS : DAY_MS / 24;
      const points: [number, number][] = [];
      for (let time = Math.ceil(from / step) * step; time <= Math.min(to, options.coingeckoUntil ?? Infinity); time += step) {
        // The price of the day ending at this point (the point's own day minus one).
        if (dayOfMs(time - DAY_MS) !== options.coingeckoSkip) points.push([time, 60_000 + (time - midnight('2025-01-01')) / DAY_MS]);
      }
      return jsonResponse({ prices: points });
    }
    // Empty listings: the assets here are resolved already (resolve.test.ts covers finding a source).
    if (url.pathname === '/api/v3/exchangeInfo') return jsonResponse({ symbols: [] });
    if (url.pathname === '/0/public/AssetPairs') return jsonResponse({ error: [], result: {} });
    if (url.pathname === '/api/1.0/public/configuration/pairs') return jsonResponse({});
    if (url.pathname === '/api/v3/coins/list') return jsonResponse([]);
    if (url.host === 'api.binance.com') {
      if (url.pathname === '/api/v3/ticker/price') return jsonResponse([{ symbol: 'BTCUSDT', price: '70000' }]);
      const start = Number(url.searchParams.get('startTime'));
      const end = Number(url.searchParams.get('endTime'));
      if (options.binanceDownBefore && start < midnight(options.binanceDownBefore)) return jsonResponse({}, 500);
      const klines: unknown[] = [];
      for (let time = start; time <= end && klines.length < 1000; time += DAY_MS) {
        if (dayOfMs(time) !== options.binanceSkip) klines.push([time, '1', '1', '1', String(btcClose(dayOfMs(time))), '1', time + DAY_MS - 1]);
      }
      return jsonResponse(klines);
    }
    return new Response('unexpected host', { status: 500 });
  };
}

function setup(entries: [Asset, string][], options: ExchangeOptions & { now?: string; key?: string | null } = {}) {
  const db = memoryDb();
  for (const [asset, day] of entries) addEntry(db, asset, day);
  const { http, calls } = fakeHttp(exchanges(options));
  const config = testConfig(options.now ?? NOW, options.key === undefined ? 'test-key' : options.key);
  const warnings: string[] = [];
  const log = { ...silentLog, warn: (message: string) => void warnings.push(message) };
  const service = createPriceService({ db, http, config, log });
  const hostCalls = (host: string) => calls.filter((call) => call.url.host === host);
  return { db, service, calls, config, hostCalls, warnings, options };
}

const rowsOf = (db: ReturnType<typeof memoryDb>, assetId: string) => listDailyPrices(db, { assetIds: [assetId] });

describe('daily refresh: provider chain per asset and day', () => {
  const FIRST_ENTRY = '2025-10-01'; // more than 365 days before NOW
  const CG_FIRST_DAY = '2025-11-21'; // its end (00:00 on the 22nd) is the first point within 365 days of NOW

  it('prices fiat from the ECB, the last 365 days from CoinGecko and older days from Binance times the USD rate', async () => {
    const { db, service, hostCalls } = setup([
      [binanceCoin('BTC'), FIRST_ENTRY],
      [fiat('EUR'), '2025-10-15'],
    ]);
    const result = await service.refresh('daily');

    // BTC: every day from the first entry to yesterday exactly once, no gap and no duplicate at the boundary.
    const btc = rowsOf(db, 'BTC');
    expect(btc.map((row) => row.day)).toEqual(dayRange(FIRST_ENTRY, '2026-11-20'));
    const [older, recent] = [btc.filter((row) => row.day < CG_FIRST_DAY), btc.filter((row) => row.day >= CG_FIRST_DAY)];
    expect(new Set(older.map((row) => row.provider))).toEqual(new Set(['binance-usd']));
    expect(new Set(recent.map((row) => row.provider))).toEqual(new Set(['coingecko']));
    // Binance: close of day D times the USD rate of D (weekend: Friday's rate).
    const friday = '2025-10-10';
    expect(btc.find((row) => row.day === '2025-10-12')?.chf).toBeCloseTo(btcClose('2025-10-12') * usdRate(friday), 6);
    expect(btc.find((row) => row.day === '2025-10-13')?.chf).toBeCloseTo(btcClose('2025-10-13') * usdRate('2025-10-13'), 6);
    // CoinGecko: the point at 00:00 UTC of D+1 is the price of D.
    const coingeckoPoint = (day: string) => 60_000 + (midnight(day) + DAY_MS - midnight('2025-01-01')) / DAY_MS;
    expect(btc.find((row) => row.day === CG_FIRST_DAY)?.chf).toBe(coingeckoPoint(CG_FIRST_DAY));
    expect(btc.find((row) => row.day === '2026-11-20')?.chf).toBe(coingeckoPoint('2026-11-20'));

    // CoinGecko was only asked for the last 365 days, in one call.
    const coingeckoCalls = hostCalls('api.coingecko.com');
    expect(coingeckoCalls).toHaveLength(1);
    expect(Number(coingeckoCalls[0]!.url.searchParams.get('from'))).toBe(Date.parse('2025-11-21T23:00:00Z') / 1000);
    expect(Number(coingeckoCalls[0]!.url.searchParams.get('from')) * 1000).toBeGreaterThan(Date.parse(NOW) - 365 * DAY_MS);
    // Binance only for the days CoinGecko cannot serve (before the boundary).
    expect(Number(hostCalls('api.binance.com')[0]!.url.searchParams.get('endTime'))).toBe(midnight(CG_FIRST_DAY) - 1);

    // Fiat: the ECB with providers=ecb; USD (always) and EUR.
    expect(hostCalls('api.frankfurter.dev').every((call) => call.url.searchParams.get('providers') === 'ecb')).toBe(true);
    expect(new Set(hostCalls('api.frankfurter.dev').map((call) => call.url.searchParams.get('base')))).toEqual(new Set(['USD', 'EUR']));
    expect(new Set(rowsOf(db, 'EUR').map((row) => row.provider))).toEqual(new Set(['ecb']));
    expect(result).toEqual({ daily: listDailyPrices(db).length, latest: 0, unpriced: [] });
  });

  it('always fetches the USD rate, also when no USD is held, from a week before the first entry of anything', async () => {
    const { db, service } = setup([[binanceCoin('BTC'), '2026-11-10']]);
    await service.refresh('daily');
    const usd = rowsOf(db, 'USD');
    expect(usd.length).toBeGreaterThan(0);
    expect(usd.every((row) => row.provider === 'ecb')).toBe(true);
    // A week before the first entry (Tuesday 2026-11-10).
    expect(usd[0]!.day).toBe('2026-11-03');
    expect(usd.at(-1)!.day).toBe('2026-11-20');
    expect(rowsOf(db, 'CHF')).toEqual([]); // CHF is always 1
  });

  it('fetches the USD rate even when there are no entries at all', async () => {
    const { db, service } = setup([]);
    await service.refresh('daily');
    expect(rowsOf(db, 'USD').map((row) => row.day)).toEqual(dayRange('2026-11-14', '2026-11-20').filter((day) => !isWeekend(day)));
  });

  it('makes no calls when run again, and one call per asset when a day has passed', async () => {
    const { db, service, calls, config } = setup([
      [binanceCoin('BTC'), '2026-06-01'],
      [fiat('EUR'), '2026-06-01'],
    ]);
    await service.refresh('daily');
    const afterFirst = calls.length;
    expect(afterFirst).toBeGreaterThan(0);
    const rows = listDailyPrices(db).length;

    const again = await service.refresh('daily');
    expect(calls).toHaveLength(afterFirst);
    expect(again).toEqual({ daily: 0, latest: 0, unpriced: [] });
    expect(listDailyPrices(db)).toHaveLength(rows);

    // The next UTC day: only the new day is asked for, one call per asset (USD and EUR share Frankfurter).
    config.now = () => new Date('2026-11-22T00:40:00Z');
    const topUp = await service.refresh('daily');
    const newCalls = calls.slice(afterFirst);
    expect(newCalls.filter((call) => call.url.host === 'api.coingecko.com')).toHaveLength(1);
    expect(newCalls.filter((call) => call.url.host === 'api.binance.com')).toHaveLength(0);
    const ecbCalls = newCalls.filter((call) => call.url.host === 'api.frankfurter.dev');
    expect(ecbCalls.map((call) => [call.url.searchParams.get('from'), call.url.searchParams.get('to')])).toEqual([
      ['2026-11-21', '2026-11-21'],
      ['2026-11-21', '2026-11-21'],
    ]);
    expect(topUp.daily).toBeGreaterThan(0);
    expect(rowsOf(db, 'BTC').at(-1)!.day).toBe('2026-11-21');
    expect(rowsOf(db, 'EUR').map((row) => row.day)).not.toContain('2026-11-22'); // today is not complete
    expect(getPriceCoverage(db, 'BTC')).toMatchObject({ from: '2026-06-01', to: '2026-11-21' });
  });

  it('does not ask the ECB again for a weekend that has no rate', async () => {
    // Monday 00:15: yesterday is Sunday, the last rate is Friday's.
    const { db, service, hostCalls } = setup([[fiat('EUR'), '2026-11-02']], { now: '2026-11-23T00:15:00Z' });
    await service.refresh('daily');
    expect(rowsOf(db, 'EUR').at(-1)!.day).toBe('2026-11-20');
    const calls = hostCalls('api.frankfurter.dev').length;
    await service.refresh('daily');
    expect(hostCalls('api.frankfurter.dev')).toHaveLength(calls);
  });

  it.each([
    ['test-key', 'MOON'], // has no CoinGecko id
    [null, 'BTC'],
  ])('asks once for an ECB closing day, not at every refresh of the days after it (key: %s)', async (key, id) => {
    // Christmas 2026 is a Friday. The coin is priced from Binance, so with the carried USD rate.
    const { db, service, calls, config } = setup([[binanceCoin(id), '2026-12-01'], [fiat('EUR'), '2026-12-01']], { key, frankfurterSkip: '2026-12-25' });
    for (const day of ['2026-12-26', '2026-12-28', '2026-12-30']) {
      config.now = () => new Date(`${day}T06:00:00Z`);
      const before = calls.length;
      await service.refresh('daily');
      expect(calls).toHaveLength(before + 3); // USD, EUR and the coin
      for (const hour of ['07', '12', '20']) {
        config.now = () => new Date(`${day}T${hour}:00:00Z`);
        await service.refresh('daily');
      }
      expect(calls).toHaveLength(before + 3);
    }
    expect(rowsOf(db, 'USD').map((row) => row.day)).not.toContain('2026-12-25');
    expect(rowsOf(db, id).find((row) => row.day === '2026-12-25')!.chf).toBeCloseTo(btcClose('2026-12-25') * usdRate('2026-12-24'), 6);
  });

  it('still corrects the coins when the rate of the weekday before an ECB closing day is late', async () => {
    const { db, service, config, options } = setup([[binanceCoin('MOON'), '2026-12-01']], { now: '2026-12-26T06:00:00Z', frankfurterUntil: '2026-12-23' });
    await service.refresh('daily');
    const moon = () => rowsOf(db, 'MOON').filter((row) => row.day >= '2026-12-24').map((row) => row.chf / btcClose(row.day));
    expect(moon()).toEqual([expect.closeTo(usdRate('2026-12-23'), 9), expect.closeTo(usdRate('2026-12-23'), 9)]);
    expect(getPriceCoverage(db, 'USD')?.to).toBe('2026-12-23');
    // The rate of the 24th appears on the 27th: the 24th and the days that carry it are valued again.
    options.frankfurterUntil = '2026-12-24';
    config.now = () => new Date('2026-12-27T06:00:00Z');
    await service.refresh('daily');
    expect(moon()).toEqual(['24', '25', '26'].map(() => expect.closeTo(usdRate('2026-12-24'), 9)));
    expect(getPriceCoverage(db, 'USD')?.to).toBe('2026-12-26');
  });

  it('knows the ECB closing days of every year', () => {
    const closingDays = (year: number) => dayRange(`${year}-01-01`, `${year}-12-31`).filter(isEcbClosingDay).map((day) => day.slice(5));
    // Good Friday and Easter Monday; Easter is the Sunday between them.
    const easter: [number, string, string][] = [
      [2024, '03-29', '04-01'],
      [2025, '04-18', '04-21'],
      [2026, '04-03', '04-06'],
      [2027, '03-26', '03-29'],
      [2028, '04-14', '04-17'],
      [2029, '03-30', '04-02'],
      [2030, '04-19', '04-22'],
      [2038, '04-23', '04-26'], // the latest Easter possible
    ];
    for (const [year, friday, monday] of easter) expect(closingDays(year)).toEqual(['01-01', friday, monday, '05-01', '12-25', '12-26']);
  });

  it('starts the USD rate a week before the first entry of any asset, CHF included', async () => {
    // A CHF deposit three weeks before the first crypto purchase: the USD view needs the rate from the deposit day on.
    const { db, service } = setup([
      [fiat('CHF'), '2026-11-01'],
      [binanceCoin('BTC'), '2026-11-20'],
    ]);
    await service.refresh('daily');
    expect(rowsOf(db, 'USD')[0]!.day).toBe('2026-10-26'); // Monday; 2026-10-25 is a Sunday
  });

  it('keeps a recent weekday without an ECB rate open and takes the rate when it appears', async () => {
    const { db, service, options } = setup([[fiat('EUR'), '2026-11-02']]);
    options.frankfurterUntil = '2026-11-19'; // Friday's rate is not published yet
    await service.refresh('daily');
    expect(getPriceCoverage(db, 'EUR')?.to).toBe('2026-11-19');
    expect(rowsOf(db, 'EUR').at(-1)!.day).toBe('2026-11-19');
    options.frankfurterUntil = undefined;
    await service.refresh('daily');
    expect(rowsOf(db, 'EUR').at(-1)!.day).toBe('2026-11-20');
    expect(getPriceCoverage(db, 'EUR')?.to).toBe('2026-11-20');
  });

  it('stops asking about a coin that has had no data for days', async () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('ETH'), '2026-11-01');
    const asked: string[] = [];
    const dead: PriceProvider = {
      name: 'dead',
      supports: (asset) => asset.id === 'ETH',
      daily: async (_asset, from, to) => {
        asked.push(`${from}..${to}`);
        return dayRange(from, to).filter((day) => day <= '2026-11-05').map((day) => ({ day, chf: 1 }));
      },
    };
    const { service } = serviceWith(db, [dead]);
    await service.refresh('daily');
    expect(asked).toHaveLength(1);
    await service.refresh('daily');
    expect(asked).toHaveLength(1);
  });

  it('asks again for an earlier first day when an older entry arrives', async () => {
    const { db, service, hostCalls } = setup([[binanceCoin('BTC'), '2026-06-01']]);
    await service.refresh('daily');
    addEntry(db, binanceCoin('BTC'), '2026-03-01');
    await service.refresh('daily');
    const calls = hostCalls('api.coingecko.com');
    expect(calls).toHaveLength(2);
    expect(Number(calls[1]!.url.searchParams.get('to')) * 1000).toBeLessThanOrEqual(midnight('2026-06-01') + 3_600_000);
    expect(rowsOf(db, 'BTC').map((row) => row.day)).toEqual(dayRange('2026-03-01', '2026-11-20'));
  });

  it('keeps unpriced assets out of the data and reports them', async () => {
    const { db, service, warnings, calls } = setup([
      [binanceCoin('BTC'), '2026-11-01'],
      [coin('MOON'), '2026-11-01'],
    ]);
    const result = await service.refresh('all');
    expect(result.unpriced).toEqual(['MOON']);
    expect(rowsOf(db, 'MOON')).toEqual([]);
    expect(listLatestPrices(db).map((row) => row.assetId)).not.toContain('MOON');
    expect(warnings).toContain('Assets without a price');
    // No provider knows MOON, so nobody was asked about it.
    expect(calls.every((call) => !call.url.href.includes('MOON') && !call.url.href.includes('moon'))).toBe(true);
    // Nobody can price it: nothing is settled, so a source found later (a mapping, a listing, a key) asks for every day.
    expect(getPriceCoverage(db, 'MOON')).toBeNull();
  });

  it('prices a coin without a Binance pair that is first held at an early run (00:15)', async () => {
    // XMR: CoinGecko only. Held since 2026-11-21. At 00:15 on the 22nd the close of the 21st is not published yet,
    // so CoinGecko cannot be asked; nothing may be settled, or the coin would never get a price.
    const { db, service, config } = setup([[registryCoin('XMR'), '2026-11-21']], { now: '2026-11-22T00:15:00Z' });
    await service.refresh('daily');
    expect(rowsOf(db, 'XMR')).toEqual([]);
    expect(getPriceCoverage(db, 'XMR')).toBeNull();
    config.now = () => new Date('2026-11-23T00:15:00Z');
    await service.refresh('daily');
    expect(rowsOf(db, 'XMR').map((row) => [row.day, row.provider])).toEqual([['2026-11-21', 'coingecko']]);
    expect(getPriceCoverage(db, 'XMR')).toEqual({ from: '2026-11-21', to: '2026-11-21' });
  });

  it('picks up a token that CoinGecko lists after it was held, also when the first refresh runs at 00:15', async () => {
    const { db, service, config, options } = setup([[coin('NEW', { coingeckoId: 'new-coin' }), '2026-11-01']], { now: '2026-11-22T00:15:00Z' });
    options.coingeckoStatus = 404; // not listed yet
    await service.refresh('daily');
    expect(rowsOf(db, 'NEW')).toEqual([]);
    // Listed now. Yesterday's close (the 21st) is the only day left to ask for, and it is asked after 00:35.
    options.coingeckoStatus = undefined;
    config.now = () => new Date('2026-11-22T01:00:00Z');
    await service.refresh('daily');
    expect(rowsOf(db, 'NEW').map((row) => [row.day, row.provider])).toEqual([['2026-11-21', 'coingecko']]);
  });

  it('keeps a missing ECB rate of a weekday open over the weekend until it appears', async () => {
    // Friday 2026-11-20 has no rate yet at the Monday 00:15 run.
    const { db, service, config, options } = setup([[fiat('EUR'), '2026-11-02']], { now: '2026-11-23T00:15:00Z' });
    options.frankfurterUntil = '2026-11-19';
    await service.refresh('daily');
    expect(getPriceCoverage(db, 'EUR')?.to).toBe('2026-11-19');
    options.frankfurterUntil = undefined;
    config.now = () => new Date('2026-11-24T00:15:00Z');
    await service.refresh('daily');
    expect(rowsOf(db, 'EUR').map((row) => row.day)).toContain('2026-11-20');
    expect(getPriceCoverage(db, 'EUR')?.to).toBe('2026-11-23');
  });

  it('does not let a later day close an earlier gap (ECB rate and CoinGecko close)', async () => {
    // Tuesday 00:15: the rate of Friday is missing, Thursday's and Monday's are there.
    const ecb = setup([[fiat('EUR'), '2026-11-02']], { now: '2026-11-24T00:15:00Z' });
    ecb.options.frankfurterSkip = '2026-11-20';
    await ecb.service.refresh('daily');
    expect(getPriceCoverage(ecb.db, 'EUR')?.to).toBe('2026-11-19');
    ecb.options.frankfurterSkip = undefined;
    await ecb.service.refresh('daily');
    expect(rowsOf(ecb.db, 'EUR').map((row) => row.day)).toContain('2026-11-20');
    expect(getPriceCoverage(ecb.db, 'EUR')?.to).toBe('2026-11-23');

    const xmr = setup([[registryCoin('XMR'), '2026-11-15']], { now: '2026-11-23T06:00:00Z' });
    xmr.options.coingeckoSkip = '2026-11-21';
    await xmr.service.refresh('daily');
    expect(getPriceCoverage(xmr.db, 'XMR')?.to).toBe('2026-11-20');
    xmr.options.coingeckoSkip = undefined;
    await xmr.service.refresh('daily');
    expect(rowsOf(xmr.db, 'XMR').map((row) => row.day)).toContain('2026-11-21');
    expect(getPriceCoverage(xmr.db, 'XMR')?.to).toBe('2026-11-22');

    // A gap that never gets filled (a rate or a CoinGecko close that never comes) leaves the window after a few
    // days and stops costing calls.
    const holiday = setup([[fiat('EUR'), '2026-11-02']], { now: '2026-11-24T00:15:00Z' });
    holiday.options.frankfurterSkip = '2026-11-20';
    await holiday.service.refresh('daily');
    holiday.config.now = () => new Date('2026-11-30T00:15:00Z');
    await holiday.service.refresh('daily');
    expect(getPriceCoverage(holiday.db, 'EUR')?.to).toBe('2026-11-29');
    const calls = holiday.calls.length;
    await holiday.service.refresh('daily');
    expect(holiday.calls).toHaveLength(calls);
    expect(rowsOf(holiday.db, 'EUR').map((row) => row.day)).not.toContain('2026-11-20');

    const lost = setup([[registryCoin('XMR'), '2026-11-15']], { now: '2026-11-23T06:00:00Z' });
    lost.options.coingeckoSkip = '2026-11-21';
    await lost.service.refresh('daily');
    lost.config.now = () => new Date('2026-11-26T06:00:00Z');
    await lost.service.refresh('daily');
    expect(getPriceCoverage(lost.db, 'XMR')?.to).toBe('2026-11-25');
    expect(rowsOf(lost.db, 'XMR').map((row) => row.day)).not.toContain('2026-11-21');
  });

  it('stops asking about a CoinGecko id that does not exist', async () => {
    const { db, service, hostCalls } = setup([[coin('MOON', { coingeckoId: 'misspelled' }), '2026-11-10']], { coingeckoStatus: 404 });
    expect((await service.refresh('daily')).unpriced).toEqual(['MOON']);
    expect(hostCalls('api.coingecko.com')).toHaveLength(1);
    await service.refresh('daily');
    expect(hostCalls('api.coingecko.com')).toHaveLength(1);
    // A corrected mapping starts over.
    db.prepare("UPDATE asset SET price_ref_json = '{\"coingeckoId\":\"moon-token\"}' WHERE id = 'MOON'").run();
    expect((await service.refresh('daily')).unpriced).toEqual(['MOON']); // the fake still answers 404
    expect(hostCalls('api.coingecko.com')).toHaveLength(2);
  });

  it('does not let old coverage claim days between it and a later first entry', async () => {
    const { db, service } = setup([[binanceCoin('BTC'), '2026-11-18']]);
    // Earlier prices of BTC (its first source was removed): covered up to 2026-11-10.
    db.prepare("INSERT INTO price_daily (asset_id, day, chf, provider) VALUES ('BTC', '2026-11-10', 5, 'coingecko')").run();
    db.prepare("INSERT INTO setting (key, value) VALUES ('price_coverage:BTC', ?)").run(JSON.stringify({ from: '2026-11-01', to: '2026-11-10' }));
    await service.refresh('daily');
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2026-11-18', to: '2026-11-20' });
    // A source with older history comes back: the days in between are fetched now.
    addEntry(db, binanceCoin('BTC'), '2026-11-14');
    await service.refresh('daily');
    expect(rowsOf(db, 'BTC').map((row) => row.day)).toEqual(['2026-11-10', ...dayRange('2026-11-14', '2026-11-20')]);
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2026-11-14', to: '2026-11-20' });
  });

  it('recalculates a Binance-only price that used a carried USD rate once the real rate is published', async () => {
    const { db, service, options } = setup([[binanceCoin('MOON'), '2026-11-10']]);
    options.frankfurterUntil = '2026-11-19'; // Friday's ECB rate is not published yet
    await service.refresh('daily');
    const friday = () => rowsOf(db, 'MOON').find((row) => row.day === '2026-11-20')!.chf;
    expect(friday()).toBeCloseTo(btcClose('2026-11-20') * usdRate('2026-11-19'), 6); // carried Thursday rate
    expect(getPriceCoverage(db, 'MOON')?.to).toBe('2026-11-19');
    options.frankfurterUntil = undefined;
    await service.refresh('daily');
    expect(friday()).toBeCloseTo(btcClose('2026-11-20') * usdRate('2026-11-20'), 6);
    expect(getPriceCoverage(db, 'MOON')?.to).toBe('2026-11-20');
  });

  it('prices a token once the user maps it to a CoinGecko id', async () => {
    const { db, service } = setup([[coin('MOON', { coingeckoId: 'moon-token' }), '2026-11-01']]);
    expect((await service.refresh('daily')).unpriced).toEqual([]);
    expect(rowsOf(db, 'MOON')).toHaveLength(20);
  });

  it('does not price hidden assets', async () => {
    const { db, service, calls } = setup([[binanceCoin('BTC'), '2026-11-01']]);
    db.prepare("UPDATE asset SET hidden = 1 WHERE id = 'BTC'").run();
    await service.refresh('all');
    expect(calls.some((call) => call.url.host === 'api.coingecko.com' || call.url.host === 'api.binance.com')).toBe(false);
  });

  it('makes no network calls in demo mode', async () => {
    const { service, calls, config } = setup([[binanceCoin('BTC'), '2026-11-01']]);
    config.demo = true;
    expect(await service.refresh('all')).toEqual({ daily: 0, latest: 0, unpriced: [] });
    expect(calls).toHaveLength(0);
  });
});

describe('provider boundary on recorded responses', () => {
  it('stores Binance times the ECB rate before the CoinGecko window and CoinGecko after it, one price per day', async () => {
    // Recorded: Frankfurter USD to CHF and Binance BTCUSDT daily candles of November 2025. CoinGecko: hand-made
    // (no key to record one). With NOW = 2026-11-21 06:00 its window starts with the close of 2025-11-21.
    const { http, calls } = fakeHttp((url) => {
      if (url.host === 'api.frankfurter.dev') return jsonResponse(fixture('frankfurter-usd-chf-2025-11.json'));
      if (url.host === 'api.binance.com') return jsonResponse(fixture('binance-btcusdt-1d.json'));
      return jsonResponse(fixture('coingecko-bitcoin-range-boundary.json'));
    });
    const db = memoryDb();
    addEntry(db, binanceCoin('BTC'), '2025-11-12');
    const service = createPriceService({ db, http, config: testConfig(NOW), log: silentLog });
    await service.refresh('daily');

    const btc = rowsOf(db, 'BTC').map((row) => [row.day, row.provider, row.chf]);
    expect(btc.map(([day]) => day)).toEqual(dayRange('2025-11-12', '2025-11-24')); // no gap, no duplicate
    expect(btc.filter(([day]) => day! <= '2025-11-20').every(([, provider]) => provider === 'binance-usd')).toBe(true);
    expect(btc.filter(([day]) => day! >= '2025-11-21').every(([, provider]) => provider === 'coingecko')).toBe(true);
    const price = (day: string) => rowsOf(db, 'BTC').find((row) => row.day === day)!.chf;
    // Friday 2025-11-14: close 94,594.00 and the ECB rate of that day. Saturday: the Friday rate.
    expect(price('2025-11-14')).toBeCloseTo(94_594 * 0.78855, 6);
    expect(price('2025-11-15')).toBeCloseTo(95_596.24 * 0.78855, 6);
    expect(price('2025-11-20')).toBeCloseTo(86_637.23 * 0.80719, 6);
    // CoinGecko: the point at 00:00 UTC on the 22nd closes the 21st.
    expect(price('2025-11-21')).toBe(71_000.5);
    expect(price('2025-11-24')).toBe(72_010.75);
    expect(calls.some((call) => call.url.host === 'api.coingecko.com')).toBe(true);
  });
});

describe('fallbacks and failures', () => {
  it('uses the exchanges alone while no CoinGecko key is set, settles the days, and keeps them when the key arrives', async () => {
    const { db, service, hostCalls, warnings, config } = setup([[binanceCoin('BTC'), '2026-11-01']], { key: null });
    await service.refresh('daily');
    const binanceCalls = hostCalls('api.binance.com').length;
    await service.refresh('daily');
    expect(hostCalls('api.coingecko.com')).toHaveLength(0);
    expect(new Set(rowsOf(db, 'BTC').map((row) => row.provider))).toEqual(new Set(['binance-usd']));
    // No key is a valid setup, not a failure: no warning, and the days are settled, so the second run makes no calls.
    expect(warnings.filter((message) => message.includes('coingecko'))).toHaveLength(0);
    expect(getPriceCoverage(db, 'BTC')).toMatchObject({ from: '2026-11-01', to: '2026-11-20' });
    expect(hostCalls('api.binance.com')).toHaveLength(binanceCalls);

    // A key added later is the same coin's source: the settled days stay, CoinGecko quotes from now on.
    config.coingeckoKeyFile = testConfig(NOW, 'late-key').coingeckoKeyFile;
    await service.refresh('all');
    expect(new Set(rowsOf(db, 'BTC').map((row) => row.provider))).toEqual(new Set(['binance-usd']));
    expect(listLatestPrices(db).find((row) => row.assetId === 'BTC')?.provider).toBe('coingecko');
    expect(getPriceCoverage(db, 'BTC')).toMatchObject({ from: '2026-11-01', to: '2026-11-20' });
  });

  it('keeps the CoinGecko key of the last read while its file cannot be read for a moment', async () => {
    const { db, service, config, hostCalls } = setup([[coin('NEW', { coingeckoId: 'new-coin' }), '2026-11-18']]);
    await service.refresh('daily');
    const rows = rowsOf(db, 'NEW').length;
    expect(rows).toBeGreaterThan(0);
    // A folder instead of a file: reading it fails with another error than "no such file".
    config.coingeckoKeyFile = tmpdir();
    await service.refresh('all');
    expect(rowsOf(db, 'NEW')).toHaveLength(rows);
    expect(hostCalls('api.coingecko.com').some((call) => call.url.pathname === '/api/v3/simple/price')).toBe(true);
  });

  it('drops prices fetched for a price source that changed while they were fetched', async () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('BTC'), '2026-11-01');
    const answer = exchanges({});
    let remapped = false;
    const { http } = fakeHttp((url) => {
      // The first provider call: meanwhile the user maps BTC to another coin in Settings.
      if (!remapped && url.host !== 'api.frankfurter.dev') {
        remapped = true;
        setAssetSettings(db, 'BTC', { priceRef: { coingeckoId: 'wrapped-bitcoin' } });
      }
      return answer(url);
    });
    const service = createPriceService({ db, http, config: testConfig(NOW), log: silentLog });
    await service.refresh('all');
    expect(remapped).toBe(true);
    expect(rowsOf(db, 'BTC')).toEqual([]);
    expect(listLatestPrices(db).map((row) => row.assetId)).not.toContain('BTC');
    expect(getPriceCoverage(db, 'BTC')).toBeNull();
  });

  it('treats an empty key file (some make one when there is no key) as no key', async () => {
    const { service, hostCalls } = setup([[binanceCoin('BTC'), '2026-11-01']], { key: '' });
    await service.refresh('daily');
    expect(hostCalls('api.coingecko.com')).toHaveLength(0);
    expect(hostCalls('api.binance.com').length).toBeGreaterThan(0);
  });

  it('keeps a recent day open while only the fallback has it, and takes CoinGecko once it is published', async () => {
    // 00:15 UTC: CoinGecko has not published the 00:00 point that closes yesterday yet (it follows after 00:35).
    const { db, service, config, options, hostCalls } = setup([[binanceCoin('BTC'), '2026-11-18']], { now: '2026-11-21T00:15:00Z' });
    options.coingeckoUntil = Date.parse('2026-11-20T23:00:00Z');
    await service.refresh('daily');
    expect(rowsOf(db, 'BTC').map((row) => [row.day, row.provider])).toEqual([
      ['2026-11-18', 'coingecko'],
      ['2026-11-19', 'coingecko'],
      ['2026-11-20', 'binance-usd'],
    ]);
    // The days before the open one are done; Binance was only asked for the one missing day.
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2026-11-18', to: '2026-11-19' });
    expect(hostCalls('api.binance.com')).toHaveLength(1);
    expect(hostCalls('api.binance.com')[0]!.url.searchParams.get('startTime')).toBe(String(midnight('2026-11-20')));

    config.now = () => new Date('2026-11-21T01:00:00Z');
    options.coingeckoUntil = undefined;
    await service.refresh('daily');
    expect(new Set(rowsOf(db, 'BTC').map((row) => row.provider))).toEqual(new Set(['coingecko']));
    expect(getPriceCoverage(db, 'BTC')?.to).toBe('2026-11-20');
  });

  it('moves the coverage forward day by day when an early run at 00:15 never sees the last close', async () => {
    const { db, service, config, options } = setup([[binanceCoin('BTC'), '2026-11-10']], { now: '2026-11-21T00:15:00Z' });
    options.coingeckoUntil = Date.parse('2026-11-20T23:00:00Z');
    await service.refresh('daily');
    expect(getPriceCoverage(db, 'BTC')?.to).toBe('2026-11-19');
    // The next day's 00:15 run: yesterday's close is missing again, the day before is now settled.
    config.now = () => new Date('2026-11-22T00:15:00Z');
    options.coingeckoUntil = Date.parse('2026-11-21T23:00:00Z');
    await service.refresh('daily');
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2026-11-10', to: '2026-11-20' });
    expect(rowsOf(db, 'BTC').map((row) => [row.day, row.provider]).slice(-2)).toEqual([
      ['2026-11-20', 'coingecko'],
      ['2026-11-21', 'binance-usd'],
    ]);
  });

  it('does not lose Binance history when the ECB is down on the first run', async () => {
    const { db, service, options } = setup([[binanceCoin('BTC'), '2025-10-01']]);
    options.frankfurterDown = true;
    await service.refresh('daily');
    // CoinGecko's days are there; Binance could not convert the older ones without a USD rate.
    expect(rowsOf(db, 'BTC')[0]!.day).toBe('2025-11-21');
    expect(getPriceCoverage(db, 'BTC')).toBeNull();

    options.frankfurterDown = false;
    await service.refresh('daily');
    expect(rowsOf(db, 'BTC').map((row) => row.day)).toEqual(dayRange('2025-10-01', '2026-11-20'));
    expect(getPriceCoverage(db, 'BTC')?.from).toBe('2025-10-01');
  });

  it('keeps the rows of the earlier providers when a later one fails, and uses the next one when an earlier one fails', async () => {
    const make = (name: string, fails: boolean): PriceProvider => ({
      name,
      supports: () => true,
      daily: async (_asset, from, to) => {
        if (fails) throw new Error(`${name} down`);
        return dayRange(from, to).slice(0, 2).map((day) => ({ day, chf: 3 }));
      },
    });
    const run = async (providers: PriceProvider[]) => {
      const db = memoryDb();
      addEntry(db, binanceCoin('ETH'), '2026-11-10');
      const { service, warnings } = serviceWith(db, providers);
      await service.refresh('daily');
      return { rows: rowsOf(db, 'ETH').map((row) => [row.day, row.provider]), coverage: getPriceCoverage(db, 'ETH'), warnings };
    };
    const laterFails = await run([make('first', false), make('second', true)]);
    expect(laterFails.rows).toEqual([
      ['2026-11-10', 'first'],
      ['2026-11-11', 'first'],
    ]);
    expect(laterFails.coverage).toBeNull();
    expect(laterFails.warnings).toContain('Price provider failed');
    const earlierFails = await run([make('first', true), make('second', false)]);
    expect(earlierFails.rows.map(([, provider]) => provider)).toEqual(['second', 'second']);
    expect(earlierFails.coverage).toBeNull();
  });

  it('asks a fallback only for the stretches of days the better provider left open', async () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('ETH'), '2026-11-10');
    const asked: string[] = [];
    const first: PriceProvider = { name: 'first', supports: () => true, daily: async () => [{ day: '2026-11-14', chf: 1 }] };
    const second: PriceProvider = {
      name: 'second',
      supports: () => true,
      daily: async (_asset, from, to) => {
        asked.push(`${from}..${to}`);
        return dayRange(from, to).map((day) => ({ day, chf: 2 }));
      },
    };
    const { service } = serviceWith(db, [first, second]);
    await service.refresh('daily');
    expect(asked.filter((range) => range.startsWith('2026-11-1'))).toEqual(expect.arrayContaining(['2026-11-10..2026-11-13', '2026-11-15..2026-11-20']));
    expect(asked).not.toContain('2026-11-10..2026-11-20');
    expect(rowsOf(db, 'ETH').find((row) => row.day === '2026-11-14')?.provider).toBe('first');
  });

  it('keeps a stored price of a better provider when a retry only gets it from a fallback', async () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('ETH'), '2026-11-18');
    db.prepare("INSERT INTO price_daily (asset_id, day, chf, provider) VALUES ('ETH', '2026-11-18', 5, 'first')").run();
    const first: PriceProvider = { name: 'first', supports: () => true, daily: async () => Promise.reject(new Error('outage')) };
    const second: PriceProvider = { name: 'second', supports: () => true, daily: async (_asset, from, to) => dayRange(from, to).map((day) => ({ day, chf: 99 })) };
    const { service } = serviceWith(db, [first, second]);
    await service.refresh('daily');
    expect(rowsOf(db, 'ETH').map((row) => [row.day, row.chf, row.provider])).toEqual([
      ['2026-11-18', 5, 'first'],
      ['2026-11-19', 99, 'second'],
      ['2026-11-20', 99, 'second'],
    ]);
  });

  it('forgets the prices of the old mapping when an asset is mapped to another coin', async () => {
    const db = memoryDb();
    addEntry(db, coin('MOON', { coingeckoId: 'wrong-coin' }), '2026-11-15');
    // The wrong coin has the whole history, the right one only the last two days.
    const byCoin: PriceProvider = {
      name: 'by-coin',
      supports: (asset) => asset.kind === 'crypto',
      daily: async (asset, from, to) => {
        const days = dayRange(from, to);
        return asset.priceRef?.coingeckoId === 'wrong-coin' ? days.map((day) => ({ day, chf: 1 })) : days.slice(-2).map((day) => ({ day, chf: 7 }));
      },
      latest: async (assets) => new Map(assets.map((asset) => [asset.id, asset.priceRef?.coingeckoId === 'wrong-coin' ? 1 : 7])),
    };
    const { service } = serviceWith(db, [byCoin]);
    await service.refresh('all');
    expect(rowsOf(db, 'MOON')).toHaveLength(6);
    expect(listLatestPrices(db).find((row) => row.assetId === 'MOON')?.chf).toBe(1);

    db.prepare("UPDATE asset SET price_ref_json = '{\"coingeckoId\":\"right-coin\"}' WHERE id = 'MOON'").run();
    await service.refresh('daily');
    expect(rowsOf(db, 'MOON').map((row) => [row.day, row.chf])).toEqual([
      ['2026-11-19', 7],
      ['2026-11-20', 7],
    ]);
    expect(listLatestPrices(db).some((row) => row.assetId === 'MOON')).toBe(false);
    expect(getPriceCoverage(db, 'MOON')).toEqual({ from: '2026-11-15', to: '2026-11-20' });
  });

  it('starts a new mapping over only in a run that fills the days, not in a latest-only run', async () => {
    const db = memoryDb();
    addEntry(db, coin('MOON', { coingeckoId: 'wrong-coin' }), '2026-11-15');
    const byCoin: PriceProvider = {
      name: 'by-coin',
      supports: (asset) => asset.kind === 'crypto',
      daily: async (_asset, from, to) => dayRange(from, to).map((day) => ({ day, chf: 1 })),
      latest: async (assets) => new Map(assets.map((asset) => [asset.id, asset.priceRef?.coingeckoId === 'wrong-coin' ? 1 : 7])),
    };
    const { service } = serviceWith(db, [byCoin]);
    await service.refresh('all');
    db.prepare("UPDATE asset SET price_ref_json = '{\"coingeckoId\":\"right-coin\"}' WHERE id = 'MOON'").run();
    await service.refresh('latest');
    // Not mixed: the old coin's history and quote stay untouched (no new quote), a gap never opens before a daily run.
    expect(rowsOf(db, 'MOON').length).toBeGreaterThan(0);
    expect(listLatestPrices(db).find((row) => row.assetId === 'MOON')?.chf).toBe(1);
    await service.refresh('all');
    expect(listLatestPrices(db).find((row) => row.assetId === 'MOON')?.chf).toBe(7);
  });

  it('warns once when a key is refused, not while there is no key', async () => {
    const { service, warnings, config, options } = setup([[binanceCoin('BTC'), '2026-11-18']], { key: null });
    await service.refresh('daily');
    expect(warnings.filter((message) => message.includes('coingecko'))).toHaveLength(0);
    config.coingeckoKeyFile = testConfig(NOW, 'wrong-key').coingeckoKeyFile;
    options.coingeckoStatus = 401;
    await service.refresh('all');
    await service.refresh('all');
    expect(warnings.filter((message) => message.includes('coingecko'))).toHaveLength(1);
  });

  it('stops using CoinGecko for the run after the key is refused', async () => {
    const { db, service, hostCalls } = setup(
      [
        [binanceCoin('BTC'), '2026-11-01'],
        [binanceCoin('ETH'), '2026-11-01'],
      ],
      { coingeckoStatus: 401 },
    );
    await service.refresh('all');
    expect(hostCalls('api.coingecko.com')).toHaveLength(1);
    expect(new Set(rowsOf(db, 'ETH').map((row) => row.provider))).toEqual(new Set(['binance-usd']));
  });

  it('skips an asset whose provider fails, keeps the others and asks again next time', async () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('BTC'), '2026-11-01');
    addEntry(db, binanceCoin('ETH'), '2026-11-01');
    let failing = true;
    const flaky: PriceProvider = {
      name: 'flaky',
      supports: () => true,
      daily: async (asset, from, to) => {
        if (asset.id === 'BTC' && failing) throw new Error('boom');
        return dayRange(from, to).map((day) => ({ day, chf: 10 }));
      },
    };
    const { service, warnings } = serviceWith(db, [flaky]);
    expect((await service.refresh('daily')).unpriced).toEqual(['BTC']);
    expect(rowsOf(db, 'ETH')).toHaveLength(20);
    expect(rowsOf(db, 'BTC')).toEqual([]);
    expect(warnings).toContain('Price provider failed');
    failing = false;
    expect((await service.refresh('daily')).unpriced).toEqual([]);
    expect(rowsOf(db, 'BTC')).toHaveLength(20);
  });

  it('only takes days inside the asked range and ignores zero or negative prices', async () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('ETH'), '2026-11-18');
    const odd: PriceProvider = {
      name: 'odd',
      supports: () => true,
      daily: async () => [
        { day: '2026-11-10', chf: 5 }, // before the range
        { day: '2026-11-18', chf: 0 },
        { day: '2026-11-19', chf: 7 },
        { day: '2026-11-21', chf: 8 }, // today, not complete
      ],
    };
    const { service } = serviceWith(db, [odd]);
    await service.refresh('daily');
    expect(rowsOf(db, 'ETH').map((row) => [row.day, row.chf])).toEqual([['2026-11-19', 7]]);
  });

  it('takes only numbers for prices', async () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('ETH'), '2026-11-17');
    const odd: PriceProvider = {
      name: 'odd',
      supports: () => true,
      // As JSON brings them: 1e999 is read as endless.
      daily: async () => JSON.parse('[{"day":"2026-11-17","chf":1e999},{"day":"2026-11-18","chf":"0x10"},{"day":"2026-11-19","chf":7},{"day":"2026-11-20","chf":true}]') as { day: string; chf: number }[],
      latest: async (assets) => new Map(assets.map((asset) => [asset.id, JSON.parse('1e999') as number])),
    };
    const { service } = serviceWith(db, [odd]);
    await service.refresh('all');
    expect(rowsOf(db, 'ETH').map((row) => [row.day, row.chf])).toEqual([['2026-11-19', 7]]);
    expect(listLatestPrices(db)).toEqual([]);
  });

  it('runs refreshes one after the other', async () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('ETH'), '2026-11-18');
    const order: string[] = [];
    const slow: PriceProvider = {
      name: 'slow',
      supports: () => true,
      daily: async (_asset, from, to) => {
        order.push(`start ${from}`);
        await new Promise((resolve) => setTimeout(resolve, 10));
        order.push('end');
        return dayRange(from, to).map((day) => ({ day, chf: 1 }));
      },
    };
    const { service } = serviceWith(db, [slow]);
    await Promise.all([service.refresh('daily'), service.refresh('daily')]);
    // Two assets (USD and ETH) in the first run, the second run finds everything covered and asks nothing.
    expect(order.filter((entry) => entry === 'end')).toHaveLength(2);
    expect(order.map((entry) => entry.startsWith('start'))).toEqual([true, false, true, false]);
  });
});

const observe = (db: ReturnType<typeof memoryDb>, assetId: string, day: string, chf: number) =>
  upsertDailyPrices(db, [{ assetId, day, chf, provider: 'test' }]);

describe('latest refresh', () => {
  it('uses the newer of the latest quote and the last daily rate for the Binance fallback, like the USD display', async () => {
    const { db, service, config, options } = setup([[binanceCoin('BTC'), '2026-11-01']], { key: null, now: '2026-11-19T12:00:00Z' });
    await service.refresh('all'); // the USD quote of 2026-11-19 12:00 is 0.84
    config.now = () => new Date('2026-11-22T01:00:00Z');
    await service.refresh('daily'); // daily rates now reach Friday 2026-11-20
    options.frankfurterDown = true; // no new USD quote
    await service.refresh('latest');
    const btc = listLatestPrices(db).find((row) => row.assetId === 'BTC')!;
    expect(btc.chf).toBeCloseTo(70_000 * usdRate('2026-11-20'), 6);
    expect(usdRate('2026-11-20')).not.toBeCloseTo(0.84, 2);
  });

  it('quotes crypto from CoinGecko and fiat from the latest ECB rate, Binance only where CoinGecko has none', async () => {
    const { db, service, config } = setup([
      [binanceCoin('BTC'), '2026-11-01'],
      [binanceCoin('ETH'), '2026-11-01'],
      [registryCoin('SOL'), '2026-11-01'],
      [fiat('EUR'), '2026-11-01'],
    ]);
    await service.refresh('daily');
    const result = await service.refresh('latest');
    expect(result.daily).toBe(0);
    const latest = Object.fromEntries(listLatestPrices(db).map((row) => [row.assetId, row]));
    expect(latest.BTC).toMatchObject({ chf: 71_000, provider: 'coingecko', time: config.now().toISOString() });
    expect(latest.ETH).toMatchObject({ chf: 21_000, provider: 'coingecko' });
    expect(latest.USD).toMatchObject({ chf: 0.84, provider: 'ecb' });
    expect(latest.EUR).toMatchObject({ provider: 'ecb' });
    // SOL is unknown to the fake CoinGecko answer and to the fake Binance ticker: no latest quote, but it has daily prices.
    expect(latest.SOL).toBeUndefined();
    expect(result.unpriced).toEqual([]);
  });

  it('falls back to Binance times the current USD rate without a CoinGecko key', async () => {
    const { db, service } = setup([[binanceCoin('BTC'), '2026-11-01']], { key: null });
    await service.refresh('all');
    const btc = listLatestPrices(db).find((row) => row.assetId === 'BTC');
    expect(btc).toMatchObject({ provider: 'binance-usd' });
    expect(btc!.chf).toBeCloseTo(70_000 * 0.84, 6);
  });
});

describe('getDailyPrices', () => {

  it('carries the last price forward and keeps its original day', () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('BTC'), '2026-01-01');
    observe(db, 'BTC', '2026-01-02', 100);
    observe(db, 'BTC', '2026-01-04', 110);
    const rows = getDailyPrices(db, { from: '2026-01-01', to: '2026-01-06' });
    expect(rows.map((row) => [row.day, row.chf, row.sourceDay])).toEqual([
      ['2026-01-02', 100, '2026-01-02'],
      ['2026-01-03', 100, '2026-01-02'],
      ['2026-01-04', 110, '2026-01-04'],
      ['2026-01-05', 110, '2026-01-04'],
      ['2026-01-06', 110, '2026-01-04'],
    ]);
  });

  it('starts from the last observation before the range and filters by asset', () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('BTC'), '2026-01-01');
    addEntry(db, binanceCoin('ETH'), '2026-01-01');
    observe(db, 'BTC', '2026-01-01', 100);
    observe(db, 'ETH', '2026-01-01', 5);
    const rows = getDailyPrices(db, { assetIds: ['BTC'], from: '2026-01-10', to: '2026-01-11' });
    expect(rows).toEqual([
      { assetId: 'BTC', day: '2026-01-10', chf: 100, sourceDay: '2026-01-01', provider: 'test' },
      { assetId: 'BTC', day: '2026-01-11', chf: 100, sourceDay: '2026-01-01', provider: 'test' },
    ]);
  });

  it('carries the Friday ECB rate over a weekend (recorded Frankfurter data)', async () => {
    const db = memoryDb();
    const { http } = fakeHttp(() => jsonResponse(fixture('frankfurter-usd-chf.json')));
    const service = createPriceService({ db, http, config: testConfig('2026-11-21T06:00:00Z'), log: silentLog });
    addEntry(db, fiat('USD'), '2026-11-17');
    await service.refresh('daily');
    const weekend = getDailyPrices(db, { assetIds: ['USD'], from: '2026-11-13', to: '2026-11-16' });
    expect(weekend.map((row) => [row.day, row.chf, row.sourceDay])).toEqual([
      ['2026-11-13', 0.8384, '2026-11-13'],
      ['2026-11-14', 0.8384, '2026-11-13'],
      ['2026-11-15', 0.8384, '2026-11-13'],
      ['2026-11-16', 0.8393, '2026-11-16'],
    ]);
  });
});

describe('USD display prices from fetched data', () => {
  it('divides the stored CHF price by the USD rate of the day, weekends carried forward', () => {
    const db = memoryDb();
    addEntry(db, binanceCoin('BTC'), '2026-11-13');
    observe(db, 'USD', '2026-11-13', 0.8384); // Friday
    observe(db, 'USD', '2026-11-16', 0.8393); // Monday
    observe(db, 'BTC', '2026-11-13', 70_000);
    observe(db, 'BTC', '2026-11-14', 71_000); // Saturday: the Friday rate applies
    const usd = pricesInCurrency(listDailyPrices(db), 'USD', '2026-11-16');
    const price = (assetId: string, day: string) => usd.find((row) => row.assetId === assetId && row.day === day)?.price;
    expect(price('BTC', '2026-11-13')).toBe(70_000 / 0.8384);
    expect(price('BTC', '2026-11-14')).toBe(71_000 / 0.8384);
    // BTC has no observation on Monday: the Saturday CHF price at the Monday rate.
    expect(price('BTC', '2026-11-16')).toBe(71_000 / 0.8393);
    expect(price('CHF', '2026-11-14')).toBe(1 / 0.8384);
  });

  it('works on the days the service filled (no day missing for the engine)', async () => {
    const { db, service } = setup([[binanceCoin('BTC'), '2026-11-02']]);
    await service.refresh('daily');
    const usd = pricesInCurrency(listDailyPrices(db), 'USD', '2026-11-20');
    expect(usd.filter((row) => row.assetId === 'BTC').map((row) => row.day)).toEqual(dayRange('2026-11-02', '2026-11-20'));
  });
});

describe('market history before the first entry', () => {
  const HISTORY_FROM = '2025-06-01';

  function historySetup(options: ExchangeOptions = {}, key: string | null = 'test-key') {
    const { db, config } = setup(
      [
        [binanceCoin('BTC'), '2026-11-10'],
        [fiat('EUR'), '2026-11-12'],
      ],
      { key },
    );
    const { http, calls } = fakeHttp(exchanges(options));
    const service = createPriceService({ db, http, config: { ...config, priceHistoryFrom: HISTORY_FROM }, log: silentLog });
    const hostCalls = (host: string) => calls.filter((call) => call.url.host === host).length;
    return { db, service, calls, hostCalls };
  }

  it('fetches crypto and the USD rate from the history day once, from the exchanges and the ECB only', async () => {
    const { db, service, calls, hostCalls } = historySetup();
    await service.refresh('daily');
    const btc = rowsOf(db, 'BTC');
    expect(btc.map((row) => row.day)).toEqual(dayRange(HISTORY_FROM, '2026-11-20'));
    // The history comes from Binance; CoinGecko is asked once, for the days from the first entry on.

    expect(hostCalls('api.coingecko.com')).toBe(1);
    expect(rowsOf(db, 'USD')[0]!.day).toBe('2025-05-26'); // a week before the history day (the 25th is a Sunday)
    expect(rowsOf(db, 'EUR')[0]!.day).toBe('2026-11-05');
    // The coverage stays the days the whole chain was asked for; the history is marked apart.
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2026-11-10', to: '2026-11-20' });
    expect(getPriceHistory(db, 'BTC')).toBe(`${HISTORY_FROM}|binance-usd`);

    // Fetched once: a second run asks for nothing.
    const before = calls.length;
    await service.refresh('daily');
    expect(calls.length).toBe(before);

    // The history rows are marked; the valuation reads BTC from its first entry on and the USD rate from a week before
    // it: what it read before.
    expect(new Set(btc.filter((row) => row.day < '2026-11-10').map((row) => row.provider))).toEqual(new Set(['binance-usd:history']));
    const valued = listDailyPrices(db, { history: false });
    expect(valued.filter((row) => row.assetId === 'BTC')[0]!.day).toBe('2026-11-10');
    expect(valued.filter((row) => row.assetId === 'USD')[0]!.day).toBe('2026-11-03');
  });

  it('keeps the days the valuation needs when the history fails, and asks only for the history again', async () => {
    const { db, service, hostCalls } = historySetup({ binanceDownBefore: '2026-11-01' });
    await service.refresh('daily');
    // The days from the first entry on are complete and covered; the history is not.
    expect(rowsOf(db, 'BTC')[0]!.day).toBe('2026-11-10');
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2026-11-10', to: '2026-11-20' });
    const coingecko = hostCalls('api.coingecko.com');
    const binance = hostCalls('api.binance.com');
    await service.refresh('daily');
    // The next run asks Binance for the history again, CoinGecko not at all.
    expect(hostCalls('api.binance.com')).toBeGreaterThan(binance);
    expect(hostCalls('api.coingecko.com')).toBe(coingecko);
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2026-11-10', to: '2026-11-20' });
    expect(getPriceHistory(db, 'BTC')).toBeNull();
  });

  it('fetches the history of a coin first bought today, and leaves a coin no exchange prices for later', async () => {
    const { db, config } = setup([
      [binanceCoin('BTC'), '2026-11-21'],
      [registryCoin('ETH'), '2026-11-10'],
    ]);
    const { http, calls } = fakeHttp(exchanges({}));
    const service = createPriceService({ db, http, config: { ...config, priceHistoryFrom: HISTORY_FROM }, log: silentLog });
    await service.refresh('daily');
    // BTC: no closed day since its first entry yet, its history up to yesterday is there.
    expect(rowsOf(db, 'BTC').at(-1)).toMatchObject({ day: '2026-11-20', provider: 'binance-usd:history' });
    expect(getPriceHistory(db, 'BTC')).toBe(`${HISTORY_FROM}|binance-usd`);
    // ETH (CoinGecko only): no history and no marker, so a pair found later still fetches it.
    expect(rowsOf(db, 'ETH')[0]!.day).toBe('2026-11-10');
    expect(getPriceHistory(db, 'ETH')).toBeNull();
    expect(calls.filter((call) => call.url.searchParams.get('symbol') === 'ETHUSDT')).toHaveLength(0);
  });

  it('reports the needed days before it asks for the history, which changes no engine number', async () => {
    const { db, service, calls } = historySetup();
    const engineTables = () => {
      recomputeAll(db, '2026-11-21');
      return ['daily_position', 'daily_flow', 'realized_event'].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1, 2, 3, 4`).all());
    };
    let needed: { calls: number; history: number; tables: unknown[][] } | undefined;
    await service.refresh('daily', () => {
      needed = { calls: calls.length, history: listDailyPrices(db, { history: true }).length, tables: engineTables() };
    });
    expect(needed!.history).toBe(0);
    expect(needed!.tables[0]!.length).toBeGreaterThan(0);
    expect(calls.length).toBeGreaterThan(needed!.calls);
    expect(listDailyPrices(db, { history: true }).length).toBeGreaterThan(0);
    expect(engineTables()).toEqual(needed!.tables);
  });

  it('loads no history while the USD rate of the needed days is missing', async () => {
    const { db, service } = historySetup({ frankfurterDownFrom: '2026-01-01' });
    let needed = 0;
    await service.refresh('daily', () => needed++);
    expect(needed).toBe(1);
    expect(listDailyPrices(db, { history: true })).toEqual([]);
    expect([getPriceHistory(db, 'USD'), getPriceHistory(db, 'BTC')]).toEqual([null, null]);
  });

  it('drops the history of a price source that changed while it was loading', async () => {
    const { db, service, calls } = historySetup();
    await service.refresh('daily', () => {
      // Settings, right after the numbers are there: the history below was asked for with the old source.
      queueMicrotask(() => setAssetSettings(db, 'BTC', { priceRef: { coingeckoId: 'other-coin' } }));
    });
    expect(calls.some((call) => call.url.pathname === '/api/v3/klines')).toBe(true);
    expect(listDailyPrices(db, { assetIds: ['BTC'], history: true })).toEqual([]);
    expect(getPriceHistory(db, 'BTC')).toBeNull();
  });

  it('never takes the rate of today from the history, and lets a better provider replace a history day', async () => {
    // Without a CoinGecko key the current BTC price is the Binance ticker times the current USD rate.
    const options: ExchangeOptions = {};
    const { db, service } = historySetup(options, null);
    await service.refresh('daily');
    // Only history rows of USD left (as if the daily rates were lost) and the ECB down: no current rate from them.
    db.prepare("DELETE FROM price_daily WHERE asset_id = 'USD' AND provider NOT LIKE '%:history'").run();
    db.prepare("DELETE FROM price_latest WHERE asset_id = 'USD'").run();
    options.frankfurterDown = true;
    await service.refresh('latest');
    options.frankfurterDown = false;
    expect(listLatestPrices(db).find((price) => price.assetId === 'BTC')).toBeUndefined();

    // A day only a fallback had: Binance replaces it when the history is asked again (a new provider set).
    upsertDailyPrices(db, [{ assetId: 'BTC', day: '2025-07-01', chf: 1, provider: 'kraken-usd:history' }]);
    db.prepare("DELETE FROM setting WHERE key = 'price_history:BTC'").run();
    await service.refresh('daily');
    expect(rowsOf(db, 'BTC').find((row) => row.day === '2025-07-01')).toMatchObject({ provider: 'binance-usd:history' });
  });

  it('keeps a recent day of an older entry open while only the history has a price for it', async () => {
    const options: ExchangeOptions = {};
    const { db, config } = setup([[binanceCoin('BTC'), '2026-11-20']], { key: null });
    const service = createPriceService({ db, http: fakeHttp(exchanges(options)).http, config: { ...config, priceHistoryFrom: HISTORY_FROM }, log: silentLog });
    await service.refresh('daily');
    expect(rowsOf(db, 'BTC').find((row) => row.day === '2026-11-19')?.provider).toBe('binance-usd:history');
    // An entry of the 19th arrives while Binance has no candle for that day yet: the day stays open.
    addEntry(db, binanceCoin('BTC'), '2026-11-19');
    options.binanceSkip = '2026-11-19';
    await service.refresh('daily');
    options.binanceSkip = undefined;
    await service.refresh('daily');
    expect(rowsOf(db, 'BTC').find((row) => row.day === '2026-11-19')?.provider).toBe('binance-usd');
  });

  it('prices an older entry that arrives after the history from the whole chain', async () => {
    const { db, service } = historySetup();
    await service.refresh('daily');
    expect(rowsOf(db, 'BTC').find((row) => row.day === '2026-11-05')?.provider).toBe('binance-usd:history');
    addEntry(db, binanceCoin('BTC'), '2026-11-05');
    await service.refresh('daily');
    // CoinGecko comes first in the chain for the last 365 days: it replaces the history's exchange close.
    expect(rowsOf(db, 'BTC').find((row) => row.day === '2026-11-05')?.provider).toBe('coingecko');
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2026-11-05', to: '2026-11-20' });
  });
});

describe('a price that cannot be right', () => {
  it.each([
    ['a day at 1000 times', [10, 10_000, 11, 12], [1]],
    ['a day in pence', [10, 0.1, 10.5], [1]],
    ['two such days', [10, 1000, 11, 0.01, 12], [1, 3]],
    ['a crash that stays', [10, 0.01, 0.009, 0.01], []],
    ['a big day', [10, 100, 12], []],
  ])('is told from a real one: %s', (_name, prices, spikes) => {
    const days = prices.map((chf, index) => ({ day: `2026-11-1${index}`, chf }));
    expect([...spikeDays(days, '2026-11-20')]).toEqual(spikes.map((index) => `2026-11-1${index}`));
  });

  it('is left out of the days, and waits a day at the end', async () => {
    const db = memoryDb();
    addEntry(db, coin('ABC', { coingeckoId: 'abc-coin' }), '2026-11-17');
    const daily: Record<string, number> = { '2026-11-17': 10, '2026-11-18': 9999, '2026-11-19': 11, '2026-11-20': 9999 };
    const provider: PriceProvider = { name: 'test', supports: (asset) => asset.id === 'ABC', daily: async (_asset, from, to) => Object.entries(daily).filter(([day]) => day >= from && day <= to).map(([day, chf]) => ({ day, chf })) };
    const { service, warnings } = serviceWith(db, [provider]);
    await service.refresh('daily');
    expect(rowsOf(db, 'ABC').map((row) => [row.day, row.chf])).toEqual([['2026-11-17', 10], ['2026-11-19', 11]]);
    expect(warnings).toContain('Prices left out: they jump and come back');
    // The source puts it right, and the day is asked for again.
    daily['2026-11-20'] = 12;
    await service.refresh('daily');
    expect(rowsOf(db, 'ABC').at(-1)).toMatchObject({ day: '2026-11-20', chf: 12 });
  });

  it('is no current price until the next quote says the same', async () => {
    const db = memoryDb();
    addEntry(db, coin('ABC', { coingeckoId: 'abc-coin' }), '2026-11-17');
    upsertDailyPrices(db, [{ assetId: 'ABC', day: '2026-11-20', chf: 10, provider: 'test' }]);
    let quote = 10_000;
    const { service } = serviceWith(db, [{ name: 'test', supports: (asset) => asset.id === 'ABC', daily: async () => [], latest: async () => new Map([['ABC', quote]]) }]);
    const latest = async () => {
      await service.refresh('latest');
      return listLatestPrices(db).find((price) => price.assetId === 'ABC')?.chf;
    };
    expect(await latest()).toBeUndefined();
    quote = 10.5;
    expect(await latest()).toBe(10.5);
    quote = 0.01;
    expect(await latest()).toBe(10.5);
    expect(await latest()).toBe(0.01);
  });
});

it('keeps the last price of a fund that was closed, and only looks for the newest days again', async () => {
  const db = memoryDb();
  const fund: Asset = { id: 'ISIN:CH0001234567', symbol: 'Muster', name: 'Muster Fonds', kind: 'fund', decimals: 3, priceRef: null, hidden: false };
  addEntry(db, fund, '2026-10-01', 'raiffeisen');
  const asked: string[] = [];
  // Its last price is of 30 October.
  const daily: PriceProvider['daily'] = async (_asset, from, to) => {
    asked.push(from);
    return dayRange(from, to).filter((day) => day <= '2026-10-30' && !isWeekend(day)).map((day) => ({ day, chf: 100 }));
  };
  const { service } = serviceWith(db, [{ name: 'yahoo', supports: (asset) => asset.id === fund.id, daily }]);
  await service.refresh('daily');
  await service.refresh('daily');
  expect(asked).toEqual(['2026-09-24', '2026-11-16']);
  expect(getDailyPrices(db, { assetIds: [fund.id], from: '2026-11-20', to: '2026-11-20' })).toMatchObject([{ chf: 100, sourceDay: '2026-10-30' }]);
});

// A price host that gives no answer at all is asked for two assets per run. The oracle is the same host answering HTTP 500: then
// every asset asks it, and what is stored must be the same, during the outage and after it.
import { describe, expect, it } from 'vitest';
import { DAY_MS, dayRange, type Asset, type Market } from '@wealthview/shared';
import { setAssetSettings } from '../db/repo/assets';
import { getPriceCoverage, listDailyPrices } from '../db/repo/prices';
import { createPriceService } from './index';
import { addEntry, binanceCoin, coin, fakeHttp, fiat, jsonResponse, memoryDb, silentLog, testConfig } from './testSupport';
import { dayOf } from './util';

const HOSTS = ['api.frankfurter.dev', 'api.coingecko.com', 'api.binance.com', 'api.kraken.com', 'revx.revolut.com'] as const;
type Host = (typeof HOSTS)[number];
const DAY_ONE = '2026-11-18T06:00:00Z';
const DAY_TWO = '2026-11-20T06:00:00Z';

const pair = (venue: Market['venue'], id: string): Market =>
  ({ binance: { venue, symbol: `${id}USDT`, quote: 'USDT' }, kraken: { venue, symbol: `${id}USD`, quote: 'USD' }, revolutx: { venue, symbol: `${id}-USD`, quote: 'USD' } })[venue];

/** Coins with every kind of chain: CoinGecko first, a fallback behind each exchange, one exchange only. */
const ASSETS: Asset[] = [
  fiat('EUR'),
  fiat('GBP'),
  binanceCoin('BTC'),
  binanceCoin('ETH'),
  coin('AAA', null, [pair('binance', 'AAA'), pair('kraken', 'AAA')]),
  coin('BBB', null, [pair('binance', 'BBB'), pair('kraken', 'BBB'), pair('revolutx', 'BBB')]),
  coin('CCC', null, [pair('kraken', 'CCC'), pair('revolutx', 'CCC')]),
  coin('DDD', null, [pair('kraken', 'DDD')]),
  coin('EEE', null, [pair('revolutx', 'EEE')]),
  coin('FFF', null, [pair('revolutx', 'FFF')]),
  coin('GGG', null, [pair('binance', 'GGG')]),
];

/** A price that differs per host, asset and day, so a row from the wrong place shows. */
const priceOf = (host: Host, name: string, time: number) => 10 + HOSTS.indexOf(host) * 100 + name.charCodeAt(0) + (time / DAY_MS) * 0.001;

function answer(url: URL, now: number): Response {
  const host = url.host as Host;
  const query = url.searchParams;
  const daysOf = (from: number, to: number) => {
    const times: number[] = [];
    for (let time = Math.ceil(from / DAY_MS) * DAY_MS; time <= Math.min(to, now); time += DAY_MS) times.push(time);
    return times;
  };
  if (host === 'api.frankfurter.dev') {
    const rate = (base: string, day: string) => priceOf(host, base, Date.parse(day)) / 100;
    if (url.pathname.startsWith('/v2/rate/')) return jsonResponse({ date: dayOf(new Date(now - DAY_MS)), rate: rate(url.pathname.split('/')[3]!, dayOf(new Date(now))) });
    const days = dayRange(query.get('from')!, query.get('to')!).filter((day) => ![0, 6].includes(new Date(day).getUTCDay()));
    return jsonResponse(days.map((date) => ({ date, rate: rate(query.get('base')!, date) })));
  }
  if (host === 'api.coingecko.com') {
    if (url.pathname.endsWith('/simple/price')) return jsonResponse(Object.fromEntries(query.get('ids')!.split(',').map((id) => [id, { chf: priceOf(host, id, now) }])));
    return jsonResponse({ prices: daysOf(Number(query.get('from')) * 1000, Number(query.get('to')) * 1000).map((time) => [time, priceOf(host, url.pathname.split('/')[4]!, time)]) });
  }
  if (host === 'api.binance.com') {
    if (url.pathname.endsWith('/ticker/price')) return jsonResponse(ASSETS.map(({ id }) => ({ symbol: `${id}USDT`, price: String(priceOf(host, id, now)) })));
    const times = daysOf(Number(query.get('startTime')), Number(query.get('endTime'))).slice(0, 1000);
    return jsonResponse(times.map((time) => [time, '1', '1', '1', String(priceOf(host, query.get('symbol')!, time)), '1', time + DAY_MS - 1]));
  }
  if (host === 'api.kraken.com') {
    const pairs = query.get('pair')!.split(',');
    if (url.pathname.endsWith('/Ticker')) return jsonResponse({ error: [], result: Object.fromEntries(pairs.map((name) => [name, { c: [String(priceOf(host, name, now)), '1'] }])) });
    return jsonResponse({ error: [], result: { [pairs[0]!]: daysOf(now - 720 * DAY_MS, now).map((time) => [time / 1000, '1', '1', '1', String(priceOf(host, pairs[0]!, time))]) } });
  }
  if (url.pathname.endsWith('/tickers')) return jsonResponse({ data: ASSETS.map(({ id }) => ({ symbol: `${id}/USD`, last_price: String(priceOf(host, id, now)) })) });
  return jsonResponse({ data: daysOf(Number(query.get('since')), Number(query.get('until'))).map((start) => ({ start, close: String(priceOf(host, url.pathname, start)) })) });
}

function world(assets = ASSETS) {
  const db = memoryDb();
  // Held from different days on, the last one older than what CoinGecko serves.
  assets.forEach((asset, index) => addEntry(db, asset, asset.id === 'ETH' ? '2025-09-01' : `2026-11-${String(2 + (index % 15)).padStart(2, '0')}`));
  const state = { now: DAY_ONE, down: null as Host | null, how: 'silent' as 'silent' | 'error', only: null as ((url: URL) => boolean) | null };
  const { http, calls } = fakeHttp((url) => {
    if (url.host === state.down && (!state.only || state.only(url))) {
      if (state.how === 'error') return jsonResponse({}, 500);
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError');
    }
    return answer(url, Date.parse(state.now));
  });
  const warnings: string[] = [];
  const service = createPriceService({
    db,
    http,
    config: { ...testConfig(DAY_ONE), priceHistoryFrom: '2025-06-01', now: () => new Date(state.now) },
    log: { ...silentLog, warn: (message) => void warnings.push(message) },
  });
  /** Everything the price service stores: rows, quotes, coverage, history marks and mappings. */
  const stored = () => ({
    daily: db.prepare('SELECT * FROM price_daily ORDER BY asset_id, day').all(),
    latest: db.prepare('SELECT * FROM price_latest ORDER BY asset_id').all(),
    settings: db.prepare("SELECT * FROM setting WHERE key LIKE 'price%' ORDER BY key").all(),
  });
  const callsTo = (host: Host) => calls.filter((call) => call.url.host === host).length;
  const outageLogs = () => warnings.filter((message) => message.includes('is not responding'));
  return { db, service, state, calls, stored, callsTo, outageLogs };
}

describe('a price host that does not answer', () => {
  for (const host of HOSTS) {
    for (const first of [true, false]) {
      it(`${host}, ${first ? 'first run' : 'a day top-up'}: asked for two assets, the same rows as an outage every asset runs into, complete after it`, async () => {
        const worlds = { silent: world(), error: world(), healthy: world() };
        if (!first) for (const { service, state } of Object.values(worlds)) {
          await service.refresh('all');
          state.now = DAY_TWO;
        }
        for (const how of ['silent', 'error'] as const) Object.assign(worlds[how].state, { down: host, how });
        for (const kind of ['daily', 'latest'] as const) {
          const before = worlds.silent.callsTo(host);
          await worlds.silent.service.refresh(kind);
          // Two assets with six tries each (the ECB: also USD, which the coins need); the latest quotes are one request (the
          // ECB: one per currency).
          expect(worlds.silent.callsTo(host) - before).toBe(host === 'api.frankfurter.dev' ? 18 : kind === 'daily' ? 12 : 6);
          await worlds.error.service.refresh(kind);
          await worlds.healthy.service.refresh(kind);
          expect(worlds.silent.stored()).toEqual(worlds.error.stored());
          expect(worlds.silent.stored()).not.toEqual(worlds.healthy.stored());
        }
        expect(worlds.error.callsTo(host)).toBeGreaterThanOrEqual(worlds.silent.callsTo(host));
        worlds.silent.state.down = worlds.error.state.down = null;
        for (const kind of ['daily', 'latest'] as const) for (const { service } of Object.values(worlds)) await service.refresh(kind);
        expect(worlds.silent.stored()).toEqual(worlds.error.stored());
        expect(worlds.silent.stored()).toEqual(worlds.healthy.stored());
      });
    }
  }

  it('is skipped for the latest quotes of the same run too, and only it', async () => {
    const { service, state, callsTo, calls } = world();
    state.down = 'api.binance.com';
    await service.refresh('all');
    expect(callsTo('api.binance.com')).toBe(12);
    expect(calls.some((call) => call.url.pathname.endsWith('/Ticker'))).toBe(true);
    expect(calls.some((call) => call.url.pathname.endsWith('/tickers'))).toBe(true);
    expect(calls.some((call) => call.url.pathname.endsWith('/simple/price'))).toBe(true);
  });

  it('is logged once in every run, so a later outage shows again', async () => {
    const { service, state, outageLogs } = world();
    state.down = 'api.kraken.com';
    await service.refresh('all');
    expect(outageLogs()).toEqual(['Price provider kraken-usd is not responding, skipped until the next refresh']);
    state.down = null;
    await service.refresh('all');
    expect(outageLogs()).toHaveLength(1);
    state.now = DAY_TWO;
    state.down = 'api.kraken.com';
    await service.refresh('all');
    expect(outageLogs()).toHaveLength(2);
  });

  it('falls silent in the middle of a run: the assets before it are settled, the others stay open and are complete at the next run', async () => {
    const { db, service, state, stored } = world();
    const healthy = world();
    state.down = 'api.binance.com';
    state.only = (url) => url.searchParams.get('symbol') !== 'AAAUSDT';
    await service.refresh('daily');
    expect(getPriceCoverage(db, 'AAA')).not.toBeNull();
    expect(getPriceCoverage(db, 'BBB')).toBeNull();
    expect(listDailyPrices(db, { assetIds: ['BBB'], history: false }).every((row) => row.provider === 'kraken-usd')).toBe(true);
    state.down = null;
    await service.refresh('daily');
    await healthy.service.refresh('daily');
    expect(stored()).toEqual(healthy.stored());
  });

  it('answers for all coins but one that always hangs: the others get the same rows as ever, in every run', async () => {
    // First, in the middle and last in the chain's order; also two that hang with an answered one between them.
    for (const hanging of [['AAAUSDT'], ['BBBUSDT'], ['GGGUSDT'], ['AAAUSDT', 'GGGUSDT']]) {
      const { db, service, state, stored, outageLogs } = world();
      const healthy = world();
      state.down = 'api.binance.com';
      state.only = (url) => hanging.includes(url.searchParams.get('symbol') ?? '');
      const others = (rows: ReturnType<typeof stored>) => rows.daily.filter((row) => !hanging.includes(`${(row as { asset_id: string }).asset_id}USDT`));
      for (const day of [DAY_ONE, DAY_TWO]) {
        state.now = healthy.state.now = day;
        await service.refresh('daily');
        await healthy.service.refresh('daily');
        expect(others(stored())).toEqual(others(healthy.stored()));
        for (const id of ['AAA', 'BBB', 'GGG'].filter((name) => !hanging.includes(`${name}USDT`))) expect(getPriceCoverage(db, id)).toEqual(getPriceCoverage(healthy.db, id));
      }
      // Two that hang may ask one after the other once the history of the rest is there: nobody else is left to ask then.
      if (hanging.length === 1) expect(outageLogs()).toEqual([]);
    }
  });

  it('two coins with the same hanging conversion rate: the host answers in between, so the others keep their prices', async () => {
    const viaBtc = (id: string): Market => ({ venue: 'binance', symbol: `${id}BTC`, quote: 'BTC' });
    const assets = [fiat('EUR'), coin('AAA', null, [viaBtc('AAA')]), coin('BBB', null, [viaBtc('BBB')]), coin('CCC', null, [pair('binance', 'CCC')])];
    const { db, service, state, outageLogs } = world(assets);
    const healthy = world(assets);
    state.down = 'api.binance.com';
    state.only = (url) => url.searchParams.get('symbol') === 'BTCUSDT';
    for (const day of [DAY_ONE, DAY_TWO]) {
      state.now = healthy.state.now = day;
      await service.refresh('daily');
      await healthy.service.refresh('daily');
      expect(listDailyPrices(db, { assetIds: ['CCC'] }).length).toBeGreaterThan(0);
      expect(listDailyPrices(db, { assetIds: ['CCC'] })).toEqual(listDailyPrices(healthy.db, { assetIds: ['CCC'] }));
    }
    expect(outageLogs()).toEqual([]);
  });

  it('one coin with two stretches of missing days that both hang counts once', async () => {
    const assets = ['AAA', 'BBB'].map((id) => coin(id, null, [pair('binance', id)]));
    const { db, service, state, outageLogs } = world([fiat('EUR'), ...assets]);
    for (const asset of assets) addEntry(db, asset, '2026-11-10');
    await service.refresh('daily');
    addEntry(db, assets[0]!, '2026-11-01');
    state.now = DAY_TWO;
    state.down = 'api.binance.com';
    state.only = (url) => url.searchParams.get('symbol') === 'AAAUSDT';
    await service.refresh('daily');
    expect(outageLogs()).toEqual([]);
    expect(listDailyPrices(db, { assetIds: ['BBB'] }).at(-1)!.day).toBe('2026-11-19');
  });

  it('is noticed too when each coin also has days the provider answers without asking its host', async () => {
    const assets = Array.from({ length: 6 }, (_, index) => coin(`C${index}`, { coingeckoId: `coin-${index}` }));
    const { db, service, state, callsTo } = world(assets);
    for (const asset of assets) addEntry(db, asset, '2025-11-19');
    await service.refresh('daily');
    // An older entry of each coin: days beyond what CoinGecko serves, and the newest day.
    for (const asset of assets) addEntry(db, asset, '2025-09-01');
    state.now = DAY_TWO;
    state.down = 'api.coingecko.com';
    const before = callsTo('api.coingecko.com');
    await service.refresh('daily');
    expect(callsTo('api.coingecko.com') - before).toBe(12);
  });

  it('is asked for every coin while it answers one of them with an error in between', async () => {
    const assets = ['AAA', 'BBB', 'CCC', 'DDD'].map((id) => coin(id, null, [pair('kraken', id)]));
    const { db, http, asked } = (() => {
      const names: string[] = [];
      const fake = fakeHttp((url) => {
        if (url.host !== 'api.kraken.com') return answer(url, Date.parse(DAY_ONE));
        const name = url.searchParams.get('pair')!;
        if (names.at(-1) !== name) names.push(name);
        if (name === 'BBBUSD') return jsonResponse({}, 404);
        throw new TypeError('fetch failed');
      });
      return { db: memoryDb(), http: fake.http, asked: names };
    })();
    for (const asset of assets) addEntry(db, asset, '2026-11-10');
    const service = createPriceService({ db, http, config: testConfig(DAY_ONE), log: silentLog });
    await service.refresh('daily');
    expect(asked).toEqual(['AAAUSD', 'BBBUSD', 'CCCUSD', 'DDDUSD']);
  });

  it('recovers within the run, after two coins: the others wait for the next run, with their fallback price and open days', async () => {
    const { db, service, state, stored } = world();
    const healthy = world();
    state.down = 'api.binance.com';
    state.only = (url) => ['AAAUSDT', 'BBBUSDT'].includes(url.searchParams.get('symbol') ?? '');
    await service.refresh('daily');
    expect(listDailyPrices(db, { assetIds: ['BBB'], history: false })[0]!.provider).toBe('kraken-usd');
    expect(listDailyPrices(db, { assetIds: ['GGG'] })).toEqual([]);
    expect(getPriceCoverage(db, 'GGG')).toBeNull();
    state.down = null;
    await service.refresh('daily');
    await healthy.service.refresh('daily');
    expect(stored()).toEqual(healthy.stored());
  });

  it('a short outage that hits the first currencies does not cost the USD rate, nor the coins that need it', async () => {
    const held = [fiat('EUR'), fiat('GBP'), fiat('USD'), binanceCoin('BTC'), binanceCoin('ETH')];
    const { db, service, state } = world(held);
    const healthy = world(held);
    state.down = 'api.frankfurter.dev';
    // Back once the host is asked for USD.
    state.only = (url) => ['EUR', 'GBP'].includes(url.searchParams.get('base') ?? '');
    await service.refresh('daily');
    for (const id of ['USD', 'BTC', 'ETH']) expect(getPriceCoverage(db, id)?.to, id).toBe('2026-11-17');
    expect(listDailyPrices(db, { assetIds: ['BTC'], history: false }).at(-1)!.day).toBe('2026-11-17');
    // Also the market history before the first entry, for the price chart.
    await healthy.service.refresh('daily');
    for (const id of ['USD', 'BTC']) expect(listDailyPrices(db, { assetIds: [id] }), id).toEqual(listDailyPrices(healthy.db, { assetIds: [id] }));
  });

  it('keeps the prices of the old source while the new one is silent', async () => {
    const { db, service, state } = world();
    await service.refresh('daily');
    const before = listDailyPrices(db, { assetIds: ['GGG'] });
    setAssetSettings(db, 'GGG', { priceRef: { coingeckoId: 'other-coin' } });
    state.down = 'api.coingecko.com';
    await service.refresh('daily');
    expect(listDailyPrices(db, { assetIds: ['GGG'] })).toEqual(before);
    state.down = null;
    await service.refresh('daily');
    expect(listDailyPrices(db, { assetIds: ['GGG'], history: false }).every((row) => row.provider === 'coingecko')).toBe(true);
  });

  it('costs the same few requests with many coins', async () => {
    const { service, state, callsTo } = world(Array.from({ length: 200 }, (_, index) => coin(`C${index}`, null, [pair('binance', `C${index}`)])));
    state.down = 'api.binance.com';
    await service.refresh('all');
    expect(callsTo('api.binance.com')).toBe(12);
  });
});

// Binance refuses whole countries (HTTP 451, also 403): the next exchange prices the coins, quietly and for good.
import { describe, expect, it } from 'vitest';
import { DAY_MS } from '@wealthview/shared';
import { getAsset } from '../db/repo/assets';
import { getPriceCoverage, listDailyPrices, listLatestPrices } from '../db/repo/prices';
import { createPriceService } from './index';
import { addEntry, coin, fakeHttp, jsonResponse, memoryDb, silentLog, testConfig } from './testSupport';

const day = (time: number) => new Date(time).toISOString().slice(0, 10);
function world(status: number) {
  return fakeHttp((url) => {
    if (url.host === 'api.binance.com') return jsonResponse({ code: 0, msg: 'Service unavailable from a restricted location' }, status);
    if (url.host === 'api.frankfurter.dev') {
      if (url.pathname.includes('/rate/')) return jsonResponse({ date: '2026-11-20', rate: 0.8 });
      const rates = [];
      for (let time = Date.parse(url.searchParams.get('from')!); time <= Date.parse(url.searchParams.get('to')!); time += DAY_MS) if (![0, 6].includes(new Date(time).getUTCDay())) rates.push({ date: day(time), rate: 0.8 });
      return jsonResponse(rates);
    }
    if (url.pathname === '/0/public/AssetPairs') return jsonResponse({ error: [], result: url.search ? {} : { SUIUSD: { base: 'SUI', quote: 'ZUSD', status: 'online' }, XXBTZUSD: { base: 'XXBT', quote: 'ZUSD', status: 'online' } } });
    if (url.pathname === '/0/public/Ticker') return jsonResponse({ error: [], result: Object.fromEntries(url.searchParams.get('pair')!.split(',').map((pair) => [pair, { c: ['2', '1'] }])) });
    if (url.pathname === '/0/public/OHLC') {
      const candles = [];
      for (let time = Date.parse('2026-11-01'); time < Date.parse('2026-11-22'); time += DAY_MS) candles.push([time / 1000, '2', '2', '2', '2', '2', '1', 1]);
      return jsonResponse({ error: [], result: { [url.searchParams.get('pair')!]: candles } });
    }
    if (url.pathname.endsWith('/configuration/pairs')) return jsonResponse({});
    return jsonResponse({}, 500);
  });
}

describe.each([451, 403])('Binance answering %s', (status) => {
  it('leaves the coins of a wallet to Kraken', async () => {
    const db = memoryDb();
    for (const id of ['SUI', 'BTC']) addEntry(db, coin(id, null), '2026-11-10', 'onekey');
    const { http, calls } = world(status);
    const service = (now: string) => createPriceService({ db, http, config: testConfig(now, null), log: silentLog });
    await service('2026-11-21T06:00:00Z').refresh('all');
    for (const id of ['SUI', 'BTC']) {
      expect(getAsset(db, id)!.autoPrice?.ref?.markets?.map((market) => market.venue), id).toEqual(['kraken']);
      expect(listDailyPrices(db, { assetIds: [id] }).at(-1), id).toMatchObject({ day: '2026-11-20', chf: 1.6, provider: 'kraken-usd' });
      expect(listLatestPrices(db).find((price) => price.assetId === id), id).toMatchObject({ chf: 1.6 });
      expect(getPriceCoverage(db, id)?.to, id).toBe('2026-11-20');
    }
    // It is not asked with every refresh.
    const asked = () => calls.filter((call) => call.url.host === 'api.binance.com').length;
    const before = asked();
    await service('2026-11-21T06:15:00Z').refresh('all');
    expect(asked() - before).toBeLessThanOrEqual(1);
  });
});

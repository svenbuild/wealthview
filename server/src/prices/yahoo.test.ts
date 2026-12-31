// Fund prices by ISIN. Invented fund.
import { describe, expect, it } from 'vitest';
import type { Asset } from '@wealthview/shared';
import { listDailyPrices } from '../db/repo/prices';
import { insertMissingAssets } from '../db/repo/assets';
import { upsertAccount } from '../db/repo/accounts';
import { upsertEntries } from '../db/repo/entries';
import { insertSource } from '../db/repo/sources';
import { priceSourceLabels, resolvePriceRef } from './assets';
import { createPriceService, staleAfterDays } from './index';
import { fakeHttp, jsonResponse, memoryDb, silentLog, testConfig } from './testSupport';
import { createHttp } from '../http/index';
import { createYahoo, createYahooProvider, setYahooOff, YAHOO_OFF, yahooSwitch } from './yahoo';

const FUND: Asset = { id: 'ISIN:CH0001234567', symbol: 'Muster', name: 'Muster Fonds', kind: 'fund', decimals: 3, priceRef: null, hidden: false };
const seconds = (time: string) => Date.parse(time) / 1000;

function yahoo(closes: [string, number | null][], currency = 'CHF') {
  return fakeHttp((url) => {
    if (url.pathname === '/v1/finance/search') return jsonResponse({ quotes: url.searchParams.get('q') === 'CH0001234567' ? [{ symbol: '0P0000.SW' }] : [] });
    if (!url.pathname.startsWith('/v8/finance/chart/0P0000.SW')) return jsonResponse({}, 404);
    return jsonResponse({ chart: { result: [{ meta: { currency, exchangeTimezoneName: 'Europe/Zurich' }, timestamp: closes.map(([time]) => seconds(time)), indicators: { quote: [{ close: closes.map(([, close]) => close) }] } }] } });
  });
}

describe('fund prices', () => {
  it('are the closes of each day of the exchange, in CHF', async () => {
    const { http, calls } = yahoo([['2026-05-03T22:00:00Z', 9.9], ['2026-05-04T22:00:00Z', 120.4500073242], ['2026-05-05T22:00:00Z', null], ['2026-05-06T22:00:00Z', 156]]);
    const provider = createYahooProvider(http);
    // 22:00 UTC is the start of the next day there.
    expect(await provider.daily(FUND, '2026-05-05', '2026-05-07')).toEqual([{ day: '2026-05-05', chf: 120.45 }, { day: '2026-05-07', chf: 156 }]);
    await provider.daily(FUND, '2026-05-05', '2026-05-07');
    // The symbol is looked up once.
    expect(calls.filter((call) => call.url.pathname.includes('search'))).toHaveLength(1);
    expect(calls[0]!.headers['User-Agent']).toBeTruthy();
  });

  it('land on their day in summer and in winter', async () => {
    // Midnight in Zurich: 22:00 UTC in summer, 23:00 in winter.
    const provider = createYahooProvider(yahoo([['2026-05-04T22:00:00Z', 1], ['2026-12-07T23:00:00Z', 2]]).http);
    expect((await provider.daily(FUND, '2026-01-01', '2026-12-31')).map((row) => row.day)).toEqual(['2026-05-05', '2026-12-08']);
  });

  it('are left out for an unknown fund', async () => {
    expect(await createYahooProvider(yahoo([]).http).daily({ ...FUND, id: 'ISIN:CH0000000000' }, '2026-05-01', '2026-05-07')).toEqual([]);
  });

  it('are converted at the rate of the day, on a holiday of the banks at the last one', async () => {
    const answer = (currency: string, closes: [string, number][]) => jsonResponse({ chart: { result: [{ meta: { currency, exchangeTimezoneName: 'UTC' }, timestamp: closes.map(([day]) => seconds(`${day}T12:00:00Z`)), indicators: { quote: [{ close: closes.map(([, close]) => close) }] } }] } });
    const { http, calls } = fakeHttp((url) => {
      if (url.pathname.endsWith('/search')) return jsonResponse({ quotes: [{ symbol: 'ABC.L', longname: 'Muster UCITS ETF' }] });
      if (url.pathname.endsWith('ABC.L')) return answer('GBp', [['2026-05-04', 1000], ['2026-05-05', 1100]]);
      return answer('CHF', [['2026-05-01', 1.1], ['2026-05-05', 1.2]]);
    });
    expect(await createYahooProvider(http).daily(FUND, '2026-05-04', '2026-05-05')).toEqual([{ day: '2026-05-04', chf: 11 }, { day: '2026-05-05', chf: 13.2 }]);
    expect(calls.at(-1)!.url.pathname).toContain('GBPCHF%3DX');
    expect(await createYahoo(http).prices('CH0001234567', 'EUR', '2026-05-04', '2026-05-05')).toHaveLength(2);
  });

  it('before a split are those of the shares of that day', async () => {
    const { http } = fakeHttp((url) =>
      url.pathname.endsWith('/search')
        ? jsonResponse({ quotes: [{ symbol: 'ABC' }] })
        : jsonResponse({ chart: { result: [{ meta: { currency: 'CHF', exchangeTimezoneName: 'UTC' }, timestamp: ['2026-05-04', '2026-05-05', '2026-05-06'].map((day) => seconds(`${day}T12:00:00Z`)), events: { splits: { 1: { date: seconds('2026-05-06T08:00:00Z'), numerator: 10, denominator: 1 } } }, indicators: { quote: [{ close: [10, 11, 12] }] } }] } }),
    );
    // Also when only the days before it are asked for.
    expect(await createYahooProvider(http).daily(FUND, '2026-05-04', '2026-05-05')).toEqual([{ day: '2026-05-04', chf: 100 }, { day: '2026-05-05', chf: 110 }]);
    expect((await createYahooProvider(http).daily(FUND, '2026-05-05', '2026-05-06')).map((row) => row.chf)).toEqual([110, 12]);
  });

  it.each([['GBp', 'GBP'], ['ZAc', 'ZAR'], ['ILA', 'ILS']])('in %s are a hundredth of the currency', async (small, currency) => {
    const { http, calls } = fakeHttp((url) => (url.pathname.endsWith('/search') ? jsonResponse({ quotes: [{ symbol: 'ABC' }] }) : jsonResponse({ chart: { result: [{ meta: { currency: url.pathname.includes('=X') || url.pathname.includes('%3DX') ? 'CHF' : small, exchangeTimezoneName: 'UTC' }, timestamp: [seconds('2026-05-04T12:00:00Z')], indicators: { quote: [{ close: [url.pathname.includes('ABC') ? 500 : 2] }] } }] } })));
    expect(await createYahooProvider(http).daily(FUND, '2026-05-04', '2026-05-04')).toEqual([{ day: '2026-05-04', chf: 10 }]);
    expect(calls.at(-1)!.url.pathname).toContain(`${currency}CHF`);
  });

  it('are put right where the source names the wrong currency, only while it does', async () => {
    const answer = (currency: string, closes: [string, number][]) => jsonResponse({ chart: { result: [{ meta: { currency, exchangeTimezoneName: 'UTC' }, timestamp: closes.map(([day]) => seconds(`${day}T12:00:00Z`)), indicators: { quote: [{ close: closes.map(([, close]) => close) }] } }] } });
    const prices = (before: number) => {
      const { http } = fakeHttp((url) => {
        if (url.pathname.endsWith('/search')) return jsonResponse({ quotes: [{ symbol: 'SP5C.PA', longname: 'x' }] });
        if (url.pathname.endsWith('SP5C.PA')) return answer('EUR', [['2026-06-26', before], ['2026-06-29', before], ['2026-06-30', 4.76]]);
        return url.pathname.includes('USDEUR') ? answer('EUR', [['2026-06-25', 0.88]]) : answer('CHF', [['2026-06-25', 0.92]]);
      });
      return createYahoo(http);
    };
    expect(await prices(5.4).prices('CH0001234567', 'EUR', '2026-06-26', '2026-06-30')).toEqual([{ day: '2026-06-26', price: 4.752 }, { day: '2026-06-29', price: 4.752 }, { day: '2026-06-30', price: 4.76 }]);
    // Also when only older days are asked for, and in francs.
    expect(await prices(5.4).prices('CH0001234567', 'CHF', '2026-06-26', '2026-06-26')).toEqual([{ day: '2026-06-26', price: 4.3718 }]);
    expect(await prices(4.75).prices('CH0001234567', 'EUR', '2026-06-29', '2026-06-30')).toEqual([{ day: '2026-06-29', price: 4.75 }, { day: '2026-06-30', price: 4.76 }]);
  });

  it('belong to funds only', () => {
    const provider = createYahooProvider(yahoo([]).http);
    expect(provider.supports(FUND)).toBe(true);
    expect(provider.supports({ ...FUND, id: 'BTC', kind: 'crypto' })).toBe(false);
    expect(resolvePriceRef(FUND)).toEqual({ isin: 'CH0001234567' });
    expect(priceSourceLabels(FUND, false)).toEqual(['Yahoo Finance CH0001234567']);
    expect([staleAfterDays(FUND), staleAfterDays({ ...FUND, kind: 'crypto' })]).toEqual([7, 3]);
  });

  it('are asked for once: a weekend without a price is no gap, a weekday stays open for some days', async () => {
    const db = memoryDb();
    insertSource(db, { id: 's', kind: 'raiffeisen', name: 'Bank', config: {}, secretEnc: null, enabled: true, syncIntervalMin: 15, createdAt: '2026-05-01T00:00:00Z' });
    insertMissingAssets(db, [FUND]);
    const account = upsertAccount(db, 's', { externalId: 'a', name: 'Fonds', type: 'bank', chain: null, historyComplete: true });
    upsertEntries(db, account.id, [{ accountExternalId: 'a', externalId: 'e', time: '2026-05-08T00:00:00.000Z', groupId: 'e', kind: 'deposit', asset: FUND.id, amount: '1', raw: null }]);
    // Friday the 8th has a price; Monday the 11th none yet.
    const closes: [string, number][] = [['2026-05-06T08:00:00Z', 98], ['2026-05-07T08:00:00Z', 99], ['2026-05-08T08:00:00Z', 100]];
    const { http, calls } = yahoo(closes);
    const refresh = (now: string) => createPriceService({ db, http, config: testConfig(now, null), log: silentLog, providers: [createYahooProvider(http)] }).refresh('daily');
    const asked = () => calls.filter((call) => call.url.pathname.includes('chart')).length;
    await refresh('2026-05-11T06:00:00Z');
    expect(listDailyPrices(db, { assetIds: [FUND.id] })).toMatchObject([{ day: '2026-05-06' }, { day: '2026-05-07' }, { day: '2026-05-08', chf: 100, provider: 'yahoo' }]);
    await refresh('2026-05-11T09:00:00Z');
    expect(asked()).toBe(1);
    await refresh('2026-05-12T06:00:00Z');
    expect(asked()).toBe(2);
    closes.push(['2026-05-11T08:00:00Z', 101]);
    await refresh('2026-05-12T09:00:00Z');
    await refresh('2026-05-12T10:00:00Z');
    expect(asked()).toBe(3);
    expect(listDailyPrices(db, { assetIds: [FUND.id] }).map((row) => row.chf)).toEqual([98, 99, 100, 101]);
  });
});

describe('prices from Yahoo switched off', () => {
  it('send no request, keep the last prices and fetch the missing days when on again', async () => {
    const db = memoryDb();
    insertSource(db, { id: 's', kind: 'raiffeisen', name: 'Bank', config: {}, secretEnc: null, enabled: true, syncIntervalMin: 15, createdAt: '2026-05-01T00:00:00Z' });
    insertMissingAssets(db, [FUND]);
    const account = upsertAccount(db, 's', { externalId: 'a', name: 'Fonds', type: 'bank', chain: null, historyComplete: true });
    upsertEntries(db, account.id, [{ accountExternalId: 'a', externalId: 'e', time: '2026-05-04T10:00:00.000Z', groupId: 'e', kind: 'deposit', asset: FUND.id, amount: '1', raw: null }]);
    const asked: string[] = [];
    let now = new Date('2026-05-06T12:00:00Z');
    const answer = yahoo([['2026-05-03T22:00:00Z', 10], ['2026-05-04T22:00:00Z', 11], ['2026-05-05T22:00:00Z', 12], ['2026-05-06T22:00:00Z', 13], ['2026-05-07T22:00:00Z', 14]]).http;
    const http = createHttp({
      allowedHosts: ['query1.finance.yahoo.com'],
      switchedOff: yahooSwitch(db),
      fetch: async (url) => {
        asked.push(String(url));
        return answer.request(String(url));
      },
    });
    const service = createPriceService({ db, http, config: { ...testConfig('2026-05-06T12:00:00Z', null), now: () => now }, log: silentLog, providers: [createYahooProvider(http)] });
    const days = () => listDailyPrices(db, { assetIds: [FUND.id] }).map((price) => price.day);
    await service.refresh('daily');
    const before = days();
    expect(before.at(-1)).toBe('2026-05-05');

    setYahooOff(db, true);
    now = new Date('2026-05-09T12:00:00Z');
    asked.length = 0;
    await service.refresh('all');
    for (const request of [createYahoo(http).find('CH0009999999'), createYahoo(http).rates('EUR', 'CHF', '2026-05-01', '2026-05-08')]) await expect(request).rejects.toThrow(YAHOO_OFF);
    expect(asked).toEqual([]);
    expect(days()).toEqual(before);

    setYahooOff(db, false);
    await service.refresh('daily');
    expect(days().at(-1)).toBe('2026-05-08');
  });
});

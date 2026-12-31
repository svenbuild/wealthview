// Price bookkeeping (the plain price repo is tested in repo.test.ts).
import { describe, expect, it } from 'vitest';
import { addEntry, coin, fiat, memoryDb } from './testSupport';
import {
  clearPrices,
  firstEntryDay,
  getPriceCoverage,
  getPriceMapping,
  lastDailyPriceDay,
  listDailyPrices,
  listLatestPrices,
  listPriceTargets,
  pricedAssetIds,
  setPriceCoverage,
  setPriceMapping,
  upsertDailyPrices,
  upsertLatestPrices,
} from '../db/repo/prices';

describe('listPriceTargets', () => {
  it('lists assets with the day of their first entry, without CHF and hidden assets', () => {
    const db = memoryDb();
    addEntry(db, coin('BTC', { coingeckoId: 'bitcoin' }), '2026-03-02');
    addEntry(db, coin('BTC'), '2026-01-05');
    addEntry(db, fiat('EUR'), '2026-02-01');
    addEntry(db, coin('SPAM'), '2026-02-01');
    db.prepare("UPDATE asset SET hidden = 1 WHERE id = 'SPAM'").run();
    addEntry(db, { ...fiat('CHF') }, '2026-02-01');
    expect(listPriceTargets(db).map(({ asset, firstDay }) => [asset.id, firstDay, asset.kind, asset.priceRef])).toEqual([
      ['BTC', '2026-01-05', 'crypto', { coingeckoId: 'bitcoin' }],
      ['EUR', '2026-02-01', 'fiat', { fiat: 'EUR' }],
      ['USD', null, 'fiat', { fiat: 'USD' }],
    ]);
  });
});

describe('listPriceTargets and USD', () => {
  it('never drops USD, also when it is hidden', () => {
    const db = memoryDb();
    db.prepare("UPDATE asset SET hidden = 1 WHERE id = 'USD'").run();
    expect(listPriceTargets(db).map(({ asset }) => asset.id)).toEqual(['USD']);
  });
});

describe('price coverage', () => {
  it('stores the covered span per asset', () => {
    const db = memoryDb();
    expect(getPriceCoverage(db, 'BTC')).toBeNull();
    setPriceCoverage(db, 'BTC', { from: '2026-01-01', to: '2026-01-31' });
    setPriceCoverage(db, 'BTC', { from: '2025-12-01', to: '2026-02-01' });
    expect(getPriceCoverage(db, 'BTC')).toEqual({ from: '2025-12-01', to: '2026-02-01' });
    expect(getPriceCoverage(db, 'ETH')).toBeNull();
  });

  it('forgets prices, latest price, coverage of one asset but keeps its mapping record and other assets', () => {
    const db = memoryDb();
    addEntry(db, coin('BTC'), '2026-01-01');
    addEntry(db, coin('ETH'), '2026-01-01');
    for (const assetId of ['BTC', 'ETH']) {
      upsertDailyPrices(db, [{ assetId, day: '2026-01-01', chf: 1, provider: 'p' }]);
      upsertLatestPrices(db, [{ assetId, chf: 1, time: 't', provider: 'p' }]);
      setPriceCoverage(db, assetId, { from: '2026-01-01', to: '2026-01-01' });
    }
    setPriceMapping(db, 'BTC', '{"coingeckoId":"bitcoin"}');
    clearPrices(db, 'BTC');
    expect(listDailyPrices(db).map((price) => price.assetId)).toEqual(['ETH']);
    expect(listLatestPrices(db).map((price) => price.assetId)).toEqual(['ETH']);
    expect(getPriceCoverage(db, 'BTC')).toBeNull();
    expect(getPriceCoverage(db, 'ETH')).not.toBeNull();
    expect(getPriceMapping(db, 'BTC')).toBe('{"coingeckoId":"bitcoin"}');
  });
});

describe('price lookups', () => {
  it('finds the first entry of any asset (CHF included), the last price day and the priced assets', () => {
    const db = memoryDb();
    expect(firstEntryDay(db)).toBeNull();
    addEntry(db, fiat('CHF'), '2026-02-01');
    addEntry(db, coin('BTC'), '2026-03-01');
    expect(firstEntryDay(db)).toBe('2026-02-01');

    expect(lastDailyPriceDay(db, 'BTC', '2026-12-31')).toBeNull();
    upsertDailyPrices(db, [
      { assetId: 'BTC', day: '2026-03-01', chf: 1, provider: 'p' },
      { assetId: 'BTC', day: '2026-03-05', chf: 2, provider: 'p' },
    ]);
    expect(lastDailyPriceDay(db, 'BTC', '2026-12-31')).toBe('2026-03-05');
    expect(lastDailyPriceDay(db, 'BTC', '2026-03-04')).toBe('2026-03-01');

    upsertLatestPrices(db, [{ assetId: 'USD', chf: 0.8, time: 't', provider: 'p' }]);
    expect(pricedAssetIds(db)).toEqual(new Set(['BTC', 'USD']));
  });
});

import { describe, expect, it } from 'vitest';
import { memoryDb } from '../testing';
import { listDailyPrices, listLatestPrices, upsertDailyPrices, upsertLatestPrices } from './prices';
import { deleteSetting, getSetting, setSetting } from './settings';

describe('settings repo', () => {
  it('gets, sets, overwrites and deletes', () => {
    const database = memoryDb();
    expect(getSetting(database, 'display_currency')).toBeNull();
    setSetting(database, 'display_currency', 'USD');
    setSetting(database, 'display_currency', 'CHF');
    expect(getSetting(database, 'display_currency')).toBe('CHF');
    deleteSetting(database, 'display_currency');
    expect(getSetting(database, 'display_currency')).toBeNull();
  });
});

describe('prices repo', () => {
  it('upserts and filters daily and latest prices', () => {
    const database = memoryDb();
    upsertDailyPrices(database, [
      { assetId: 'USD', day: '2026-01-01', chf: 0.9, provider: 'a' },
      { assetId: 'USD', day: '2026-01-02', chf: 0.8, provider: 'a' },
      { assetId: 'CHF', day: '2026-01-02', chf: 1, provider: 'a' },
    ]);
    upsertDailyPrices(database, [{ assetId: 'USD', day: '2026-01-02', chf: 0.85, provider: 'b' }]);
    expect(listDailyPrices(database, { assetIds: ['USD'], from: '2026-01-02' })).toEqual([
      { assetId: 'USD', day: '2026-01-02', chf: 0.85, provider: 'b' },
    ]);
    expect(listDailyPrices(database)).toHaveLength(3);
    expect(listDailyPrices(database, { assetIds: [] })).toEqual([]);

    upsertLatestPrices(database, [{ assetId: 'USD', chf: 0.8, time: 't1', provider: 'a' }]);
    upsertLatestPrices(database, [{ assetId: 'USD', chf: 0.81, time: 't2', provider: 'a' }]);
    expect(listLatestPrices(database)).toEqual([{ assetId: 'USD', chf: 0.81, time: 't2', provider: 'a' }]);
  });
});

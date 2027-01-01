// A view counts on from its last run (recompute.ts): whatever happened since, it must show what a server that just
// started would.
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { addDays, DISPLAY_CURRENCIES, type ViewFilter } from '@wealthview/shared';
import type { Db } from '../db/db';
import { setAssetSettings } from '../db/repo/assets';
import { allEntries, deleteOverride, setOverride, upsertEntries } from '../db/repo/entries';
import { listLatestPrices, upsertDailyPrices, upsertLatestPrices } from '../db/repo/prices';
import { seedDemo } from '../demo/seed';
import { createTestServer } from '../testServer';
import { recomputeAll, viewResults } from './recompute';

const TODAY = '2026-11-21';
const VIEWS: ViewFilter[] = [{ group: 'crypto', without: [] }, { group: null, without: ['asset:BTC'] }, { group: null, without: ['group:bank'] }];

async function demo(): Promise<Db> {
  const { db } = await createTestServer();
  await seedDemo(db);
  recomputeAll(db, TODAY);
  return db;
}
const seen = (db: Db, today = TODAY) => DISPLAY_CURRENCIES.flatMap((currency) => VIEWS.map((view) => viewResults(db, currency, today, view)));
/** The same data on a connection that never counted anything. */
function seenAnew(db: Db, today = TODAY) {
  const copy = new Database(db.serialize()) as Db;
  recomputeAll(copy, today);
  return seen(copy, today);
}
const trade = (id: string, day: string, amount: string) => [
  { accountExternalId: '', externalId: `${id}-a`, groupId: id, time: `${day}T10:00:00.000Z`, kind: 'trade' as const, asset: 'ETH', amount, raw: null },
  { accountExternalId: '', externalId: `${id}-b`, groupId: id, time: `${day}T10:00:00.000Z`, kind: 'trade' as const, asset: 'CHF', amount: '-100', raw: null },
];

describe('views after the first time', () => {
  it('show what a fresh start would, after everything that changes them', async () => {
    const db = await demo();
    const entry = allEntries(db).findLast((item) => item.kind === 'trade' && item.assetId === 'BTC')!;
    const quotes = (factor: number) => upsertLatestPrices(db, listLatestPrices(db).map((row) => ({ ...row, chf: row.chf * factor })));
    const steps: Record<string, () => void> = {
      'new quotes': () => quotes(1.05),
      'a booking of today': () => upsertEntries(db, entry.accountId, trade('new', TODAY, '0.05')),
      'an older booking': () => upsertEntries(db, entry.accountId, trade('old', '2025-03-02', '0.1')),
      'an ignored booking': () => setOverride(db, { entryId: entry.id, kindOverride: null, chfValueOverride: null, ignored: true }),
      'counted again': () => deleteOverride(db, entry.id),
      'another price of a past day': () => upsertDailyPrices(db, [{ assetId: 'ETH', day: '2025-06-01', chf: 1234, provider: 'test' }]),
      'a hidden coin': () => void setAssetSettings(db, 'SOL', { hidden: true }),
    };
    for (const [name, step] of Object.entries(steps)) {
      seen(db);
      step();
      recomputeAll(db, TODAY);
      expect(seen(db), name).toEqual(seenAnew(db));
    }
    const next = addDays(TODAY, 1);
    recomputeAll(db, next);
    expect(seen(db, next), 'the next day').toEqual(seenAnew(db, next));
  }, 60_000);

  it('stay as they are after a run without news, and wait for the run with new quotes', async () => {
    const db = await demo();
    const before = seen(db);
    recomputeAll(db, TODAY);
    seen(db).forEach((view, index) => expect(view).toBe(before[index]));
    upsertLatestPrices(db, listLatestPrices(db).map((row) => ({ ...row, chf: row.chf * 2 })));
    seen(db).forEach((view, index) => expect(view).toBe(before[index]));
    recomputeAll(db, TODAY);
    expect(seen(db)).not.toEqual(before);
  });
});

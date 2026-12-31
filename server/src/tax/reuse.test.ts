// A tax report goes on from the replay of the one before. It must equal the report of a database that never made one.
import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import type { Db } from '../db/db';
import { allEntries, setOverride, upsertEntries } from '../db/repo/entries';
import { upsertDailyPrices, upsertLatestPrices } from '../db/repo/prices';
import { buildTaxReport } from './report';
import { YEAR_END_TODAY, yearEndDb } from './testing';

const reportOf = (db: Db, year: number, day = YEAR_END_TODAY) => buildTaxReport(db, year, new Date(`${day}T12:00:00.000Z`), null);
/** The same content in a new database, for which nothing is kept in memory. */
const fresh = (db: Db) => new Database(db.serialize()) as Db;

describe('tax reports one after another', () => {
  it('equal the ones of a fresh database, whatever changed in between', () => {
    const db = yearEndDb();
    const entryId = (externalId: string) => allEntries(db).find((entry) => entry.externalId === externalId)!.id;
    const account = allEntries(db)[0]!.accountId;
    const override = (externalId: string, change: { chf?: number; ignored?: boolean }) =>
      setOverride(db, { entryId: entryId(externalId), kindOverride: null, chfValueOverride: change.chf ?? null, ignored: change.ignored ?? false });
    const raw = { groupId: 'new', kind: 'income' as const, asset: 'BTC', amount: '0.5', accountExternalId: 'x', raw: null };
    const changes: [name: string, change: () => void][] = [
      ['nothing', () => {}],
      ['a quote', () => upsertLatestPrices(db, [{ assetId: 'BTC', chf: 71_000, time: `${YEAR_END_TODAY}T10:00:00.000Z`, provider: 'test' }])],
      ['a value in 2025', () => override('buy2-btc', { chf: 2_750 })],
      ['a value in 2024', () => override('buy-btc', { chf: 5_100 })],
      ['an entry left out', () => override('reward-last', { ignored: true })],
      ['a new entry after the year end', () => void upsertEntries(db, account, [{ ...raw, externalId: 'new1', time: '2026-01-09T10:00:00.000Z' }])],
      ['a new entry in the last hour of the year', () => void upsertEntries(db, account, [{ ...raw, externalId: 'new2', time: '2025-12-31T22:30:00.000Z' }])],
      ['a price at the year end', () => void upsertDailyPrices(db, [{ assetId: 'BTC', day: '2025-12-31', chf: 64_000, provider: 'test' }])],
    ];
    for (const [name, change] of changes) {
      change();
      for (const year of [2025, 2024, 2025]) expect(reportOf(db, year), `${name}, ${year}`).toEqual(reportOf(fresh(db), year));
    }
    // The next day, asked for a year it was not asked for before.
    expect(reportOf(db, 2024, '2026-01-11')).toEqual(reportOf(fresh(db), 2024, '2026-01-11'));
  });
});

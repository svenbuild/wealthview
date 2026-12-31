// Test helpers: an empty database in memory with the full schema, and the stored position rows.
import type { DailyPosition, DisplayCurrency } from '@wealthview/shared';
import { openDatabase, runMigrations, type Db } from './db';

export function memoryDb(): Db {
  const db = openDatabase(':memory:');
  runMigrations(db);
  return db;
}

/** The position rows as they stand in the table (readResults may answer from memory). */
export function readPositions(db: Db, currency: DisplayCurrency): DailyPosition[] {
  return db
    .prepare('SELECT currency, day, account_id AS accountId, asset_id AS assetId, quantity, value, cost FROM daily_position WHERE currency = ? ORDER BY day, account_id, asset_id')
    .all(currency) as DailyPosition[];
}

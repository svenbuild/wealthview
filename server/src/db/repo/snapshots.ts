// Repo for `balance_snapshot`.
import type { BalanceSnapshot } from '@wealthview/shared';
import type { Db } from '../db';

/**
 * Stores what the sources reported. A balance that stays the same keeps two rows, its first and its last sighting (unless
 * a report with the same time replaces that one): when the two newest rows already say the same as the new one, the newest
 * moves to the new time. One statement checks and moves, so nothing can come between.
 */
export function insertSnapshots(db: Db, snapshots: BalanceSnapshot[]): void {
  const move = db.prepare(`UPDATE balance_snapshot SET time = @time
    WHERE account_id = @accountId AND asset_id = @assetId AND time < @time AND amount = @amount AND aligned = @aligned
      AND time = (SELECT time FROM balance_snapshot WHERE account_id = @accountId AND asset_id = @assetId ORDER BY time DESC LIMIT 1)
      AND (SELECT amount = @amount AND aligned = @aligned FROM balance_snapshot
        WHERE account_id = @accountId AND asset_id = @assetId ORDER BY time DESC LIMIT 1 OFFSET 1)`);
  const insert = db.prepare(`INSERT INTO balance_snapshot (account_id, asset_id, time, amount, aligned) VALUES (@accountId, @assetId, @time, @amount, @aligned)
    ON CONFLICT (account_id, asset_id, time) DO UPDATE SET amount = excluded.amount, aligned = excluded.aligned`);
  for (const item of snapshots) {
    const row = { ...item, aligned: item.aligned ? 1 : 0 };
    if (move.run(row).changes === 0) insert.run(row);
  }
}

export function deleteSnapshots(db: Db, accountId: string): void {
  db.prepare('DELETE FROM balance_snapshot WHERE account_id = ?').run(accountId);
}

/**
 * The newest snapshot per account and asset (input of reconciliation), ordered by both. Older versions added
 * a row for each of them with every sync (hundreds of thousands a year) and those rows stay, so it goes from one asset to
 * the next in the primary key instead of reading all.
 */
export function latestSnapshots(db: Db): BalanceSnapshot[] {
  const nextAsset = db.prepare('SELECT asset_id FROM balance_snapshot WHERE account_id = ? AND asset_id > ? ORDER BY asset_id LIMIT 1').pluck();
  const newest = db.prepare(`SELECT account_id AS accountId, asset_id AS assetId, time, amount, aligned FROM balance_snapshot
    WHERE account_id = ? AND asset_id = ? ORDER BY time DESC LIMIT 1`);
  const result: BalanceSnapshot[] = [];
  for (const accountId of db.prepare('SELECT id FROM account ORDER BY id').pluck().all() as string[]) {
    let assetId = '';
    while ((assetId = nextAsset.get(accountId, assetId) as string)) {
      const row = newest.get(accountId, assetId) as Omit<BalanceSnapshot, 'aligned'> & { aligned: number };
      result.push({ ...row, aligned: row.aligned === 1 });
    }
  }
  return result;
}

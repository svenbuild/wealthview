// Repo for `account`.
import { newId, type Account, type AccountType, type RawAccount } from '@wealthview/shared';
import type { Db } from '../db';

interface AccountRecord {
  id: string;
  source_id: string;
  external_id: string;
  name: string;
  label: string | null;
  type: string;
  chain: string | null;
  backfill_complete: number;
}

function toAccount(row: AccountRecord): Account {
  return {
    id: row.id,
    sourceId: row.source_id,
    externalId: row.external_id,
    name: row.name,
    label: row.label,
    type: row.type as AccountType,
    chain: row.chain,
    backfillComplete: row.backfill_complete === 1,
  };
}

/** All accounts, or those of one source. Includes the transit account when no source is given. */
export function listAccounts(db: Db, sourceId?: string): Account[] {
  const rows = (
    sourceId === undefined
      ? db.prepare('SELECT * FROM account ORDER BY source_id, external_id').all()
      : db.prepare('SELECT * FROM account WHERE source_id = ? ORDER BY external_id').all(sourceId)
  ) as AccountRecord[];
  return rows.map(toAccount);
}

/** Names an account for the user; empty: as its source calls it. */
export function setAccountLabel(db: Db, id: string, label: string | null): void {
  db.prepare('UPDATE account SET label = ? WHERE id = ?').run(label, id);
}

/** Inserts or updates by (source_id, external_id); keeps the id and the backfill flag of an existing account. */
export function upsertAccount(db: Db, sourceId: string, raw: RawAccount): Account {
  const stored = db.prepare('SELECT * FROM account WHERE source_id = ? AND external_id = ?').get(sourceId, raw.externalId) as AccountRecord | undefined;
  // Nothing to write (every sync lists its accounts again), as in upsertEntries.
  if (stored && stored.name === raw.name && stored.type === raw.type && stored.chain === raw.chain) return toAccount(stored);
  const row = db
    .prepare(`INSERT INTO account (id, source_id, external_id, name, type, chain, backfill_complete) VALUES (?, ?, ?, ?, ?, ?, 0)
      ON CONFLICT (source_id, external_id) DO UPDATE SET name = excluded.name, type = excluded.type, chain = excluded.chain
      RETURNING *`)
    .get(newId(), sourceId, raw.externalId, raw.name, raw.type, raw.chain) as AccountRecord;
  return toAccount(row);
}

/**
 * Runs a delete whose cascade takes many entries along, in one transaction. Each of them is looked up in daily_flow,
 * which has no index by entry (it is written far more often than a source is removed): one for the time of the delete
 * saves reading the whole table for every entry.
 */
export function deletingEntries<T>(db: Db, work: () => T): T {
  return db.transaction(() => {
    db.exec('CREATE INDEX daily_flow_entry ON daily_flow (entry_id)');
    const result = work();
    db.exec('DROP INDEX daily_flow_entry');
    return result;
  })();
}

/** Deletes accounts of the source that listAccounts no longer returns (cascade removes their entries). */
export function deleteAccountsNotIn(db: Db, sourceId: string, externalIds: string[]): number {
  const keep = new Set(externalIds);
  const remove = listAccounts(db, sourceId).filter((account) => !keep.has(account.externalId));
  if (remove.length === 0) return 0;
  deletingEntries(db, () => {
    const statement = db.prepare('DELETE FROM account WHERE id = ?');
    for (const account of remove) statement.run(account.id);
  });
  return remove.length;
}

/** Accounts that repeat an account of an older source: account id to the id of the account kept. */
export function listDuplicates(db: Db): Map<string, string> {
  const rows = db.prepare('SELECT id, duplicate_of AS kept FROM account WHERE duplicate_of IS NOT NULL').all() as { id: string; kept: string }[];
  return new Map(rows.map((row) => [row.id, row.kept]));
}

/** Marks exactly the given accounts as repeats (account id to the id of the account kept); clears every other mark. */
export function setDuplicates(db: Db, duplicates: Map<string, string>): void {
  const current = listDuplicates(db);
  const update = db.prepare('UPDATE account SET duplicate_of = ? WHERE id = ?');
  for (const id of current.keys()) if (!duplicates.has(id)) update.run(null, id);
  for (const [id, kept] of duplicates) if (current.get(id) !== kept) update.run(kept, id);
}

export function setBackfillComplete(db: Db, accountId: string, complete: boolean): void {
  const value = complete ? 1 : 0;
  db.prepare('UPDATE account SET backfill_complete = ? WHERE id = ? AND backfill_complete <> ?').run(value, accountId, value);
}

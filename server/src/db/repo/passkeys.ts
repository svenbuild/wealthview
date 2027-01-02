// Repo for `passkey` (migration 0121).
import type { Db } from '../db';

export interface PasskeyRow {
  id: string;
  host: string;
  publicKey: Buffer;
  counter: number;
  name: string;
  createdAt: string;
  lastUsedAt: string | null;
}

const COLUMNS = 'id, host, public_key AS publicKey, counter, name, created_at AS createdAt, last_used_at AS lastUsedAt';

export const listPasskeys = (db: Db): PasskeyRow[] => db.prepare(`SELECT ${COLUMNS} FROM passkey ORDER BY created_at, id`).all() as PasskeyRow[];

export const findPasskey = (db: Db, id: string): PasskeyRow | null => (db.prepare(`SELECT ${COLUMNS} FROM passkey WHERE id = ?`).get(id) as PasskeyRow | undefined) ?? null;

export const hasPasskey = (db: Db, host: string): boolean => db.prepare('SELECT 1 FROM passkey WHERE host = ? LIMIT 1').get(host) !== undefined;

/** False when it is there already. */
export function insertPasskey(db: Db, row: PasskeyRow): boolean {
  return (
    db
      .prepare('INSERT OR IGNORE INTO passkey (id, host, public_key, counter, name, created_at, last_used_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(row.id, row.host, row.publicKey, row.counter, row.name, row.createdAt, row.lastUsedAt).changes === 1
  );
}

export function usedPasskey(db: Db, id: string, counter: number, at: string): void {
  db.prepare('UPDATE passkey SET counter = ?, last_used_at = ? WHERE id = ?').run(counter, at, id);
}

export const deletePasskey = (db: Db, id: string): boolean => db.prepare('DELETE FROM passkey WHERE id = ?').run(id).changes === 1;

export function deleteAllPasskeys(db: Db): void {
  db.prepare('DELETE FROM passkey').run();
}

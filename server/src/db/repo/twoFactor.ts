// Repo for `two_factor` and `recovery_code` (migration 0101). Callers wrap changes that belong together in one transaction.
import type { Db } from '../db';

interface TwoFactorRow {
  secretEnc: Buffer;
  createdAt: string;
  /** null: enrolment started, not active yet. */
  enabledAt: string | null;
  lastStep: number | null;
}

interface TwoFactorDbRow {
  secret_enc: Buffer;
  created_at: string;
  enabled_at: string | null;
  last_step: number | null;
}

export function getTwoFactor(db: Db): TwoFactorRow | null {
  const row = db.prepare('SELECT * FROM two_factor WHERE id = 1').get() as TwoFactorDbRow | undefined;
  if (!row) return null;
  return { secretEnc: row.secret_enc, createdAt: row.created_at, enabledAt: row.enabled_at, lastStep: row.last_step };
}

/** Replaces the row with a new enrolment (not active yet). */
export function saveTwoFactorEnrolment(db: Db, secretEnc: Buffer, createdAt: string): void {
  db.prepare('INSERT OR REPLACE INTO two_factor (id, secret_enc, created_at, enabled_at, last_step) VALUES (1, ?, ?, NULL, NULL)').run(secretEnc, createdAt);
}

export function enableTwoFactor(db: Db, enabledAt: string, lastStep: number): void {
  db.prepare('UPDATE two_factor SET enabled_at = ?, last_step = ? WHERE id = 1').run(enabledAt, lastStep);
}

export function setTwoFactorLastStep(db: Db, lastStep: number): void {
  db.prepare('UPDATE two_factor SET last_step = ? WHERE id = 1').run(lastStep);
}

/** Removes the secret and every recovery code. */
export function deleteTwoFactor(db: Db): void {
  db.prepare('DELETE FROM two_factor').run();
  db.prepare('DELETE FROM recovery_code').run();
}

export function replaceRecoveryCodes(db: Db, codeHashes: string[]): void {
  db.prepare('DELETE FROM recovery_code').run();
  const insert = db.prepare('INSERT INTO recovery_code (code_hash) VALUES (?)');
  for (const hash of codeHashes) insert.run(hash);
}

/** Deletes the code if it exists; true if it did (so it is used up). */
export function useRecoveryCode(db: Db, codeHash: string): boolean {
  return db.prepare('DELETE FROM recovery_code WHERE code_hash = ?').run(codeHash).changes === 1;
}

export function countRecoveryCodes(db: Db): number {
  return (db.prepare('SELECT COUNT(*) AS count FROM recovery_code').get() as { count: number }).count;
}

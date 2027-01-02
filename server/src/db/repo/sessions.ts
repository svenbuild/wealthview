// Repo for `session`. Session ids are stored hashed only; the raw id lives in the cookie.
import type { Db } from '../db';

export interface SessionRow {
  idHash: string;
  createdAt: string;
  expiresAt: string;
  userAgent: string | null;
}

interface SessionDbRow {
  id_hash: string;
  created_at: string;
  expires_at: string;
  user_agent: string | null;
}

export function insertSession(db: Db, session: SessionRow): void {
  db.prepare('INSERT INTO session (id_hash, created_at, expires_at, user_agent) VALUES (?, ?, ?, ?)').run(
    session.idHash,
    session.createdAt,
    session.expiresAt,
    session.userAgent,
  );
}

export function findSession(db: Db, idHash: string): SessionRow | null {
  const row = db.prepare('SELECT * FROM session WHERE id_hash = ?').get(idHash) as SessionDbRow | undefined;
  if (!row) return null;
  return { idHash: row.id_hash, createdAt: row.created_at, expiresAt: row.expires_at, userAgent: row.user_agent };
}

/** Sliding expiry. */
export function extendSession(db: Db, idHash: string, expiresAt: string): void {
  db.prepare('UPDATE session SET expires_at = ? WHERE id_hash = ?').run(expiresAt, idHash);
}

export function deleteSession(db: Db, idHash: string): void {
  db.prepare('DELETE FROM session WHERE id_hash = ?').run(idHash);
}

export function deleteAllSessions(db: Db): void {
  db.prepare('DELETE FROM session').run();
}

/** Deletes every session that expired at or before `now` (ISO time) and returns how many. */
export function deleteExpiredSessions(db: Db, now: string): number {
  return db.prepare('DELETE FROM session WHERE expires_at <= ?').run(now).changes;
}

/** Deletes every session except the one with `keepIdHash` (null: deletes all). */
export function deleteOtherSessions(db: Db, keepIdHash: string | null): void {
  db.prepare('DELETE FROM session WHERE id_hash IS NOT ?').run(keepIdHash);
}

/** No session ends later than `latest`, except those of a browser `except` says yes to. */
export function shortenBrowserSessions(db: Db, latest: string, except: (userAgent: string | null) => boolean): void {
  const rows = db.prepare('SELECT id_hash, user_agent FROM session WHERE expires_at > ?').all(latest) as Pick<SessionDbRow, 'id_hash' | 'user_agent'>[];
  for (const row of rows) if (!except(row.user_agent)) extendSession(db, row.id_hash, latest);
}

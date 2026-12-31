import { describe, expect, it } from 'vitest';
import { memoryDb } from '../testing';
import {
  deleteAllSessions,
  deleteExpiredSessions,
  deleteSession,
  extendSession,
  findSession,
  insertSession,
  type SessionRow,
} from './sessions';

const session = (idHash: string, expiresAt: string): SessionRow => ({
  idHash,
  createdAt: '2026-01-01T00:00:00.000Z',
  expiresAt,
  userAgent: 'agent',
});

describe('session repo', () => {
  it('inserts and finds a session, and knows when there is none', () => {
    const db = memoryDb();
    insertSession(db, session('a', '2026-02-01T00:00:00.000Z'));
    expect(findSession(db, 'a')).toEqual(session('a', '2026-02-01T00:00:00.000Z'));
    expect(findSession(db, 'b')).toBeNull();
  });

  it('keeps a missing user agent as null', () => {
    const db = memoryDb();
    insertSession(db, { ...session('a', '2026-02-01T00:00:00.000Z'), userAgent: null });
    expect(findSession(db, 'a')!.userAgent).toBeNull();
  });

  it('extends the expiry of one session only', () => {
    const db = memoryDb();
    insertSession(db, session('a', '2026-02-01T00:00:00.000Z'));
    insertSession(db, session('b', '2026-02-01T00:00:00.000Z'));
    extendSession(db, 'a', '2026-03-01T00:00:00.000Z');
    expect(findSession(db, 'a')!.expiresAt).toBe('2026-03-01T00:00:00.000Z');
    expect(findSession(db, 'b')!.expiresAt).toBe('2026-02-01T00:00:00.000Z');
  });

  it('deletes one, all or only the expired sessions', () => {
    const db = memoryDb();
    insertSession(db, session('old', '2026-01-10T00:00:00.000Z'));
    insertSession(db, session('edge', '2026-01-15T00:00:00.000Z'));
    insertSession(db, session('new', '2026-02-01T00:00:00.000Z'));
    expect(deleteExpiredSessions(db, '2026-01-15T00:00:00.000Z')).toBe(2);
    expect(findSession(db, 'new')).not.toBeNull();
    deleteSession(db, 'new');
    expect(findSession(db, 'new')).toBeNull();
    insertSession(db, session('x', '2026-02-01T00:00:00.000Z'));
    insertSession(db, session('y', '2026-02-01T00:00:00.000Z'));
    deleteAllSessions(db);
    expect(db.prepare('SELECT COUNT(*) AS n FROM session').get()).toEqual({ n: 0 });
  });
});

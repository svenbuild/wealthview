// How long a login lasts without use. 30 days, or for browsers the time picked in Settings (DESIGN.md 4). The Android app
// is left out: it has a lock of its own, and its widget and messages need the login while it is closed.
import { LOCK_SECONDS } from '@wealthview/shared';
import type { FastifyRequest } from 'fastify';
import type { Db } from '../db/db';
import { getSetting, setSetting, deleteSetting } from '../db/repo/settings';
import { shortenBrowserSessions } from '../db/repo/sessions';

const SESSION_DAYS = 30;
export const SESSION_MS = SESSION_DAYS * 86_400_000;
const LOCK_SETTING = 'browser_lock_seconds';
/** Sent by a page that is open but not looked at: what it asks for does not keep the login alive. */
const AWAY_HEADER = 'x-wealthview-away';

export const isLockSeconds = (value: unknown): value is number => (LOCK_SECONDS as readonly unknown[]).includes(value);

export function lockSeconds(db: Db): number | null {
  const stored = Number(getSetting(db, LOCK_SETTING));
  return isLockSeconds(stored) ? stored : null;
}

/** What an Android web view adds to the name of the browser. */
const isApp = (userAgent: string | null | undefined) => /; wv\)/.test(userAgent ?? '');

/** Milliseconds a login lasts without use. */
export function sessionLength(db: Db, userAgent: string | null | undefined): number {
  const seconds = isApp(userAgent) ? null : lockSeconds(db);
  return seconds === null ? SESSION_MS : seconds * 1000;
}

/** True when the page that asks is open but not looked at; counts only while a time is picked. */
export const isAway = (db: Db, request: FastifyRequest): boolean => request.headers[AWAY_HEADER] !== undefined && lockSeconds(db) !== null;

/** Also for the browsers logged in already: none of them stays longer than the new time from now. */
export function setLock(db: Db, seconds: number | null, now: Date): void {
  db.transaction(() => {
    if (seconds === null) return deleteSetting(db, LOCK_SETTING);
    setSetting(db, LOCK_SETTING, String(seconds));
    shortenBrowserSessions(db, new Date(now.getTime() + seconds * 1000).toISOString(), isApp);
  }).immediate();
}

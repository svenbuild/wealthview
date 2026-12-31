// Session ids and the session cookie (DESIGN.md 4): a random 32-byte id in the cookie, only its SHA-256 in the database.
import { createHash, randomBytes } from 'node:crypto';
import { isHomeHost } from '@wealthview/shared';
import type { FastifyRequest } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { findSession, insertSession } from '../db/repo/sessions';

const SESSION_DAYS = 30;
export const SESSION_MS = SESSION_DAYS * 86_400_000;
/** Sliding expiry is written at most once a minute, so a page with many requests does not write on each one. */
export const EXTEND_AFTER_MS = 60_000;
/** `__Host-` needs Secure, Path=/ and no Domain: no other (sub)domain can set or replace this cookie. */
export const COOKIE_NAME = '__Host-wv_session';
/** For a page opened over plain http in the home network: browsers drop a Secure cookie there (plainHttp.ts decides). */
export const HTTP_COOKIE_NAME = 'wv_session';
const MAX_USER_AGENT_LENGTH = 200;

export function hashSessionId(id: string): string {
  return createHash('sha256').update(id).digest('hex');
}

/** Exactly what 32 random bytes in base64url look like; nothing else is looked up. */
export function isSessionId(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

export interface SessionCookie {
  id: string;
  /** It came in the cookie for plain http. */
  http: boolean;
}

/** The session ids a request brings, the one of the Secure cookie first; at localhost a browser may hold one of each. */
export function readSessionCookies(cookieHeader: string | undefined): SessionCookie[] {
  const found: SessionCookie[] = [];
  for (const part of (cookieHeader ?? '').split(';')) {
    const separator = part.indexOf('=');
    const name = part.slice(0, Math.max(0, separator)).trim();
    const id = part.slice(separator + 1).trim();
    if ((name === COOKIE_NAME || name === HTTP_COOKIE_NAME) && isSessionId(id)) found.push({ id, http: name === HTTP_COOKIE_NAME });
  }
  return found.sort((a, b) => Number(a.http) - Number(b.http));
}

/**
 * The one with a session in the database, also an expired one. The cookie for plain http counts only at an address of
 * the home network, the only place that hands it out: a neighbour of a domain in the internet could set one.
 */
export const findSessionCookie = (db: Db, request: FastifyRequest): SessionCookie | undefined =>
  readSessionCookies(request.headers.cookie).find(({ id, http }) => (!http || isHomeHost(request.hostname)) && findSession(db, hashSessionId(id)) !== null);

const cookieName = (http: boolean) => (http ? HTTP_COOKIE_NAME : COOKIE_NAME);
export const cookieLine = (name: string, value: string, maxAge: number, http: boolean) => `${name}=${value}; Max-Age=${maxAge}; Path=/; HttpOnly; ${http ? '' : 'Secure; '}SameSite=Strict`;

/** `http`: for a page opened over plain http. */
export function sessionCookie(id: string, expiresAt: Date, now: Date, http: boolean): string {
  return cookieLine(cookieName(http), id, Math.max(0, Math.round((expiresAt.getTime() - now.getTime()) / 1000)), http);
}

export const clearCookie = (http: boolean) => cookieLine(cookieName(http), '', 0, http);

/** Inserts a new session and returns its raw id (for the cookie) and expiry. */
export function createSession(db: Db, config: Config, userAgent: string | undefined): { id: string; expiresAt: Date } {
  const now = config.now();
  const id = randomBytes(32).toString('base64url');
  const expiresAt = new Date(now.getTime() + SESSION_MS);
  insertSession(db, {
    idHash: hashSessionId(id),
    createdAt: now.toISOString(),
    expiresAt: expiresAt.toISOString(),
    userAgent: userAgent ? userAgent.slice(0, MAX_USER_AGENT_LENGTH) : null,
  });
  return { id, expiresAt };
}

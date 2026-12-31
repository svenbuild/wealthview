// Test helpers: the cookie of a valid session (createTestServer() sends it), the cookie of an answer.
import type { LightMyRequestResponse } from 'fastify';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { COOKIE_NAME, createSession } from './sessions';

/** Inserts a session row for `db` and returns its cookie header. */
export async function sessionHeaders(db: Db, config: Config): Promise<Record<string, string>> {
  const { id } = createSession(db, config, 'test');
  return { cookie: `${COOKIE_NAME}=${id}` };
}

/** `name=value` pair of the session cookie in a Set-Cookie header. */
export function cookieOf(response: LightMyRequestResponse): string {
  const header = response.headers['set-cookie'];
  const line = Array.isArray(header) ? header[0]! : String(header);
  return line.split(';')[0]!;
}

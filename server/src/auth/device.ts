// A browser that logged in once keeps a sign of it, and the login limit then counts for it alone, not for its address. So
// strangers who share the address with the owner (behind a proxy that WV_TRUST_PROXY does not name that is everybody)
// cannot use up the owner's attempts. The sign opens nothing by itself, has the same limit, and ends with the password.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { cookieLine } from './sessions';

export const DEVICE_COOKIE = '__Host-wv_device';
/** For a page opened over plain http in the home network, like the session cookie (sessions.ts). */
const HTTP_DEVICE_COOKIE = 'wv_device';
const MAX_AGE_SECONDS = 365 * 86_400;

const sign = (id: string, passwordHash: string) => createHmac('sha256', passwordHash).update(`login limit of ${id}`).digest();

export function newDeviceCookie(passwordHash: string, http: boolean): string {
  const id = randomBytes(16).toString('base64url');
  return cookieLine(http ? HTTP_DEVICE_COOKIE : DEVICE_COOKIE, `${id}.${sign(id, passwordHash).toString('base64url')}`, MAX_AGE_SECONDS, http);
}

/** The id of a browser that logged in under this password, or null. */
export function knownDevice(cookieHeader: string | undefined, passwordHash: string | null): string | null {
  if (passwordHash === null) return null;
  for (const part of (cookieHeader ?? '').split(';')) {
    const [name = '', value = ''] = part.trim().split('=');
    if (name !== DEVICE_COOKIE && name !== HTTP_DEVICE_COOKIE) continue;
    const [id = '', signature = ''] = value.split('.');
    const given = Buffer.from(signature, 'base64url');
    const expected = sign(id, passwordHash);
    if (given.length === expected.length && timingSafeEqual(given, expected)) return id;
  }
  return null;
}

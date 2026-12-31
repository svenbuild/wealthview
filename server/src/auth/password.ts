// Password hashing with scrypt (node:crypto). Stored format: scrypt$N$r$p$salt$hash (salt and hash base64).
// The cost parameters are part of the string, so they can be raised later and old hashes still verify.
import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';

/** Characters as a person counts them: "😀" is one, not two. */
export function passwordLength(password: string): number {
  return [...password].length;
}

interface ScryptParams {
  N: number;
  r: number;
  p: number;
}

/** 64 MiB of memory, a few hundred ms on a NAS CPU. */
export const DEFAULT_SCRYPT_PARAMS: ScryptParams = { N: 65536, r: 8, p: 1 };
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
/** Most a stored hash may ask for: 256 MiB of memory and 8 times the default work. */
const MAX_MEMORY_BYTES = 2 ** 28;
/** Memory scrypt needs (OpenSSL: the work areas of all p lanes plus the table of N rows). */
const memoryNeeded = ({ N, r, p }: ScryptParams) => 128 * r * (N + p + 4);
const MAX_WORK = 8 * DEFAULT_SCRYPT_PARAMS.N * DEFAULT_SCRYPT_PARAMS.r * DEFAULT_SCRYPT_PARAMS.p;

/** At most 2 derivations run at once (2 x 64 MiB); the others wait here in order. A waiting one whose caller is gone is dropped. */
const MAX_PARALLEL = 2;
let running = 0;
const waiting: (() => void)[] = [];

/** The key, or null if `isAbandoned` said at the start of the work that nobody waits for it any more. */
async function derive(password: string, salt: Buffer, params: ScryptParams, isAbandoned?: () => boolean): Promise<Buffer | null> {
  if (running >= MAX_PARALLEL) await new Promise<void>((resolve) => waiting.push(resolve));
  else running += 1;
  const options: ScryptOptions = { N: params.N, r: params.r, p: params.p, maxmem: MAX_MEMORY_BYTES };
  try {
    if (isAbandoned?.()) return null;
    return await new Promise<Buffer>((resolve, reject) => {
      scrypt(password, salt, KEY_LENGTH, options, (error, key) => (error ? reject(error) : resolve(key)));
    });
  } finally {
    // The slot goes straight to the next waiting derivation, if there is one.
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

export async function hashPassword(password: string, params: ScryptParams = DEFAULT_SCRYPT_PARAMS): Promise<string> {
  const salt = randomBytes(SALT_LENGTH);
  const key = (await derive(password, salt, params))!;
  return ['scrypt', params.N, params.r, params.p, salt.toString('base64'), key.toString('base64')].join('$');
}

function parseHash(stored: string): { params: ScryptParams; salt: Buffer; key: Buffer } | null {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return null;
  const [N, r, p] = parts.slice(1, 4).map(Number) as [number, number, number];
  const salt = Buffer.from(parts[4]!, 'base64');
  const key = Buffer.from(parts[5]!, 'base64');
  // Refuse costs a damaged setting could use to exhaust memory or time.
  const valid =
    [N, r, p].every(Number.isInteger) &&
    N >= 2 &&
    (N & (N - 1)) === 0 &&
    r >= 1 &&
    p >= 1 &&
    memoryNeeded({ N, r, p }) <= MAX_MEMORY_BYTES &&
    N * r * p <= MAX_WORK;
  return valid && salt.length >= SALT_LENGTH && key.length === KEY_LENGTH ? { params: { N, r, p }, salt, key } : null;
}

let dummyHash: Promise<string> | undefined;

/**
 * True if the password matches the stored hash. With no usable stored hash (no password set yet) it still does the
 * same amount of work and answers false, so a response never tells whether a password exists.
 * Null: `isAbandoned` was true when the check was about to start (the caller is gone), so nothing was hashed.
 */
export async function verifyPassword(password: string, stored: string | null, isAbandoned?: () => boolean): Promise<boolean | null> {
  const parsed = stored === null ? null : parseHash(stored);
  if (!parsed) {
    dummyHash ??= hashPassword('no password is set');
    const dummy = parseHash(await dummyHash)!;
    return (await derive(password, dummy.salt, dummy.params, isAbandoned)) === null ? null : false;
  }
  const key = await derive(password, parsed.salt, parsed.params, isAbandoned);
  return key === null ? null : timingSafeEqual(key, parsed.key);
}

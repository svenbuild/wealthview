// What a server has to check of a passkey (WebAuthn level 3, 7.1 and 7.2), with node:crypto. No attestation: which maker
// built the device does not matter here. The browser hands over the public key ready to use (getPublicKey), so nothing of
// the binary CBOR format has to be read.
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify, type KeyObject } from 'node:crypto';

/** ES256 and RS256: what every browser can hand over and every device can make. */
export const ALGORITHMS = [-7, -257];
export const CHALLENGE_MS = 5 * 60_000;
const MIN_RSA_BITS = 2048;

const PRESENT = 0x01;
const VERIFIED = 0x04;
/** Id of the relying party (32), flags (1), counter (4). */
const AUTHENTICATOR_DATA_BYTES = 37;

const sha256 = (data: string | Buffer) => createHash('sha256').update(data).digest();

/**
 * Challenges that are not kept: each one names its end and its purpose and is signed, so nobody who asks for many of them
 * can push out the owner's. Only the used ones are remembered, until they end. `bound`: a challenge also ends when this
 * changes (the password).
 */
export class PasskeyChallenges {
  private readonly key = randomBytes(32);
  private readonly used = new Map<string, number>();

  constructor(private readonly now: () => number) {}

  private sign(body: Buffer, purpose: string, bound: string): Buffer {
    return createHmac('sha256', this.key).update(JSON.stringify([body.toString('hex'), purpose, bound])).digest();
  }

  create(purpose: 'add' | 'login', bound: string): string {
    const body = Buffer.alloc(24);
    randomBytes(16).copy(body);
    body.writeBigUInt64BE(BigInt(this.now() + CHALLENGE_MS), 16);
    return Buffer.concat([body, this.sign(body, purpose, bound)]).toString('base64url');
  }

  /** True once for a challenge of ours that has not ended. */
  use(challenge: string, purpose: 'add' | 'login', bound: string): boolean {
    const now = this.now();
    for (const [other, end] of this.used) if (end <= now) this.used.delete(other);
    const bytes = Buffer.from(challenge, 'base64url');
    if (bytes.length !== 56) return false;
    const body = bytes.subarray(0, 24);
    const end = Number(body.readBigUInt64BE(16));
    const id = body.toString('hex');
    if (!timingSafeEqual(bytes.subarray(24), this.sign(body, purpose, bound)) || end <= now || this.used.has(id)) return false;
    this.used.set(id, end);
    return true;
  }
}

/** What the browser says it signed: for what, at which address, with which challenge. Null: not for us. */
export function challengeOf(clientData: Buffer, type: 'webauthn.create' | 'webauthn.get', host: string): string | null {
  let said: { type?: unknown; challenge?: unknown; origin?: unknown; crossOrigin?: unknown };
  try {
    said = JSON.parse(clientData.toString('utf8')) as typeof said;
  } catch {
    return null;
  }
  if (said === null || typeof said !== 'object' || said.type !== type || typeof said.challenge !== 'string' || typeof said.origin !== 'string' || said.crossOrigin === true) return null;
  const origin = URL.parse(said.origin);
  const safe = origin?.protocol === 'https:' || (origin?.protocol === 'http:' && origin.hostname === 'localhost');
  return safe && origin.hostname === host ? said.challenge : null;
}

/** The counter of the device's answer, or null unless it is for this address and the device checked who is there. */
export function counterOf(authenticatorData: Buffer, host: string): number | null {
  if (authenticatorData.length < AUTHENTICATOR_DATA_BYTES || !authenticatorData.subarray(0, 32).equals(sha256(host))) return null;
  const flags = authenticatorData[32]!;
  if ((flags & PRESENT) === 0 || (flags & VERIFIED) === 0) return null;
  return authenticatorData.readUInt32BE(33);
}

/** A public key of one of ALGORITHMS, or null. */
export function readPublicKey(spki: Buffer): KeyObject | null {
  try {
    const key = createPublicKey({ key: spki, format: 'der', type: 'spki' });
    const details = key.asymmetricKeyDetails;
    const fits = key.asymmetricKeyType === 'ec' ? details?.namedCurve === 'prime256v1' : key.asymmetricKeyType === 'rsa' && (details?.modulusLength ?? 0) >= MIN_RSA_BITS;
    return fits ? key : null;
  } catch {
    return null;
  }
}

export function signatureFits(publicKey: Buffer, authenticatorData: Buffer, clientData: Buffer, signature: Buffer): boolean {
  const key = readPublicKey(publicKey);
  try {
    return key !== null && verify('sha256', Buffer.concat([authenticatorData, sha256(clientData)]), key, signature);
  } catch {
    return false;
  }
}

/** "Chrome on Windows", from what the browser says about itself. */
export function browserName(userAgent: string | undefined): string {
  const has = (pattern: RegExp) => pattern.test(userAgent ?? '');
  const browser = has(/Edg/) ? 'Edge' : has(/Firefox|FxiOS/) ? 'Firefox' : has(/Chrome|CriOS/) ? 'Chrome' : has(/Safari/) ? 'Safari' : 'Browser';
  const system = has(/iPhone/) ? 'iPhone' : has(/iPad/) ? 'iPad' : has(/Android/) ? 'Android' : has(/Windows/) ? 'Windows' : has(/Mac OS/) ? 'Mac' : has(/Linux|CrOS/) ? 'Linux' : null;
  return system ? `${browser} on ${system}` : browser;
}

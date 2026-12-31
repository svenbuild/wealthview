// TOTP (RFC 6238 on top of HOTP, RFC 4226) with node:crypto: SHA-1, 6 digits, 30-second steps, which is what every
// authenticator app expects. Secrets are base32 (RFC 4648, no padding) for the app and for typing by hand.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const TOTP_DIGITS = 6;
const TOTP_PERIOD_SECONDS = 30;
/** 160 bits, the size RFC 4226 recommends. */
const TOTP_SECRET_BYTES = 20;
/** Name shown in the authenticator app. */
const TOTP_ISSUER = 'WealthView';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let text = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      text += BASE32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) text += BASE32[(value << (5 - bits)) & 31];
  return text;
}

/** Accepts lower case, spaces and padding. Throws on any other character. */
export function base32Decode(text: string): Buffer {
  const clean = text.toUpperCase().replace(/[\s=]/g, '');
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of clean) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Invalid base32 text');
    value = ((value << 5) | index) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

export function newTotpSecret(): string {
  return base32Encode(randomBytes(TOTP_SECRET_BYTES));
}

/** HOTP value of one counter (RFC 4226 5.3). `algorithm` and `digits` other than the defaults are for the RFC test vectors. */
export function hotp(secret: Buffer, counter: number, digits = TOTP_DIGITS, algorithm: 'sha1' | 'sha256' | 'sha512' = 'sha1'): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const hash = createHmac(algorithm, secret).update(message).digest();
  const offset = hash[hash.length - 1]! & 15;
  const binary = hash.readUInt32BE(offset) & 0x7fffffff;
  return String(binary % 10 ** digits).padStart(digits, '0');
}

/** Number of the 30-second step `time` falls in. */
export function timeStep(time: Date): number {
  return Math.floor(time.getTime() / 1000 / TOTP_PERIOD_SECONDS);
}

/** "123 456", "123456 " -> "123456"; anything that is not 6 digits after removing spaces -> null. */
export function normalizeTotpCode(code: string): string | null {
  const digits = code.replace(/\s/g, '');
  return /^\d{6}$/.test(digits) ? digits : null;
}

/**
 * The step a code belongs to, or null. Accepts the current step and one on either side (clock drift, typing time), but
 * only steps after `lastUsedStep`, so a code that was used once (or an older one) never works again. A code that matches
 * a used step is refused even if a later step happens to have the same digits.
 */
export function matchTotp(secretBase32: string, code: string, time: Date, lastUsedStep: number | null): number | null {
  const wanted = normalizeTotpCode(code);
  if (!wanted) return null;
  const secret = base32Decode(secretBase32);
  const now = timeStep(time);
  const matching = [now - 1, now, now + 1].filter((step) => timingSafeEqual(Buffer.from(hotp(secret, step)), Buffer.from(wanted)));
  if (matching.length === 0 || (lastUsedStep !== null && matching[0]! <= lastUsedStep)) return null;
  return matching[0]!;
}

/** Address the authenticator app reads from the QR code (Key Uri Format). */
export function otpauthUri(secretBase32: string): string {
  const query = new URLSearchParams({
    secret: secretBase32,
    issuer: TOTP_ISSUER,
    algorithm: 'SHA1',
    digits: String(TOTP_DIGITS),
    period: String(TOTP_PERIOD_SECONDS),
  });
  return `otpauth://totp/${encodeURIComponent(TOTP_ISSUER)}?${query.toString()}`;
}

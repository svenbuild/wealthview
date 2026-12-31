// ULID ids: 48-bit time + 80 random bits, Crockford base32, sortable by creation time.
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** Returns 10 random bytes. Replaceable for deterministic ids (demo seed, tests). */
export type RandomBytes = () => Uint8Array;

const cryptoRandom: RandomBytes = () => globalThis.crypto.getRandomValues(new Uint8Array(10));

export function newId(timeMs: number = Date.now(), random: RandomBytes = cryptoRandom): string {
  if (!Number.isInteger(timeMs) || timeMs < 0 || timeMs > 2 ** 48 - 1) throw new Error(`Invalid ULID time ${timeMs}`);
  let timePart = '';
  let time = timeMs;
  for (let i = 0; i < 10; i++) {
    timePart = ALPHABET[time % 32] + timePart;
    time = Math.floor(time / 32);
  }
  const bytes = random();
  if (bytes.length !== 10) throw new Error('ULID random part needs 10 bytes');
  let bits = 0n;
  for (const byte of bytes) bits = (bits << 8n) | BigInt(byte);
  let randomPart = '';
  for (let i = 0; i < 16; i++) {
    randomPart = ALPHABET[Number(bits & 31n)] + randomPart;
    bits >>= 5n;
  }
  return timePart + randomPart;
}

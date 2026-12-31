// One-time recovery codes for two-factor login: 10 codes of 16 random characters (80 bits each), shown once, stored only
// as SHA-256 hashes. 80 random bits need no slow hash: nobody can guess one back from its hash.
import { createHash, randomInt } from 'node:crypto';

export const RECOVERY_CODE_COUNT = 10;
const CODE_LENGTH = 16;
/** Crockford base32 in lower case: no i, l, o, u, so nothing is mistaken for 1 or 0. */
const ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz';

/** Codes as shown to the user: "abcd-efgh-jkmn-pqrs". */
export function newRecoveryCodes(): string[] {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const chars = Array.from({ length: CODE_LENGTH }, () => ALPHABET[randomInt(ALPHABET.length)]).join('');
    return chars.match(/.{4}/g)!.join('-');
  });
}

/** Ignores case, spaces and dashes; null if what is left cannot be a recovery code. */
export function normalizeRecoveryCode(code: string): string | null {
  const clean = code.toLowerCase().replace(/[\s-]/g, '');
  return clean.length === CODE_LENGTH && [...clean].every((char) => ALPHABET.includes(char)) ? clean : null;
}

/** Hash of a code (as shown or as typed); null if it cannot be one. */
export function hashRecoveryCode(code: string): string | null {
  const clean = normalizeRecoveryCode(code);
  return clean === null ? null : createHash('sha256').update(clean).digest('hex');
}

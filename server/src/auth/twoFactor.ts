// Optional two-factor login (DESIGN.md 4): enrolment, check of a second factor at login, switching off. The TOTP secret is
// stored with the AES-GCM secret box; recovery codes only as hashes. Every function that changes something is meant to
// run inside the caller's write transaction, so a code check and its "used up" mark are one step.
import type { Db } from '../db/db';
import { deleteAllSessions } from '../db/repo/sessions';
import {
  deleteTwoFactor,
  enableTwoFactor,
  getTwoFactor,
  replaceRecoveryCodes,
  saveTwoFactorEnrolment,
  setTwoFactorLastStep,
  useRecoveryCode,
} from '../db/repo/twoFactor';
import { decryptSecret, encryptSecret, type MasterKey } from '../secrets/index';
import { hashRecoveryCode, newRecoveryCodes } from './recoveryCodes';
import { matchTotp, newTotpSecret, normalizeTotpCode, otpauthUri } from './totp';

/** AAD of the stored secret (secret box: owner id + field name). */
const SECRET_OWNER = 'two_factor';
const SECRET_FIELD = 'totp_secret';

/** Longest code accepted (a recovery code with spaces and dashes is about 20 characters). */
const MAX_CODE_LENGTH = 64;

/** A plausible code from a request body (6 digits or a recovery code are checked later). */
export function isCode(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_CODE_LENGTH;
}

export function isTwoFactorOn(db: Db): boolean {
  return getTwoFactor(db)?.enabledAt != null;
}

/** A new secret and its otpauth:// address. Stored only when `store` is true (the demo stores nothing); not active yet. */
export function startEnrolment(db: Db, key: MasterKey, now: Date, store: boolean): { secret: string; uri: string } {
  const secret = newTotpSecret();
  if (store) saveTwoFactorEnrolment(db, encryptSecret(key, SECRET_OWNER, SECRET_FIELD, secret), now.toISOString());
  return { secret, uri: otpauthUri(secret) };
}

/** False when the stored secret was encrypted with another master key: only recovery codes work then. */
export const twoFactorReadable = (db: Db, key: MasterKey): boolean => getTwoFactor(db) === null || storedSecret(db, key) !== null;

/** The secret of the stored row, or null if there is none or it cannot be decrypted (other master key). */
function storedSecret(db: Db, key: MasterKey | null): { secret: string; lastStep: number | null; enabled: boolean } | null {
  const row = getTwoFactor(db);
  if (!row || !key) return null;
  try {
    return { secret: decryptSecret(key, SECRET_OWNER, SECRET_FIELD, row.secretEnc), lastStep: row.lastStep, enabled: row.enabledAt !== null };
  } catch {
    return null;
  }
}

/**
 * Activates a started enrolment if `secret` is the one waiting (the one the user added to the app) and `code` is valid
 * for it, and returns the new recovery codes (shown once). The code's step counts as used.
 * 'replaced': no enrolment waits for this secret (started again elsewhere, or none at all).
 */
export function confirmEnrolment(db: Db, key: MasterKey, secret: string, code: string, now: Date): string[] | 'replaced' | 'wrong_code' {
  const stored = storedSecret(db, key);
  if (!stored || stored.enabled || stored.secret !== secret) return 'replaced';
  const step = matchTotp(stored.secret, code, now, stored.lastStep);
  if (step === null) return 'wrong_code';
  const codes = newRecoveryCodes();
  enableTwoFactor(db, now.toISOString(), step);
  replaceRecoveryCodes(db, codes.map((item) => hashRecoveryCode(item)!));
  return codes;
}

/**
 * Checks a second factor while two-factor login is on: a 6-digit code from the app or a recovery code. A valid one is
 * used up (its time step, or the recovery code itself), so it never works a second time.
 * 'unreadable': an app code that cannot be checked because the stored secret cannot be decrypted (master key missing or
 * changed); it is not a wrong guess, and recovery codes still work.
 */
export function useSecondFactor(db: Db, key: MasterKey | null, code: string, now: Date): 'ok' | 'wrong' | 'unreadable' {
  if (!isTwoFactorOn(db)) return 'wrong';
  const recoveryHash = hashRecoveryCode(code);
  if (recoveryHash !== null) return useRecoveryCode(db, recoveryHash) ? 'ok' : 'wrong';
  if (normalizeTotpCode(code) === null) return 'wrong';
  const stored = storedSecret(db, key);
  if (!stored) return 'unreadable';
  const step = matchTotp(stored.secret, code, now, stored.lastStep);
  if (step === null) return 'wrong';
  setTwoFactorLastStep(db, step);
  return 'ok';
}

/** Answer for an app code the server cannot check (see useSecondFactor). */
export const UNREADABLE_SECRET = {
  error: 'secret_unreadable',
  message: 'The server cannot read the two-factor key (master key missing or changed). Use a recovery code.',
};

/**
 * CLI `disable-2fa` (lost phone): switches two-factor login off (also a started setup) and logs every session out.
 * False when there was nothing to switch off; then nothing changes.
 */
export function disableTwoFactorFromCli(db: Db): boolean {
  return db.transaction(() => {
    if (getTwoFactor(db) === null) return false;
    deleteTwoFactor(db);
    deleteAllSessions(db);
    return true;
  })();
}

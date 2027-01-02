// Password hooks used by the CLI (`set-password`), the first-run setup screen (setup.ts) and the demo start (DESIGN.md 4).
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@wealthview/shared';
import type { Db } from '../db/db';
import { deleteAllPasskeys } from '../db/repo/passkeys';
import { deleteAllSessions } from '../db/repo/sessions';
import { deleteSetting, getSetting, setSetting } from '../db/repo/settings';
import { hashPassword, passwordLength } from './password';

/** Password of the demo database (only valid in demo mode). */
export const DEMO_PASSWORD = 'demo';
/** Setting key of the password hash. */
export const PASSWORD_HASH_SETTING = 'password_hash';
/** Setting key of the setup code, there only until the first password is set (setup.ts). */
export const SETUP_CODE_SETTING = 'setup_code';

/** True once a login password exists. */
export function hasPassword(db: Db): boolean {
  return getSetting(db, PASSWORD_HASH_SETTING) !== null;
}

/** Longest piece whose repetition is refused: "passwordpassword", "1234567890123456". */
const MAX_REPEATED = 10;

function repeatsItself(password: string): boolean {
  const characters = [...password];
  return Array.from({ length: MAX_REPEATED }, (_, index) => index + 1).some((step) => characters.every((character, index) => index < step || character === characters[index - step]));
}

/** Why a password cannot be set, or null when it can (the length rule is skipped only when demo is true). */
export function passwordProblem(password: string, options: { demo: boolean }): string | null {
  if (!options.demo && passwordLength(password) < MIN_PASSWORD_LENGTH) return `The password must have at least ${MIN_PASSWORD_LENGTH} characters`;
  if (password.length === 0) return 'The password must not be empty';
  // Counted like the login counts it (an emoji is 2), so a password that is accepted here can always log in.
  if (password.length > MAX_PASSWORD_LENGTH) return `The password is too long (at most ${MAX_PASSWORD_LENGTH} characters, an emoji counts as 2)`;
  if (!options.demo && repeatsItself(password)) return 'The password just repeats a short sequence, which is easy to guess';
  return null;
}

async function checkedHash(password: string, options: { demo: boolean }): Promise<string> {
  const problem = passwordProblem(password, options);
  if (problem) throw new Error(problem);
  return hashPassword(password);
}

function storeHash(db: Db, hash: string): void {
  setSetting(db, PASSWORD_HASH_SETTING, hash);
  deleteSetting(db, SETUP_CODE_SETTING);
  deleteAllSessions(db);
  // Whoever sets a new password because someone else got in wants them out: a passkey needs no password.
  deleteAllPasskeys(db);
}

/** Validates the password (see passwordProblem), hashes it with scrypt, stores it under PASSWORD_HASH_SETTING and deletes all sessions and passkeys. */
export async function setPassword(db: Db, password: string, options: { demo: boolean }): Promise<void> {
  const hash = await checkedHash(password, options);
  db.transaction(() => {
    storeHash(db, hash);
  })();
}

/**
 * Sets the first password of a fresh instance. False when a password exists by the time the hash is ready (set by the CLI
 * or a parallel setup meanwhile): an existing password is never replaced this way.
 */
export async function setFirstPassword(db: Db, password: string): Promise<boolean> {
  const hash = await checkedHash(password, { demo: false });
  return db
    .transaction(() => {
      if (hasPassword(db)) return false;
      storeHash(db, hash);
      return true;
    })
    .immediate();
}

// First-run setup: a fresh instance has no password yet, so its owner chooses one in the browser.
// A stranger who reaches a freshly started instance first must not be able to take it over, so the setup needs a one-time
// code that only the server log and `wv setup-code` show. It is made once and kept until a password exists, so a restart
// does not make the one just copied useless; it is compared in
// constant time and every attempt goes through the login throttle (per address, plus the global delay that every wrong
// try raises). Once a password exists (set here or with the CLI), the setup route answers 404 for good and /api/health
// stops reporting the setup: the check runs on every request, and no code is made at a start with a password.
import { createHash, randomInt, timingSafeEqual } from 'node:crypto';
import type { FastifyPluginAsync } from 'fastify';
import type { Logger } from '@wealthview/shared';
import { MAX_PASSWORD_LENGTH } from '@wealthview/shared';
import type { Db } from '../db/db';
import { defineRoute } from '../api/define';
import { notFound } from '../notFound';
import { getSetting, setSetting } from '../db/repo/settings';
import { hasPassword, passwordProblem, setFirstPassword, SETUP_CODE_SETTING } from './cliPassword';
import type { LoginChecks } from './index';
import { refusesPlainHttp } from './plainHttp';

/** No 0/O, 1/I/L: the code is read from a log and typed by hand. */
const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** 16 characters of 31: about 79 bits, far out of reach of guessing even without the throttle. */
const CODE_LENGTH = 16;
/** Longer input is refused before anything else. */
const MAX_CODE_INPUT = 64;

/** A new code like "ABCD-EFGH-JKMN-PQRS". */
export function newSetupCode(): string {
  const characters = Array.from({ length: CODE_LENGTH }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]!);
  return characters.join('').match(/.{4}/g)!.join('-');
}

/** The code of this fresh instance, made when there is none yet. */
export function storedSetupCode(db: Db): string {
  const stored = getSetting(db, SETUP_CODE_SETTING);
  if (stored) return stored;
  const code = newSetupCode();
  setSetting(db, SETUP_CODE_SETTING, code);
  return code;
}

/** Upper case without spaces and dashes, so "abcd efgh..." counts like "ABCD-EFGH-...". */
function normalized(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}

/** Constant-time comparison: both sides are hashed first, so length and content never change the time it takes. */
export function sameCode(given: string, expected: string): boolean {
  const digest = (text: string) => createHash('sha256').update(normalized(text)).digest();
  return timingSafeEqual(digest(given), digest(expected));
}

/** The setup code, printed to the log at every start without a password. */
export class SetupCode {
  private readonly code: string;

  constructor(log: Logger, generate: () => string = newSetupCode) {
    this.code = generate();
    log.warn(`First start, no password yet: open WealthView in the browser and enter the setup code ${this.code}`, { setupCode: this.code });
  }

  matches(given: string): boolean {
    return sameCode(given, this.code);
  }
}

/** The setup is open while the server started without a password and none was set since. */
export function setupOpen(db: Db, setupCode: SetupCode | null): boolean {
  return setupCode !== null && !hasPassword(db);
}

interface SetupRouteOptions {
  db: Db;
  /** Null when the server started with a password (or in demo mode): the route answers 404. */
  setupCode: SetupCode | null;
  /** Throttle and login of the auth plugin. */
  checks: LoginChecks;
}

export const setupRoutes: FastifyPluginAsync<SetupRouteOptions> = async (app, { db, setupCode, checks }) => {
  defineRoute(app, 'setup', async (request, reply) => {
    if (!setupCode || !setupOpen(db, setupCode)) return notFound(request, reply);
    if (refusesPlainHttp(request, reply)) return reply;
    const { code, password } = (request.body ?? {}) as { code?: unknown; password?: unknown };
    if (typeof code !== 'string' || code.length > MAX_CODE_INPUT || typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH) {
      return reply.code(400).send({ error: 'bad_request', message: 'A setup code and a password are required' });
    }
    // A password that would be refused costs no attempt: it says nothing about the code.
    const problem = passwordProblem(password, { demo: false });
    if (problem) return reply.code(400).send({ error: 'weak_password', message: `${problem}.` });
    const attempt = await checks.attempt(request, reply);
    if (!attempt) return reply;
    if (!setupCode.matches(code)) {
      checks.failed(request, 'wrong setup code');
      return reply.code(401).send({ error: 'invalid_setup_code', message: 'Wrong setup code' });
    }
    // Someone else (CLI or a parallel setup) set a password meanwhile: the setup is over.
    if (!(await setFirstPassword(db, password))) return notFound(request, reply);
    request.log.info({ ip: request.ip }, 'first password set in the setup screen');
    return checks.logIn(request, reply);
  });
};

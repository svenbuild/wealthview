// Auth plugin (DESIGN.md 4). Registered by server.ts before all other routes, not encapsulated, so its hooks apply to
// every route: session check (401 for every /api route except the public ones of API_ROUTES), sliding
// sessions (30 days, or the browser lock), login with throttle (and the optional second factor), security headers, JSON-only for requests that change
// something.
import fp from 'fastify-plugin';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { API_ROUTES, MAX_PASSWORD_LENGTH } from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { defineRoute } from '../api/define';
import { deleteExpiredSessions, deleteSession, extendSession, findSession } from '../db/repo/sessions';
import { getSetting } from '../db/repo/settings';
import type { MasterKey } from '../secrets/index';
import { PASSWORD_HASH_SETTING } from './cliPassword';
import { knownDevice, newDeviceCookie } from './device';
import { isAway, sessionLength } from './lock';
import { LoginChallenges } from './loginChallenges';
import { passkeyRoutes } from './passkeyRoutes';
import { verifyPassword } from './password';
import {
  clearCookie,
  createSession,
  EXTEND_AFTER_MS,
  hashSessionId,
  findSessionCookie,
  readSessionCookies,
  sessionCookie,
} from './sessions';
import { openedOver, refusesPlainHttp } from './plainHttp';
import { setupRoutes, type SetupCode } from './setup';
import { LoginThrottle, type Attempt } from './throttle';
import { isCode, isTwoFactorOn, UNREADABLE_SECRET, useSecondFactor } from './twoFactor';
import { twoFactorRoutes } from './twoFactorRoutes';

interface AuthOptions {
  db: Db;
  config: Config;
  /** Encrypts the TOTP secret; null: two-factor login cannot be switched on (and a stored secret cannot be read). */
  masterKey: MasterKey | null;
  /** First-run setup code; none when the server started with a password or in demo mode (setup routes answer 404). */
  setupCode?: SetupCode | null;
  /** Tests only: a throttle with a fake clock. */
  throttle?: LoginThrottle;
  /** Tests only: replaces the real wait after a wrong password. */
  sleep?: (ms: number) => Promise<void>;
}

const WRONG_PASSWORD = { error: 'invalid_password', message: 'Wrong password' };

export const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Sent with every response, API and web files alike. */
const SECURITY_HEADERS: Record<string, string> = {
  'content-security-policy': CONTENT_SECURITY_POLICY,
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
  // Other sites of the same domain (another service of the user's server) get no hold of a window and embed no answer.
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
  'strict-transport-security': 'max-age=31536000',
};

const PUBLIC_ROUTES = new Set(
  Object.values(API_ROUTES)
    .filter((route) => route.public)
    .map((route) => `${route.method} ${route.path}`),
);

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const API_PREFIX = /^\/+api(\/|$)/i;

/** Decodes a path; an undecodable one is returned as it is. */
function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

/**
 * True if the request URL could mean an API path in any spelling: as written, percent-decoded, with extra slashes, or as
 * an absolute URL ("GET http://host/api/x"), which is what the router makes of it. Upper case counts too.
 */
function looksLikeApi(url: string): boolean {
  const raw = url.split('?')[0]!;
  try {
    const parsed = new URL(url, 'http://localhost').pathname;
    return [raw, parsed].some((path) => API_PREFIX.test(path) || API_PREFIX.test(decoded(path)));
  } catch {
    return true;
  }
}

/**
 * Everything needs a session except the public routes and the web files. The route the router really matched decides
 * first, so no spelling of a path can turn a protected route into a public one; the spellings of the URL are checked
 * for requests the router did not match (404).
 */
function needsSession(request: FastifyRequest): boolean {
  const method = request.method === 'HEAD' ? 'GET' : request.method;
  const matched = request.routeOptions.url;
  if (matched !== undefined && PUBLIC_ROUTES.has(`${method} ${matched}`)) return false;
  return (matched !== undefined && API_PREFIX.test(matched)) || looksLikeApi(request.url);
}

/** Pages of the web app that work without a session (web/src/screens.ts). */
const PUBLIC_PAGES = new Set(['/login', '/setup']);

/**
 * True when a browser opens a page of the signed-in app and would have sent the session cookie: a navigation (it asks
 * for text/html) to an address without a file ending that is not a public page. The router of the web app ignores case
 * and a slash at the end. A visit that comes from a link on another site carries no SameSite=Strict cookie although the
 * user may be signed in (the app's own requests then carry it), and a browser that does not say where a visit comes
 * from (no Sec-Fetch-Site) cannot be judged: both get the app, which finds out itself.
 */
function opensAppPage(request: FastifyRequest): boolean {
  if (request.method !== 'GET' || looksLikeApi(request.url) || !(request.headers.accept?.includes('text/html') ?? false)) return false;
  const from = request.headers['sec-fetch-site'];
  if (from === undefined || from === 'cross-site') return false;
  // The demo's faked Android shell (?shell=, web/src/app.tsx) shows its update screen before any login.
  if (new URLSearchParams(request.url.split('?')[1] ?? '').has('shell')) return false;
  const pathname = request.url.split('?')[0]!.replace(/\/+$/, '').toLowerCase();
  return !PUBLIC_PAGES.has(pathname) && !/\.[a-z0-9]+$/.test(pathname);
}

function isJson(contentType: string | undefined): boolean {
  return /^application\/json\s*(;|$)/i.test(contentType ?? '');
}

function isKurslisteUpload(request: FastifyRequest): boolean {
  const route = API_ROUTES.uploadKursliste;
  return request.method === route.method && request.routeOptions.url === route.path && /^application\/zip\s*(;|$)/i.test(request.headers['content-type'] ?? '');
}

interface ActiveSession {
  /** Raw session id from the cookie. */
  id: string;
  /** It came in the cookie for plain http and is renewed there. */
  http: boolean;
  expiresAt: Date;
  /**
   * Whether the answer carries the session cookie with the current expiry (so a lost answer after a renewal is made up for
   * by the next one). False for logout, which sends the clearing cookie.
   */
  sendCookie: boolean;
}

/** Checks shared by the login steps and the two-factor settings routes (see twoFactorRoutes.ts). */
export interface LoginChecks {
  /**
   * Validates the password, takes an attempt of the login throttle, waits for the global delay and checks the password.
   * Returns the stored hash it matched and a way to give the attempt back; null when the answer is already sent (bad
   * request, 429, wrong password with `wrongStatus`, or 499 when the client gave up).
   */
  password(request: FastifyRequest, reply: FastifyReply, password: unknown, wrongStatus: 400 | 401): Promise<{ stored: string; release(): void } | null>;
  /**
   * Sends 429 and returns true while too many wrong codes came in from all IPs together under this password hash. Call it
   * right before the code check.
   */
  codesBlocked(request: FastifyRequest, reply: FastifyReply, passwordHash: string): boolean;
  /** Records a wrong code: global delay and the cap on wrong codes. */
  codeFailed(request: FastifyRequest, passwordHash: string): void;
  /** Counts an attempt in the login throttle and waits for the global delay. Null: blocked, the 429 answer is sent. */
  attempt(request: FastifyRequest, reply: FastifyReply): Promise<Extract<Attempt, { allowed: true }> | null>;
  /** Records a wrong secret other than password and code (the setup code): logged, and it raises the global delay. */
  failed(request: FastifyRequest, what: string): void;
  /** Completes a login: a new session with its cookie. */
  logIn(request: FastifyRequest, reply: FastifyReply): { ok: true };
}

export const authPlugin = fp<AuthOptions>(
  async (app, options) => {
    const { db, config, masterKey } = options;
    const setupCode = options.setupCode ?? null;
    const throttle = options.throttle ?? new LoginThrottle();
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    const active = new WeakMap<FastifyRequest, ActiveSession>();
    const challenges = new LoginChallenges(() => config.now().getTime());

    function tooMany(request: FastifyRequest, reply: FastifyReply, retryAfterMs: number, what: string) {
      const seconds = Math.ceil(retryAfterMs / 1000);
      request.log.warn({ ip: request.ip }, `login blocked: too many ${what}`);
      return reply
        .code(429)
        .header('retry-after', String(seconds))
        .send({ error: 'too_many_attempts', message: `Too many ${what}. Try again in ${Math.ceil(seconds / 60)} min.` });
    }

    /** Whom the login limit counts: a browser that logged in before for itself, everybody else by address. */
    const clientOf = (request: FastifyRequest) => {
      const device = knownDevice(request.headers.cookie, getSetting(db, PASSWORD_HASH_SETTING));
      return device === null ? request.ip : `device ${device}`;
    };

    /**
     * Counts an attempt for the request's IP and waits for the global delay. Null: blocked, the 429 answer is sent.
     * Used by every step that checks a password or a code, so none of them can be used to guess faster.
     */
    async function passThrottle(request: FastifyRequest, reply: FastifyReply) {
      const attempt = throttle.begin(clientOf(request));
      if (!attempt.allowed) {
        await tooMany(request, reply, attempt.retryAfterMs, 'attempts');
        return null;
      }
      // Every attempt waits for the global delay first, a correct one too: an answer that comes back early would give a
      // guess away. The delay is 0 unless wrong passwords or codes came in recently.
      const wait = throttle.delay();
      if (wait > 0) await sleep(wait);
      return attempt;
    }

    const checks: LoginChecks = {
      async password(request, reply, password, wrongStatus) {
        if (typeof password !== 'string' || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
          await reply.code(400).send({ error: 'bad_request', message: 'A password is required' });
          return null;
        }
        const attempt = await passThrottle(request, reply);
        if (!attempt) return null;
        const stored = getSetting(db, PASSWORD_HASH_SETTING);
        // A client that gave up (also while queued for the password check) costs no hashing and gets its attempt back.
        const correct = await verifyPassword(password, stored, () => request.socket.destroyed);
        if (correct === null) {
          attempt.release();
          await reply.code(499).send();
          return null;
        }
        if (!correct) {
          request.log.warn({ ip: request.ip }, 'login failed');
          throttle.failed();
          await reply.code(wrongStatus).send(WRONG_PASSWORD);
          return null;
        }
        return { stored: stored!, release: attempt.release };
      },
      codesBlocked(request, reply, passwordHash) {
        const blockedMs = throttle.codesBlockedMs(passwordHash);
        if (blockedMs === 0) return false;
        void tooMany(request, reply, blockedMs, 'wrong codes');
        return true;
      },
      codeFailed(request, passwordHash) {
        request.log.warn({ ip: request.ip }, 'wrong second factor');
        throttle.failed();
        throttle.codeFailed(passwordHash);
      },
      attempt: passThrottle,
      failed(request, what) {
        request.log.warn({ ip: request.ip }, what);
        throttle.failed();
      },
      logIn(request, reply) {
        return finishLogin(request, reply, db.transaction(() => startSession(request)).immediate());
      },
    };

    deleteExpiredSessions(db, config.now().toISOString());

    /** The session of the request's cookie, or null. Deletes an expired one and slides a valid one. */
    function authenticate(request: FastifyRequest, slide: boolean): ActiveSession | null {
      const cookie = findSessionCookie(db, request);
      if (!cookie) return null;
      const { id, http } = cookie;
      const idHash = hashSessionId(id);
      const row = findSession(db, idHash);
      if (!row) return null;
      const now = config.now();
      if (new Date(row.expiresAt).getTime() <= now.getTime()) {
        deleteSession(db, idHash);
        return null;
      }
      let expiresAt = new Date(row.expiresAt);
      const length = sessionLength(db, row.userAgent);
      const slid = new Date(now.getTime() + length);
      // The database is written at most once per EXTEND_AFTER_MS, for a short login more often.
      if (slide && slid.getTime() - expiresAt.getTime() >= Math.min(EXTEND_AFTER_MS, length / 6)) {
        extendSession(db, idHash, slid.toISOString());
        expiresAt = slid;
      }
      return { id, http, expiresAt, sendCookie: slide };
    }

    app.addHook('onRequest', async (request, reply) => {
      if (needsSession(request)) {
        // Logout ends the session, so it is not extended (the clearing cookie must be the only cookie sent). The Android
        // widget asks by itself every half hour: only a person who opens the app keeps the login alive, and with the browser lock on only one who
        // looks at the page.
        const session = authenticate(request, request.routeOptions.url !== API_ROUTES.logout.path && request.headers['x-wealthview-widget'] === undefined && !isAway(db, request));
        if (!session) return reply.code(401).send({ error: 'unauthorized', message: 'Login required' });
        active.set(request, session);
      }
      // Signed out: straight to the login page. Otherwise the app would start, load its script and ask for its data,
      // only to learn from a 401 that it has to go there.
      if (opensAppPage(request) && !authenticate(request, false)) return reply.header('cache-control', 'no-store').redirect('/login');
      // CSRF: next to the SameSite=Strict cookie, everything that changes something must be JSON. The one file upload
      // (the Kursliste zip) must be application/zip: like JSON, a type no cross-site form can send.
      if (!SAFE_METHODS.has(request.method) && !isJson(request.headers['content-type']) && !isKurslisteUpload(request)) {
        return reply.code(415).send({ error: 'unsupported_media_type', message: 'Content-Type must be application/json' });
      }
    });

    app.addHook('onSend', async (request, reply, payload) => {
      // A route may only be stricter about what its answer can load (the papers for the taxes).
      for (const [name, value] of Object.entries(SECURITY_HEADERS)) if (name !== 'content-security-policy' || !reply.hasHeader(name)) reply.header(name, value);
      // The cookie is made when the answer goes out, from the stored expiry of that moment: a slow answer neither brings
      // back a session that was replaced or ended meanwhile (another tab) nor sets an older expiry than a faster one.
      const session = active.get(request);
      const row = session?.sendCookie ? findSession(db, hashSessionId(session.id)) : null;
      if (session && row) reply.header('set-cookie', sessionCookie(session.id, new Date(row.expiresAt), config.now(), session.http));
      // Financial data and login answers are never cached, unless a route decides otherwise.
      if (looksLikeApi(request.url) && !reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
      return payload;
    });

    defineRoute(app, 'login', async (request, reply) => {
      if (refusesPlainHttp(request, reply)) return reply;
      const checked = await checks.password(request, reply, (request.body as { password?: unknown } | null)?.password, 401);
      if (!checked) return reply;
      const { stored } = checked;
      // Hashing takes a while: if the password was replaced meanwhile (CLI), this login is void. The check and the new
      // session are one write transaction, so a replaced password and its deleted sessions cannot be undone by a late login.
      const outcome = db
        .transaction(() => {
          if (getSetting(db, PASSWORD_HASH_SETTING) !== stored) return null;
          // Two-factor login: the password alone gives no session, only a challenge (a text) for the code step.
          return isTwoFactorOn(db) ? challenges.create(stored) : startSession(request);
        })
        .immediate();
      if (!outcome) return reply.code(401).send(WRONG_PASSWORD);
      // A correct password gives its attempt back, so the code step has one. The throttle is reset only once the login is
      // complete, so the password cannot clear counted wrong codes.
      if (typeof outcome === 'string') {
        checked.release();
        return { twoFactorRequired: true, challenge: outcome };
      }
      return finishLogin(request, reply, outcome);
    });

    /** New session for a completed login; replaces the session of the request's cookie, if any. Inside a transaction. */
    function startSession(request: FastifyRequest) {
      const previous = readSessionCookies(request.headers.cookie);
      deleteExpiredSessions(db, config.now().toISOString());
      for (const { id } of previous) deleteSession(db, hashSessionId(id));
      return createSession(db, config, request.headers['user-agent']);
    }

    function finishLogin(request: FastifyRequest, reply: FastifyReply, session: { id: string; expiresAt: Date }) {
      const http = openedOver(request) === 'http';
      throttle.succeeded(clientOf(request));
      reply.header('set-cookie', [sessionCookie(session.id, session.expiresAt, config.now(), http), newDeviceCookie(getSetting(db, PASSWORD_HASH_SETTING)!, http)]);
      return { ok: true as const };
    }

    defineRoute(app, 'loginCode', async (request, reply) => {
      if (refusesPlainHttp(request, reply)) return reply;
      const { challenge, code } = (request.body ?? {}) as { challenge?: unknown; code?: unknown };
      if (typeof challenge !== 'string' || !isCode(code)) {
        return reply.code(400).send({ error: 'bad_request', message: 'A challenge and a code are required' });
      }
      const expired = () => {
        challenges.end(challenge);
        return reply.code(401).send({ error: 'login_expired', message: 'The login expired. Please enter your password again.' });
      };
      // An unknown challenge costs no attempt: it can only come from someone without the password.
      if (!challenges.find(challenge)) return expired();
      const attempt = await passThrottle(request, reply);
      if (!attempt) return reply;
      // From here to the answer nothing waits, so the checks below see every earlier wrong code, also of parallel requests.
      const open = challenges.find(challenge);
      if (!open) return expired();
      // Password changed (CLI) or two-factor login switched off meanwhile: only the password step can start again.
      const stillValid = () => getSetting(db, PASSWORD_HASH_SETTING) === open.passwordHash && isTwoFactorOn(db);
      if (!stillValid()) return expired();
      if (checks.codesBlocked(request, reply, open.passwordHash)) {
        attempt.release();
        return reply;
      }
      // Code check, "used up" mark and the new session are one write transaction: a code cannot complete two logins.
      const outcome = db
        .transaction(() => {
          if (!stillValid()) return 'expired' as const;
          const result = useSecondFactor(db, masterKey, code, config.now());
          return result === 'ok' ? startSession(request) : result;
        })
        .immediate();
      if (outcome === 'expired') return expired();
      if (outcome === 'unreadable') {
        // Nothing was checked, so it costs no attempt: the recovery code it asks for must still get through.
        attempt.release();
        return reply.code(401).send(UNREADABLE_SECRET);
      }
      if (outcome === 'wrong') {
        checks.codeFailed(request, open.passwordHash);
        challenges.failed(challenge);
        return reply.code(401).send({ error: 'invalid_code', message: 'Wrong code' });
      }
      challenges.end(challenge);
      return finishLogin(request, reply, outcome);
    });

    await app.register(twoFactorRoutes, { db, config, masterKey, checks });
    await app.register(passkeyRoutes, { db, config, checks });
    await app.register(setupRoutes, { db, setupCode, checks });

    defineRoute(app, 'logout', async (request, reply) => {
      const cookies = readSessionCookies(request.headers.cookie);
      for (const { id } of cookies) deleteSession(db, hashSessionId(id));
      reply.header('set-cookie', cookies.map(({ http }) => clearCookie(http)));
      return { ok: true };
    });

    defineRoute(app, 'session', async (request) => ({
      authenticated: true,
      expiresAt: active.get(request)!.expiresAt.toISOString(),
    }));
  },
  { name: 'wealthview-auth' },
);

import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { API_ROUTES, type RouteName } from '@wealthview/shared';
import { loadConfig } from '../config';
import { memoryDb } from '../db/testing';
import { deleteAllSessions, deleteSession, extendSession, findSession } from '../db/repo/sessions';
import { setSetting } from '../db/repo/settings';
import { createTestServer } from '../testServer';
import { PASSWORD_HASH_SETTING, setPassword } from './cliPassword';
import { authPlugin, CONTENT_SECURITY_POLICY } from './index';
import { DEVICE_COOKIE } from './device';
import { SESSION_MS } from './lock';
import { hashPassword } from './password';
import type * as PasswordModule from './password';
import { COOKIE_NAME, createSession, EXTEND_AFTER_MS, hashSessionId } from './sessions';
import { cookieOf } from './testSession';
import { LoginThrottle, MAX_ATTEMPTS } from './throttle';

// Lets a test stop a login right after its password was checked (see the rotation test); passes through otherwise.
const gate = vi.hoisted(() => ({ hold: null as Promise<void> | null, reached: () => {} }));
vi.mock('./password', async (importOriginal) => {
  const original = await importOriginal<typeof PasswordModule>();
  return {
    ...original,
    verifyPassword: async (...args: Parameters<typeof original.verifyPassword>) => {
      const result = await original.verifyPassword(...args);
      if (gate.hold) {
        gate.reached();
        await gate.hold;
      }
      return result;
    },
  };
});

const PASSWORD = 'correct horse battery staple';
const JSON_TYPE = { 'content-type': 'application/json' };
const START = Date.parse('2026-06-01T12:00:00.000Z');

/** A small server with only the auth plugin and one protected route, a fake clock and no real waiting. */
async function buildApp(options: { trustProxy?: string | false; withPassword?: boolean; sleep?: (ms: number) => Promise<void> } = {}) {
  const clock = { now: START };
  const config = { ...loadConfig({ WV_DEMO: '1', WV_DATA_DIR: 'unused' }), now: () => new Date(clock.now) };
  const db = memoryDb();
  if (options.withPassword ?? true) setSetting(db, PASSWORD_HASH_SETTING, await hashPassword(PASSWORD, { N: 1024, r: 8, p: 1 }));
  const waits: number[] = [];
  const throttle = new LoginThrottle(() => clock.now);
  const app: FastifyInstance = Fastify({ trustProxy: options.trustProxy ?? false });
  await app.register(authPlugin, {
    db,
    config,
    masterKey: null,
    throttle,
    sleep:
      options.sleep ??
      (async (ms) => {
        waits.push(ms);
      }),
  });
  const hooks = { beforeAnswer: () => {}, loginAnswered: () => {} };
  app.addHook('onSend', async (request) => {
    if (request.url === '/api/auth/login') hooks.loginAnswered();
  });
  app.get('/api/overview', async () => {
    hooks.beforeAnswer();
    return { secret: 'data' };
  });
  app.get('/api/health', async () => ({ ok: true }));
  await app.ready();
  return { app, db, clock, waits, throttle, hooks };
}

type TestApp = Awaited<ReturnType<typeof buildApp>>;

function login(app: FastifyInstance, password: string, extra: { ip?: string; headers?: Record<string, string> } = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { ...JSON_TYPE, ...extra.headers },
    payload: { password },
    remoteAddress: extra.ip ?? '10.1.1.1',
  });
}

const CRLF = '\r\n';

/** Raw HTTP text, for what inject() cannot do: an absolute request target, a client that disconnects. */
function httpText(requestLine: string, extra: { headers?: string[]; body?: string } = {}): string {
  return [requestLine, 'Host: localhost', ...(extra.headers ?? []), 'Connection: close', '', extra.body ?? ''].join(CRLF);
}

async function listenOn(app: FastifyInstance): Promise<number> {
  await app.listen({ host: '127.0.0.1', port: 0 });
  return (app.server.address() as { port: number }).port;
}

/** Sends one raw request to the app on a real port and returns the first line of the answer. */
async function rawRequest(app: FastifyInstance, requestLine: string): Promise<string> {
  const port = await listenOn(app);
  return new Promise<string>((resolve, reject) => {
    const socket = connect(port, '127.0.0.1', () => socket.write(httpText(requestLine)));
    let answer = '';
    socket.on('data', (chunk) => (answer += chunk));
    socket.on('end', () => resolve(answer.split(CRLF)[0]!));
    socket.on('error', reject);
  }).finally(() => app.close());
}

async function sessionCookie(test: TestApp): Promise<string> {
  const response = await login(test.app, PASSWORD);
  expect(response.statusCode).toBe(200);
  return cookieOf(response);
}

describe('session check', () => {
  it('answers 401 for every route that is not public, without a session (route list from shared/api.ts)', async () => {
    const { app } = await createTestServer();
    const protectedRoutes = Object.entries(API_ROUTES).filter(([, route]) => !route.public);
    expect(protectedRoutes.length).toBeGreaterThan(20);
    for (const [name, route] of protectedRoutes) {
      const url = route.path.replace(/:[A-Za-z]+/g, 'x');
      const response = await app.inject({ method: route.method, url, headers: JSON_TYPE, payload: route.method === 'GET' ? undefined : '{}' });
      expect(response.statusCode, `${name} ${route.method} ${route.path}`).toBe(401);
      expect(response.json()).toEqual({ error: 'unauthorized', message: 'Login required' });
    }
  });

  it('answers 401 for every one of them with an expired session, a deleted one, one of another server and the key of a feed', async () => {
    const { app, db, config } = await createTestServer();
    const { app: other, db: otherDb } = await createTestServer();
    const expired = createSession(db, { ...config, now: () => new Date(config.now().getTime() - SESSION_MS) }, 'test').id;
    const deleted = createSession(db, config, 'test').id;
    deleteSession(db, hashSessionId(deleted));
    const foreign = createSession(otherDb, config, 'test').id;
    expect((await other.inject({ url: '/api/auth/session', headers: { cookie: `${COOKIE_NAME}=${foreign}` } })).statusCode).toBe(200);
    for (const [name, route] of Object.entries(API_ROUTES)) {
      if (route.public) continue;
      for (const id of [expired, deleted, foreign]) {
        const response = await app.inject({ method: route.method, url: route.path.replace(/:[a-zA-Z]+/g, '1'), headers: { ...JSON_TYPE, cookie: `${COOKIE_NAME}=${id}`, authorization: `Bearer ${id}` }, payload: route.method === 'GET' ? undefined : '{}' });
        expect(response.statusCode, name).toBe(401);
      }
    }
  });

  it('answers 401 also for unknown, oddly written and encoded API paths', async () => {
    const { app } = await createTestServer();
    for (const url of ['/api', '/api/', '/api/nope', '/API/overview', '/api/%6Fverview', '/api/overview/', '/api/health/x', '/api/auth/login/x']) {
      const response = await app.inject({ method: 'GET', url });
      expect(response.statusCode, url).toBe(401);
    }
  });

  it('answers 401 when the request target is written as an absolute URL or with extra slashes', async () => {
    for (const target of ['http://localhost/api/overview', 'http://example.com/api/overview?x=1', '//api/overview', 'http://localhost//api/overview']) {
      const test = await buildApp();
      expect(await rawRequest(test.app, `GET ${target} HTTP/1.1`), target).toBe('HTTP/1.1 401 Unauthorized');
    }
  });

  it('still serves a public route written as an absolute URL', async () => {
    const test = await buildApp();
    expect(await rawRequest(test.app, 'GET http://localhost/api/health HTTP/1.1')).toBe('HTTP/1.1 200 OK');
  });

  it('lets the public routes through without a session', async () => {
    const { app } = await createTestServer();
    expect((await app.inject({ url: '/api/health' })).statusCode).toBe(200);
    expect((await app.inject({ method: 'HEAD', url: '/api/health' })).statusCode).toBe(200);
    const publicNames = (Object.keys(API_ROUTES) as RouteName[]).filter((name) => API_ROUTES[name].public);
    expect(publicNames.sort()).toEqual(['accountFeed', 'bankCallback', 'health', 'login', 'loginCode', 'passkeyLogin', 'passkeyLoginStart', 'planFeed', 'setup']);
  });

  it('lets a valid session through and rejects a forged, malformed or deleted one', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    const ok = await test.app.inject({ url: '/api/overview', headers: { cookie } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ secret: 'data' });

    const forged = `${COOKIE_NAME}=${'A'.repeat(43)}`;
    for (const bad of [forged, `${COOKIE_NAME}=short`, `${COOKIE_NAME}=`, 'other=value']) {
      expect((await test.app.inject({ url: '/api/overview', headers: { cookie: bad } })).statusCode, bad).toBe(401);
    }
    // The cookie is found among others.
    const mixed = await test.app.inject({ url: '/api/overview', headers: { cookie: `a=1; ${cookie}; b=2` } });
    expect(mixed.statusCode).toBe(200);
  });

  it('stores only the hash of the session id, plus the user agent', async () => {
    const test = await buildApp();
    const response = await login(test.app, PASSWORD, { headers: { 'user-agent': 'TestBrowser/1.0' } });
    const id = cookieOf(response).split('=')[1]!;
    expect(id).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const rows = test.db.prepare('SELECT * FROM session').all() as { id_hash: string; user_agent: string }[];
    expect(rows).toHaveLength(1);
    expect(rows[0]!.id_hash).toBe(hashSessionId(id));
    expect(JSON.stringify(rows)).not.toContain(id);
    expect(rows[0]!.user_agent).toBe('TestBrowser/1.0');
  });

  it('gives every login its own session id', async () => {
    const test = await buildApp();
    expect(await sessionCookie(test)).not.toBe(await sessionCookie(test));
  });

  it('expires a session after 30 days and removes its row', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    test.clock.now = START + SESSION_MS - 1000;
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie } })).statusCode).toBe(200);
    // That request slid the expiry; so a full 30 days after it, the session is over.
    test.clock.now += SESSION_MS;
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie } })).statusCode).toBe(401);
    expect(test.db.prepare('SELECT COUNT(*) AS n FROM session').get()).toEqual({ n: 0 });
  });

  it('writes the new expiry to the database at most once a minute, and sends the cookie with the current expiry every time', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    const idHash = hashSessionId(cookie.split('=')[1]!);
    const firstExpiry = findSession(test.db, idHash)!.expiresAt;

    test.clock.now += EXTEND_AFTER_MS - 1000;
    const early = await test.app.inject({ url: '/api/overview', headers: { cookie } });
    expect(findSession(test.db, idHash)!.expiresAt).toBe(firstExpiry);
    // The cookie still counts down to the stored expiry; a lost answer is made up for by the next one.
    expect(String(early.headers['set-cookie'])).toContain(`${cookie}; Max-Age=${(SESSION_MS - EXTEND_AFTER_MS + 1000) / 1000};`);

    test.clock.now += 2000;
    const later = await test.app.inject({ url: '/api/overview', headers: { cookie } });
    expect(findSession(test.db, idHash)!.expiresAt).toBe(new Date(test.clock.now + SESSION_MS).toISOString());
    expect(String(later.headers['set-cookie'])).toContain(`${cookie}; Max-Age=${SESSION_MS / 1000};`);
  });

  it('answers the Android widget without extending the login', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    const idHash = hashSessionId(cookie.split('=')[1]!);
    const expiry = findSession(test.db, idHash)!.expiresAt;
    test.clock.now += 2 * EXTEND_AFTER_MS;
    const response = await test.app.inject({ url: '/api/overview?range=1M', headers: { cookie, 'x-wealthview-widget': '1' } });
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(findSession(test.db, idHash)!.expiresAt).toBe(expiry);
  });

  it('removes expired sessions of other logins when someone logs in', async () => {
    const test = await buildApp();
    await sessionCookie(test);
    test.clock.now += SESSION_MS + 1000;
    await sessionCookie(test);
    expect(test.db.prepare('SELECT COUNT(*) AS n FROM session').get()).toEqual({ n: 1 });
  });

  it('returns the session state', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    const response = await test.app.inject({ url: '/api/auth/session', headers: { cookie } });
    expect(response.json()).toEqual({ authenticated: true, expiresAt: new Date(START + SESSION_MS).toISOString() });
    expect((await test.app.inject({ url: '/api/auth/session' })).statusCode).toBe(401);
  });
});

describe('login', () => {
  it('logs in with the right password and sets the session cookie with all flags', async () => {
    const test = await buildApp();
    const response = await login(test.app, PASSWORD);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    const line = String(response.headers['set-cookie']);
    expect(line).toMatch(new RegExp(`^${COOKIE_NAME}=[A-Za-z0-9_-]{43}; `));
    expect(line).toContain('HttpOnly');
    expect(line).toContain('Secure');
    expect(line).toContain('SameSite=Strict');
    expect(line).toContain('Path=/');
    expect(line).toContain(`Max-Age=${SESSION_MS / 1000}`);
    expect(line).not.toMatch(/Domain=/i);
  });

  it('refuses a wrong password with 401 and no cookie', async () => {
    const test = await buildApp();
    const response = await login(test.app, 'wrong password');
    expect(response.statusCode).toBe(401);
    expect(response.json()).toEqual({ error: 'invalid_password', message: 'Wrong password' });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(test.db.prepare('SELECT COUNT(*) AS n FROM session').get()).toEqual({ n: 0 });
  });

  it('refuses every login while no password is set, with the same answer as a wrong password', async () => {
    const test = await buildApp({ withPassword: false });
    const response = await login(test.app, 'demo');
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('invalid_password');
  });

  it('rejects a missing, empty, non-text or oversized password with 400, without counting an attempt', async () => {
    const test = await buildApp();
    for (const payload of [{}, { password: '' }, { password: 5 }, { password: null }, { password: 'x'.repeat(1001) }]) {
      const response = await test.app.inject({ method: 'POST', url: '/api/auth/login', headers: JSON_TYPE, payload });
      expect(response.statusCode, JSON.stringify(payload).slice(0, 30)).toBe(400);
    }
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) expect((await login(test.app, 'wrong')).statusCode).toBe(401);
  });

  it('logs out: the session is deleted, the cookie cleared and the old cookie stops working', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    const response = await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...JSON_TYPE, cookie }, payload: {} });
    expect(response.statusCode).toBe(200);
    expect(String(response.headers['set-cookie'])).toContain('Max-Age=0');
    expect(test.db.prepare('SELECT COUNT(*) AS n FROM session').get()).toEqual({ n: 0 });
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie } })).statusCode).toBe(401);
    expect((await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: JSON_TYPE, payload: {} })).statusCode).toBe(401);
  });

  it('keeps other sessions when one logs out', async () => {
    const test = await buildApp();
    const first = await sessionCookie(test);
    const second = await sessionCookie(test);
    await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...JSON_TYPE, cookie: first }, payload: {} });
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie: second } })).statusCode).toBe(200);
  });
});

describe('login without https', () => {
  const over = (origin: string) => ({ headers: { origin } });

  it('gives a page opened over http at home a cookie the browser keeps, and renews and clears that one', async () => {
    const test = await buildApp();
    for (const origin of ['http://192.168.1.20:8080', 'http://nas:8080', 'http://nas.local', 'http://wealth.fritz.box', 'http://[fd12::5]:8080', 'http://localhost:8080']) {
      expect((await login(test.app, PASSWORD, over(origin))).headers['set-cookie']![0], origin).toMatch(/^wv_session=[^;]+; Max-Age=\d+; Path=\/; HttpOnly; SameSite=Strict$/);
    }
    const cookie = cookieOf(await login(test.app, PASSWORD, over('http://192.168.1.20:8080')));
    const headers = { cookie, host: '192.168.1.20:8080' };
    test.clock.now += 2 * EXTEND_AFTER_MS;
    const page = await test.app.inject({ url: '/api/overview', headers });
    expect(page.statusCode).toBe(200);
    expect(cookieOf(page)).toBe(cookie);
    const out = await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...JSON_TYPE, ...headers }, payload: {} });
    expect(out.headers['set-cookie']).toEqual(['wv_session=; Max-Age=0; Path=/; HttpOnly; SameSite=Strict']);
    expect((await test.app.inject({ url: '/api/overview', headers })).statusCode).toBe(401);
  });

  it('keeps the Secure cookie for https and for a request that does not say how the page was opened', async () => {
    const test = await buildApp();
    for (const extra of [over('https://wealth.example.com'), over('https://192.168.1.20'), {}]) {
      expect(String((await login(test.app, PASSWORD, extra)).headers['set-cookie'])).toMatch(/^__Host-wv_session=.*; Secure;/);
    }
  });

  it('refuses http over the internet before it looks at the password, and takes no attempt', async () => {
    const test = await buildApp();
    for (let i = 0; i < MAX_ATTEMPTS + 2; i += 1) {
      const response = await login(test.app, PASSWORD, over(i % 2 ? 'http://wealth.example.com' : 'http://93.184.216.34:8080'));
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('needs_https');
      expect(response.headers['set-cookie']).toBeUndefined();
    }
    expect((await login(test.app, PASSWORD)).statusCode).toBe(200);
  });

  it('does not take the cookie of plain http at an address of the internet', async () => {
    const test = await buildApp();
    const cookie = cookieOf(await login(test.app, PASSWORD, over('http://192.168.1.20')));
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie, host: 'wealth.example.com' } })).statusCode).toBe(401);
  });

  it('finds the live session when the browser also holds a dead one in the Secure cookie (localhost)', async () => {
    const test = await buildApp();
    const old = cookieOf(await login(test.app, PASSWORD));
    deleteAllSessions(test.db);
    const cookie = `${old}; ${cookieOf(await login(test.app, PASSWORD, { headers: { origin: 'http://localhost:8080', cookie: old } }))}`;
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie } })).statusCode).toBe(200);
  });
});

describe('login and sessions, edge cases', () => {
  it('sends only the clearing cookie when logging out, even when the session was due to be extended', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    test.clock.now += 2 * EXTEND_AFTER_MS;
    const response = await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { ...JSON_TYPE, cookie }, payload: {} });
    expect([response.headers['set-cookie']].flat().join()).toBe(`${COOKIE_NAME}=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict`);
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie } })).statusCode).toBe(401);
  });

  it('replaces the session the browser already holds when it logs in again', async () => {
    const test = await buildApp();
    const first = await sessionCookie(test);
    const second = await login(test.app, PASSWORD, { headers: { cookie: first } });
    expect(second.statusCode).toBe(200);
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie: first } })).statusCode).toBe(401);
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie: cookieOf(second) } })).statusCode).toBe(200);
  });

  it('refuses a login whose password was replaced while it was being checked, and creates no session', async () => {
    const test = await buildApp();
    let markReached = () => {};
    const reached = new Promise<void>((resolve) => (markReached = resolve));
    let release = () => {};
    gate.reached = markReached;
    gate.hold = new Promise<void>((resolve) => (release = resolve));
    try {
      const pending = login(test.app, PASSWORD);
      // The password was verified against the old hash; the session is not created yet. Now the owner sets a new password.
      await reached;
      await setPassword(test.db, 'a completely new password', { demo: false });
      gate.hold = null;
      release();
      const response = await pending;
      expect(response.statusCode).toBe(401);
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(test.db.prepare('SELECT COUNT(*) AS n FROM session').get()).toEqual({ n: 0 });
    } finally {
      gate.hold = null;
    }
  });

  it('sends the newest stored expiry when a slow request finishes after a faster one renewed the session', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    const idHash = hashSessionId(cookie.split('=')[1]!);
    // The slow request arrives just before the renewal is due ...
    test.clock.now += EXTEND_AFTER_MS - 1000;
    // ... and while it runs, another request renews the session.
    test.hooks.beforeAnswer = () => {
      test.clock.now += 2000;
      extendSession(test.db, idHash, new Date(test.clock.now + SESSION_MS).toISOString());
    };
    const response = await test.app.inject({ url: '/api/overview', headers: { cookie } });
    expect(String(response.headers['set-cookie'])).toContain(`${cookie}; Max-Age=${SESSION_MS / 1000};`);
  });

  it('does not bring back the cookie of a session that ended while a slow request was answered', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    test.clock.now += 2 * EXTEND_AFTER_MS;
    // The session is renewed when the request arrives; another tab logs in again (which ends it) before the answer goes out.
    test.hooks.beforeAnswer = () => deleteAllSessions(test.db);
    const response = await test.app.inject({ url: '/api/overview', headers: { cookie } });
    expect(response.statusCode).toBe(200);
    expect(response.headers['set-cookie']).toBeUndefined();
  });
});

describe('login throttle in the server', () => {
  it('blocks an IP after 5 failures within 15 minutes, even for the right password, with Retry-After', async () => {
    const test = await buildApp();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) expect((await login(test.app, 'wrong')).statusCode).toBe(401);
    const blocked = await login(test.app, PASSWORD);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().error).toBe('too_many_attempts');
    expect(blocked.headers['retry-after']).toBe('900');
    expect(blocked.headers['set-cookie']).toBeUndefined();
    // Another IP is not affected; after the window this IP may try again.
    expect((await login(test.app, PASSWORD, { ip: '10.2.2.2' })).statusCode).toBe(200);
    test.clock.now += 15 * 60_000;
    expect((await login(test.app, PASSWORD)).statusCode).toBe(200);
  });

  it('stops parallel guesses at the limit as well', async () => {
    const test = await buildApp();
    const answers = await Promise.all(Array.from({ length: 12 }, () => login(test.app, 'wrong')));
    expect(answers.filter((answer) => answer.statusCode === 401)).toHaveLength(MAX_ATTEMPTS);
    expect(answers.filter((answer) => answer.statusCode === 429)).toHaveLength(12 - MAX_ATTEMPTS);
  });

  it('makes every attempt wait for a growing global delay of at most 5 seconds, a correct password included', async () => {
    const test = await buildApp();
    // Different IPs, so the per-IP limit does not interfere. The first wrong password has nothing to wait for.
    for (let attempt = 0; attempt < 9; attempt += 1) await login(test.app, 'wrong', { ip: `10.3.0.${attempt}` });
    expect(test.waits).toEqual([250, 500, 1000, 2000, 4000, 5000, 5000, 5000]);
    // A correct password waits as well, so a fast answer never tells a guess was right ...
    expect((await login(test.app, PASSWORD, { ip: '10.3.1.1' })).statusCode).toBe(200);
    expect(test.waits.at(-1)).toBe(5000);
    // ... and it clears the delay: the next attempt starts over.
    await login(test.app, 'wrong', { ip: '10.3.2.2' });
    await login(test.app, 'wrong', { ip: '10.3.2.3' });
    expect(test.waits.slice(8)).toEqual([5000, 250]);
  });

  it('lets the delay end after a quiet period', async () => {
    const test = await buildApp();
    for (let attempt = 0; attempt < 4; attempt += 1) await login(test.app, 'wrong', { ip: `10.3.3.${attempt}` });
    test.clock.now += 15 * 60_000;
    test.waits.length = 0;
    expect((await login(test.app, PASSWORD, { ip: '10.3.4.4' })).statusCode).toBe(200);
    expect(test.waits).toEqual([]);
  });

  it('never locks the owner out: after many wrong passwords from elsewhere the owner gets in, waiting at most 5 s', async () => {
    const test = await buildApp();
    for (let attempt = 0; attempt < 60; attempt += 1) await login(test.app, 'wrong', { ip: `10.4.${attempt}.1` });
    test.waits.length = 0;
    expect((await login(test.app, PASSWORD, { ip: '10.9.9.9' })).statusCode).toBe(200);
    expect(test.waits).toEqual([5000]);
  });

  it('counts all addresses of one IPv6 /48 network as one client', async () => {
    const test = await buildApp();
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      expect((await login(test.app, 'wrong', { ip: `2001:db8:1:${attempt}::1` })).statusCode).toBe(401);
    }
    expect((await login(test.app, PASSWORD, { ip: '2001:db8:1:ffff::9' })).statusCode).toBe(429);
    expect((await login(test.app, PASSWORD, { ip: '2001:db9::1' })).statusCode).toBe(200);
  });

  it('uses X-Forwarded-For only when the request comes from the configured proxy', async () => {
    const test = await buildApp({ trustProxy: '10.0.0.1' });
    // From the proxy: the forwarded client IP counts, so one client is blocked and another is not.
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) await login(test.app, 'wrong', { ip: '10.0.0.1', headers: { 'x-forwarded-for': '203.0.113.7' } });
    expect((await login(test.app, PASSWORD, { ip: '10.0.0.1', headers: { 'x-forwarded-for': '203.0.113.7' } })).statusCode).toBe(429);
    expect((await login(test.app, PASSWORD, { ip: '10.0.0.1', headers: { 'x-forwarded-for': '203.0.113.8' } })).statusCode).toBe(200);

    // From anyone else: the header is ignored, so rotating it does not give new attempts.
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      await login(test.app, 'wrong', { ip: '198.51.100.9', headers: { 'x-forwarded-for': `203.0.113.${100 + attempt}` } });
    }
    const spoofed = await login(test.app, PASSWORD, { ip: '198.51.100.9', headers: { 'x-forwarded-for': '203.0.113.200' } });
    expect(spoofed.statusCode).toBe(429);
  });

  it('ignores X-Forwarded-For completely when no proxy is configured', async () => {
    const test = await buildApp({ trustProxy: false });
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      await login(test.app, 'wrong', { headers: { 'x-forwarded-for': `203.0.113.${attempt}` } });
    }
    expect((await login(test.app, PASSWORD, { headers: { 'x-forwarded-for': '203.0.113.99' } })).statusCode).toBe(429);
  });
});

describe('login limit of a browser that logged in before', () => {
  const PROXY = '172.18.0.1';
  const deviceOf = (response: Awaited<ReturnType<typeof login>>) => (response.headers['set-cookie'] as string[]).find((line) => line.startsWith(DEVICE_COOKIE))!.split(';')[0]!;

  it('lets the owner in although strangers behind the same address used up all attempts', async () => {
    const test = await buildApp();
    const cookie = deviceOf(await login(test.app, PASSWORD, { ip: PROXY }));
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) await login(test.app, 'wrong', { ip: PROXY });
    expect((await login(test.app, PASSWORD, { ip: PROXY })).statusCode).toBe(429);
    expect((await login(test.app, PASSWORD, { ip: PROXY, headers: { cookie } })).statusCode).toBe(200);
  });

  it('has the same limit, wherever it asks from', async () => {
    const test = await buildApp();
    const cookie = deviceOf(await login(test.app, PASSWORD));
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) expect((await login(test.app, 'wrong', { ip: `10.5.${attempt}.1`, headers: { cookie } })).statusCode).toBe(401);
    expect((await login(test.app, PASSWORD, { ip: '10.6.1.1', headers: { cookie } })).statusCode).toBe(429);
  });

  it('counts by address with an invented cookie, or one from before the password changed', async () => {
    const test = await buildApp();
    const old = deviceOf(await login(test.app, PASSWORD));
    setSetting(test.db, PASSWORD_HASH_SETTING, await hashPassword('another long password', { N: 1024, r: 8, p: 1 }));
    const [id = '', signature = ''] = old.split('=')[1]!.split('.');
    const cookies = [old, `${DEVICE_COOKIE}=${id}`, `${DEVICE_COOKIE}=${id}.`, `${DEVICE_COOKIE}=x.${signature}`, `${DEVICE_COOKIE}=`];
    for (const cookie of cookies) expect((await login(test.app, 'wrong', { ip: PROXY, headers: { cookie } })).statusCode).toBe(401);
    expect((await login(test.app, 'wrong', { ip: PROXY, headers: { cookie: old } })).statusCode).toBe(429);
  });

  it('is kept over plain http in the home network too', async () => {
    const test = await buildApp();
    const headers = { origin: 'http://192.168.1.20:8080', host: '192.168.1.20:8080' };
    const line = ((await login(test.app, PASSWORD, { ip: PROXY, headers })).headers['set-cookie'] as string[])[1]!;
    expect(line).toMatch(/^wv_device=/);
    expect(line).not.toContain('Secure');
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) await login(test.app, 'wrong', { ip: PROXY, headers });
    expect((await login(test.app, PASSWORD, { ip: PROXY, headers: { ...headers, cookie: line.split(';')[0]! } })).statusCode).toBe(200);
  });

  it('opens nothing by itself', async () => {
    const test = await buildApp();
    const cookie = deviceOf(await login(test.app, PASSWORD));
    expect(cookie).toMatch(/^__Host-/);
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie } })).statusCode).toBe(401);
  });
});

describe('login throttle, wiring and abandoned requests', () => {
  it('trusts X-Forwarded-For only from the proxy named in the config of the real server', async () => {
    const config = { ...loadConfig({ WV_DEMO: '1', WV_DATA_DIR: 'unused', WV_TRUST_PROXY: '10.0.0.1' }), webDir: join(tmpdir(), 'wv-no-web') };
    expect(config.trustProxy).toBe('10.0.0.1');
    const { app, inject } = await createTestServer({ config });
    app.get('/api/client-ip', async (request) => ({ ip: request.ip }));
    const clientIp = async (remoteAddress: string, forwarded: string) =>
      (await inject({ url: '/api/client-ip', headers: { 'x-forwarded-for': forwarded }, remoteAddress })).json().ip;
    expect(await clientIp('10.0.0.1', '203.0.113.7')).toBe('203.0.113.7');
    expect(await clientIp('198.51.100.9', '203.0.113.7')).toBe('198.51.100.9');
  });

  /** Sends a login over a real socket; `abandon` closes the connection while the server waits for the delay. */
  async function loginOverSocket(abandon: boolean) {
    let freeTheDelay = () => {};
    let waiting = () => {};
    const isWaiting = new Promise<void>((resolve) => (waiting = resolve));
    const test = await buildApp({
      sleep: async () => {
        waiting();
        await new Promise<void>((resolve) => (freeTheDelay = resolve));
      },
    });
    test.throttle.failed();
    expect(test.throttle.delay()).toBe(250);
    const port = await listenOn(test.app);
    const serverSideClosed = new Promise<void>((resolve) => test.app.server.once('connection', (peer) => peer.once('close', () => resolve())));
    const body = JSON.stringify({ password: 'wrong' });
    const request = httpText('POST /api/auth/login HTTP/1.1', { headers: ['Content-Type: application/json', `Content-Length: ${body.length}`], body });
    const socket = connect(port, '127.0.0.1', () => socket.write(request));
    socket.on('error', () => {});
    await isWaiting;
    if (abandon) {
      socket.destroy();
      await serverSideClosed;
    }
    const isAnswered = new Promise<void>((resolve) => (test.hooks.loginAnswered = resolve));
    freeTheDelay();
    await isAnswered;
    const delayAfter = test.throttle.delay();
    let attemptsLeft = 0;
    while (test.throttle.begin('127.0.0.1').allowed) attemptsLeft += 1;
    socket.destroy();
    await test.app.close();
    return { delayAfter, attemptsLeft };
  }

  it('checks the password of a login that is still waiting after the delay (a wrong one makes the delay longer)', async () => {
    // The wrong password counts against the IP (one of five used) and makes the delay longer.
    expect(await loginOverSocket(false)).toEqual({ delayAfter: 500, attemptsLeft: 4 });
  });

  it('skips the password check when the client is gone after the delay', async () => {
    // Nothing was hashed, so nothing counts: the delay stays and the IP keeps all five attempts.
    expect(await loginOverSocket(true)).toEqual({ delayAfter: 250, attemptsLeft: 5 });
  });
});

describe('JSON only (CSRF)', () => {
  it('rejects POST, PUT and DELETE that are not application/json with 415', async () => {
    const test = await buildApp();
    const cookie = await sessionCookie(test);
    for (const method of ['POST', 'PUT', 'DELETE'] as const) {
      for (const headers of [{ 'content-type': 'text/plain' }, { 'content-type': 'application/x-www-form-urlencoded' }, {}]) {
        const response = await test.app.inject({ method, url: '/api/auth/logout', headers: { ...headers, cookie }, payload: 'password=x' });
        expect(response.statusCode, `${method} ${JSON.stringify(headers)}`).toBe(415);
      }
    }
    // The form post to login is refused as well, and it does not count as an attempt.
    const form = await test.app.inject({ method: 'POST', url: '/api/auth/login', headers: { 'content-type': 'application/x-www-form-urlencoded' }, payload: `password=${PASSWORD}` });
    expect(form.statusCode).toBe(415);
    expect(test.db.prepare('SELECT COUNT(*) AS n FROM session').get()).toEqual({ n: 1 });
    // Neither did the refused form post to login count: all five wrong passwords still get the normal answer.
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) expect((await login(test.app, 'wrong')).statusCode).toBe(401);
  });

  it('accepts JSON with a charset and does not touch GET', async () => {
    const test = await buildApp();
    const response = await test.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      payload: JSON.stringify({ password: PASSWORD }),
    });
    expect(response.statusCode).toBe(200);
    expect((await test.app.inject({ url: '/api/overview', headers: { cookie: cookieOf(response) } })).statusCode).toBe(200);
  });

  it('answers a missing session before the media type', async () => {
    const test = await buildApp();
    const response = await test.app.inject({ method: 'POST', url: '/api/auth/logout', headers: { 'content-type': 'text/plain' }, payload: 'x' });
    expect(response.statusCode).toBe(401);
  });
});

describe('security headers', () => {
  const expected = {
    'x-content-type-options': 'nosniff',
    'referrer-policy': 'no-referrer',
    'x-frame-options': 'DENY',
    'cross-origin-opener-policy': 'same-origin',
    'cross-origin-resource-policy': 'same-origin',
    'content-security-policy': CONTENT_SECURITY_POLICY,
  };

  it('has a strict content security policy', () => {
    expect(CONTENT_SECURITY_POLICY).toContain("default-src 'self'");
    expect(CONTENT_SECURITY_POLICY).toContain("frame-ancestors 'none'");
    expect(CONTENT_SECURITY_POLICY).not.toMatch(/unsafe-|\*|https?:/);
  });

  it('sets the headers on API answers (ok, 401, 404, 415), static files and the app shell', async () => {
    const webDir = mkdtempSync(join(tmpdir(), 'wv-auth-web-'));
    mkdirSync(join(webDir, 'assets'), { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>WealthView</title>');
    writeFileSync(join(webDir, 'assets', 'index-abc123.js'), 'console.log(1)');
    const { app, inject } = await createTestServer({ webDir });
    const responses = [
      await app.inject({ url: '/api/health' }),
      await app.inject({ url: '/api/overview' }),
      await inject({ url: '/api/nope' }),
      await inject({ method: 'POST', url: '/api/auth/logout', headers: { 'content-type': 'text/plain' }, payload: 'x' }),
      await app.inject({ url: '/' }),
      await app.inject({ url: '/performance' }),
      await app.inject({ url: '/assets/index-abc123.js' }),
      await app.inject({ url: '/assets/missing.js', headers: { accept: '*/*' } }),
    ];
    expect(responses.map((response) => response.statusCode)).toEqual([200, 401, 404, 415, 200, 200, 200, 404]);
    for (const response of responses) {
      for (const [name, value] of Object.entries(expected)) expect(response.headers[name], `${response.statusCode} ${response.raw.req.url} ${name}`).toBe(value);
      expect(response.headers['strict-transport-security']).toBeDefined();
    }
  });

  it('keeps API answers out of caches, and leaves the cache rules of web files alone', async () => {
    const webDir = mkdtempSync(join(tmpdir(), 'wv-auth-web-'));
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>WealthView</title>');
    const { app, inject } = await createTestServer({ webDir });
    expect((await app.inject({ url: '/api/health' })).headers['cache-control']).toBe('no-store');
    expect((await inject({ url: '/api/overview' })).headers['cache-control']).toBe('no-store');
    expect((await app.inject({ url: '/' })).headers['cache-control']).toBe('no-cache');
    // Also for another spelling of an API path, and for refusals.
    expect((await app.inject({ url: '/API/overview' })).headers['cache-control']).toBe('no-store');
  });
});

describe('with the full server', () => {
  it('lets the test session through every protected route of the table (none answers 401 or 415)', async () => {
    const { inject } = await createTestServer();
    // Logout ends the test session, so it goes last.
    const protectedRoutes = Object.entries(API_ROUTES)
      .filter(([, route]) => !route.public)
      .sort(([a], [b]) => Number(a === 'logout') - Number(b === 'logout'));
    for (const [name, route] of protectedRoutes) {
      const response = await inject({
        method: route.method,
        url: route.path.replace(/:[A-Za-z]+/g, 'x'),
        headers: JSON_TYPE,
        payload: route.method === 'GET' ? undefined : '{}',
      });
      expect([401, 415], `${name} ${route.method} ${route.path}`).not.toContain(response.statusCode);
    }
  });
});

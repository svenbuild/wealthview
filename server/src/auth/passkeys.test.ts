import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { API_ROUTES } from '@wealthview/shared';
import { loadConfig } from '../config';
import { findSession } from '../db/repo/sessions';
import { listPasskeys } from '../db/repo/passkeys';
import { createTestServer, TEST_DATA_DIR } from '../testServer';
import { setPassword } from './cliPassword';
import { SESSION_MS } from './lock';
import { COOKIE_NAME, createSession, hashSessionId } from './sessions';
import { cookieOf } from './testSession';
import { browserName, CHALLENGE_MS } from './webauthn';

const PASSWORD = 'correct horse battery staple';
const HOST = 'wealth.example.com';
const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';
const APP = 'Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0.0.0 Mobile Safari/537.36';
const b64 = (data: Buffer | string) => Buffer.from(data).toString('base64url');

/** A real server (not the demo, which changes nothing) with a clock that can be moved. */
async function server() {
  const clock = { now: Date.parse('2026-06-01T12:00:00.000Z') };
  const config = { ...loadConfig({ WV_DATA_DIR: TEST_DATA_DIR }), now: () => new Date(clock.now), webDir: '/none' };
  const test = await createTestServer({ config });
  await setPassword(test.db, PASSWORD, { demo: false });
  const call = (name: keyof typeof API_ROUTES, body: unknown, headers: Record<string, string> = {}, path = '') =>
    test.app.inject({
      method: API_ROUTES[name].method,
      url: API_ROUTES[name].path.replace(/\/:\w+$/, '') + path,
      headers: { host: HOST, 'user-agent': CHROME, 'content-type': 'application/json', ...headers },
      payload: API_ROUTES[name].method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
  const signIn = async () => ({ cookie: cookieOf(await call('login', { password: PASSWORD })) });
  return { ...test, config, clock, call, signIn };
}

/** What a phone or a computer does with a passkey. */
class Device {
  readonly id = randomBytes(16);
  readonly keys: { publicKey: KeyObject; privateKey: KeyObject };
  counter = 0;
  constructor(kind: 'ec' | 'rsa' = 'ec') {
    this.keys = kind === 'ec' ? generateKeyPairSync('ec', { namedCurve: 'prime256v1' }) : generateKeyPairSync('rsa', { modulusLength: 2048 });
  }
  private data(type: string, challenge: string, over: { host?: string; origin?: string; flags?: number } = {}) {
    const host = over.host ?? HOST;
    const counter = Buffer.alloc(4);
    counter.writeUInt32BE(this.counter);
    return {
      clientData: Buffer.from(JSON.stringify({ type, challenge, origin: over.origin ?? `https://${host}`, crossOrigin: false })),
      authenticatorData: Buffer.concat([createHash('sha256').update(host).digest(), Buffer.from([over.flags ?? 0x05]), counter]),
    };
  }
  add(challenge: string, over = {}) {
    const { clientData, authenticatorData } = this.data('webauthn.create', challenge, over);
    return { id: b64(this.id), clientDataJSON: b64(clientData), authenticatorData: b64(authenticatorData), publicKey: b64(this.keys.publicKey.export({ format: 'der', type: 'spki' })) };
  }
  logIn(challenge: string, over = {}) {
    const { clientData, authenticatorData } = this.data('webauthn.get', challenge, over);
    const signature = sign('sha256', Buffer.concat([authenticatorData, createHash('sha256').update(clientData).digest()]), this.keys.privateKey);
    return { id: b64(this.id), clientDataJSON: b64(clientData), authenticatorData: b64(authenticatorData), signature: b64(signature) };
  }
}

async function withPasskey(kind: 'ec' | 'rsa' = 'ec') {
  const test = await server();
  const session = await test.signIn();
  const device = new Device(kind);
  const start = (await test.call('startPasskey', { password: PASSWORD }, session)).json();
  expect((await test.call('addPasskey', device.add(start.options.challenge), session)).json()).toEqual({ ok: true });
  const challenge = async () => (await test.call('passkeyLoginStart', {})).json().options.challenge as string;
  return { ...test, session, device, challenge };
}

describe('passkeys', () => {
  it.each(['ec', 'rsa'] as const)('adds one after the password and logs in with it alone (%s)', async (kind) => {
    const { call, device, challenge, clock } = await withPasskey(kind);
    expect((await call('health', null)).json()).toMatchObject({ passkeys: true });
    clock.now += 60_000;
    const answer = await call('passkeyLogin', device.logIn(await challenge()));
    expect(answer.json()).toEqual({ ok: true });
    const session = { cookie: cookieOf(answer) };
    expect((await call('security', null, session)).json()).toEqual({
      passkeys: [{ id: b64(device.id), name: 'Chrome on Windows', host: HOST, createdAt: '2026-06-01T12:00:00.000Z', lastUsedAt: '2026-06-01T12:01:00.000Z' }],
      lockSeconds: null,
    });
  });

  it('says what the browser needs, and names the passkeys that are there', async () => {
    const { call, session, device } = await withPasskey();
    const { options } = (await call('startPasskey', { password: PASSWORD }, session)).json();
    expect(options).toMatchObject({ rp: { id: HOST }, excludeCredentials: [{ type: 'public-key', id: b64(device.id) }], authenticatorSelection: { residentKey: 'required', userVerification: 'required' } });
  });

  it('adds none without the right password, or with a challenge that is not from that step', async () => {
    const { call, session, challenge, db } = await withPasskey();
    expect((await call('startPasskey', { password: 'wrong' }, session)).statusCode).toBe(400);
    const other = new Device();
    for (const bad of [await challenge(), b64(randomBytes(56)), 'x']) expect((await call('addPasskey', other.add(bad), session)).json()).toMatchObject({ error: 'expired' });
    expect(listPasskeys(db)).toHaveLength(1);
  });

  it('takes every challenge once and for five minutes', async () => {
    const { call, device, challenge, clock } = await withPasskey();
    const first = await challenge();
    expect((await call('passkeyLogin', device.logIn(first))).statusCode).toBe(200);
    expect((await call('passkeyLogin', device.logIn(first))).json()).toMatchObject({ error: 'expired' });
    const late = await challenge();
    clock.now += CHALLENGE_MS;
    expect((await call('passkeyLogin', device.logIn(late))).json()).toMatchObject({ error: 'expired' });
  });

  it.each([
    ['another site', { origin: 'https://evil.example.com' }],
    ['a page without https', { origin: `http://${HOST}` }],
    ['the key of another address', { host: 'evil.example.com', origin: `https://${HOST}` }],
    ['a device that did not check who is there', { flags: 0x01 }],
  ])('refuses %s', async (_case, over) => {
    const { call, device, challenge } = await withPasskey();
    expect((await call('passkeyLogin', device.logIn(await challenge(), over))).json()).toMatchObject({ error: 'invalid_passkey' });
  });

  it('refuses a wrong signature, an unknown passkey and a counter that goes back', async () => {
    const { call, device, challenge } = await withPasskey();
    const stranger = new Device();
    const forged = { ...stranger.logIn(await challenge()), id: b64(device.id) };
    expect((await call('passkeyLogin', forged)).json()).toMatchObject({ error: 'invalid_passkey' });
    expect((await call('passkeyLogin', stranger.logIn(await challenge()))).json().message).toContain('was removed');
    device.counter = 7;
    expect((await call('passkeyLogin', device.logIn(await challenge()))).statusCode).toBe(200);
    expect((await call('passkeyLogin', device.logIn(await challenge()))).statusCode).toBe(401);
  });

  it('counts wrong ones like wrong passwords', async () => {
    const { call, challenge } = await withPasskey();
    const stranger = new Device();
    for (let index = 0; index < 5; index++) await call('passkeyLogin', stranger.logIn(await challenge()));
    expect((await call('passkeyLogin', stranger.logIn(await challenge()))).statusCode).toBe(429);
  });

  it('works only at its own address, and not after it was removed or the password was set anew', async () => {
    const test = await withPasskey();
    const { call, device, challenge, db } = test;
    expect((await call('health', null, { host: 'other.example.com' })).json()).toMatchObject({ passkeys: false });
    expect((await call('deletePasskey', {}, test.session, `/${b64(device.id)}`)).statusCode).toBe(200);
    expect((await call('passkeyLogin', device.logIn(await challenge()))).statusCode).toBe(401);

    const again = await withPasskey();
    await setPassword(again.db, `${PASSWORD} 2`, { demo: false });
    expect(listPasskeys(again.db)).toEqual([]);
    expect(listPasskeys(db)).toEqual([]);
  });

  it('changes nothing in the demo', async () => {
    const { inject } = await createTestServer();
    for (const [method, url, payload] of [['POST', '/api/auth/passkeys/start', { password: 'demo' }], ['PUT', '/api/auth/lock', { seconds: 60 }], ['DELETE', '/api/auth/passkeys/x', {}]] as const)
      expect((await inject({ method, url, payload })).json()).toMatchObject({ error: 'demo' });
  });

  it('names the browser', () => {
    expect([CHROME, APP, 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1', 'Mozilla/5.0 (X11; Linux x86_64; rv:146.0) Gecko/20100101 Firefox/146.0', undefined].map(browserName)).toEqual([
      'Chrome on Windows',
      'Chrome on Android',
      'Safari on iPhone',
      'Firefox on Linux',
      'Browser',
    ]);
  });
});

describe('browser lock', () => {
  const ask = (test: Awaited<ReturnType<typeof server>>, session: Record<string, string>, more: Record<string, string> = {}) => test.call('session', null, { ...session, ...more }).then((answer) => answer.statusCode);

  it('ends a browser login after the picked time without use, and use keeps it', async () => {
    const test = await server();
    const session = await test.signIn();
    expect((await test.call('setLock', { seconds: 300 }, session)).json()).toEqual({ ok: true });
    for (let index = 0; index < 5; index++) {
      test.clock.now += 200_000;
      expect(await ask(test, session)).toBe(200);
    }
    test.clock.now += 300_000;
    expect(await ask(test, session)).toBe(401);
    // A new login has the same time from the start.
    const next = await test.signIn();
    test.clock.now += 300_000;
    expect(await ask(test, next)).toBe(401);
  });

  it('is not kept alive by a page nobody looks at', async () => {
    const test = await server();
    const session = await test.signIn();
    await test.call('setLock', { seconds: 60 }, session);
    test.clock.now += 40_000;
    expect(await ask(test, session, { 'x-wealthview-away': '1' })).toBe(200);
    test.clock.now += 25_000;
    expect(await ask(test, session)).toBe(401);
  });

  it('reaches the other browsers at once, but not the Android app', async () => {
    const test = await server();
    const session = await test.signIn();
    const other = createSession(test.db, test.config, CHROME);
    const app = createSession(test.db, test.config, APP);
    await test.call('setLock', { seconds: 60 }, session);
    test.clock.now += 61_000;
    expect(await ask(test, { cookie: `${COOKIE_NAME}=${other.id}` })).toBe(401);
    expect(await ask(test, { cookie: `${COOKIE_NAME}=${app.id}` })).toBe(200);
  });

  it('switched off, the login lasts 30 days again', async () => {
    const test = await server();
    const session = await test.signIn();
    await test.call('setLock', { seconds: 60 }, session);
    await test.call('setLock', { seconds: null }, session);
    await ask(test, session);
    const id = session.cookie.split('=')[1]!;
    expect(findSession(test.db, hashSessionId(id))!.expiresAt).toBe(new Date(test.clock.now + SESSION_MS).toISOString());
  });

  it('takes only the offered times', async () => {
    const test = await server();
    const session = await test.signIn();
    for (const seconds of [0, 1, -60, '60', undefined, 1e9]) expect((await test.call('setLock', { seconds }, session)).statusCode).toBe(400);
  });
});

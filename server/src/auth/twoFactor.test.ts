import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';
import type { RouteName } from '@wealthview/shared';
import { API_ROUTES } from '@wealthview/shared';
import { loadConfig } from '../config';
import { memoryDb } from '../db/testing';
import { findSession } from '../db/repo/sessions';
import { setSetting } from '../db/repo/settings';
import { getTwoFactor } from '../db/repo/twoFactor';
import { decryptSecret, generateMasterKey, type MasterKey } from '../secrets/index';
import { PASSWORD_HASH_SETTING, setPassword } from './cliPassword';
import { authPlugin } from './index';
import { CHALLENGE_MS } from './loginChallenges';
import { hashPassword } from './password';
import { hashSessionId } from './sessions';
import { LoginThrottle, MAX_CODE_FAILURES_PER_HOUR } from './throttle';
import { cookieOf } from './testSession';
import { base32Decode, hotp, timeStep } from './totp';
import { disableTwoFactorFromCli, isTwoFactorOn, useSecondFactor } from './twoFactor';

const PASSWORD = 'correct horse battery staple';
const START = Date.parse('2026-06-01T12:00:00.000Z');
const IP = '10.2.2.2';

async function buildApp(options: { demo?: boolean; masterKey?: MasterKey | null } = {}) {
  const clock = { now: START };
  const env = { WV_DATA_DIR: 'unused', ...(options.demo ? { WV_DEMO: '1' } : {}) };
  const config = { ...loadConfig(env), now: () => new Date(clock.now) };
  const db = memoryDb();
  setSetting(db, PASSWORD_HASH_SETTING, await hashPassword(PASSWORD, { N: 1024, r: 8, p: 1 }));
  const masterKey = options.masterKey === undefined ? generateMasterKey() : options.masterKey;
  const waits: number[] = [];
  /** Run in the middle of a request: while it waits for the global delay, and just before its handler. */
  const during = { wait: () => {}, handler: () => {} };
  const app = Fastify();
  const sleep = async (ms: number) => {
    waits.push(ms);
    during.wait();
  };
  await app.register(authPlugin, { db, config, masterKey, throttle: new LoginThrottle(() => clock.now), sleep });
  app.addHook('preHandler', async () => during.handler());
  app.get('/api/overview', async () => ({ secret: 'data' }));
  await app.ready();

  const send = (name: RouteName, body?: object, extra: { cookie?: string; ip?: string } = {}) => {
    const route = API_ROUTES[name];
    return app.inject({
      method: route.method,
      url: route.path,
      headers: { 'content-type': 'application/json', ...(extra.cookie ? { cookie: extra.cookie } : {}) },
      payload: route.method === 'GET' ? undefined : (body ?? {}),
      remoteAddress: extra.ip ?? IP,
    });
  };
  const overview = (cookie: string) => app.inject({ url: '/api/overview', headers: { cookie } });
  /** A login that needs no code (two-factor login off): its session cookie. */
  const passwordSession = async (ip = IP) => {
    const response = await send('login', { password: PASSWORD }, { ip });
    expect(response.statusCode).toBe(200);
    return cookieOf(response);
  };
  return { app, db, clock, config, masterKey, waits, during, send, overview, passwordSession };
}

type TestApp = Awaited<ReturnType<typeof buildApp>>;

/** Uses up the wrong codes of an hour, each from another address (`network`.0, `network`.1, ...), so no per-IP limit is reached. */
async function failCodes(test: TestApp, network: string): Promise<void> {
  for (let i = 0; i < MAX_CODE_FAILURES_PER_HOUR; i += 1) {
    const ip = `${network}.${i}`;
    expect((await test.send('loginCode', { challenge: await challengeOf(test, ip), code: '000000' }, { ip })).json().error).toBe('invalid_code');
  }
}

/** The app code for the test clock, `offset` steps away. */
function codeAt(test: TestApp, secret: string, offset = 0): string {
  return hotp(base32Decode(secret), timeStep(new Date(test.clock.now)) + offset);
}

/** Switches two-factor login on through the routes; moves the clock to the next step, so the next code is unused. */
async function enable(test: TestApp) {
  const cookie = await test.passwordSession();
  const { secret } = (await test.send('startTwoFactor', {}, { cookie })).json() as { secret: string };
  const confirmed = await test.send('confirmTwoFactor', { secret, code: codeAt(test, secret) }, { cookie });
  expect(confirmed.statusCode).toBe(200);
  test.clock.now += 30_000;
  return { cookie, secret, recoveryCodes: (confirmed.json() as { recoveryCodes: string[] }).recoveryCodes };
}

async function challengeOf(test: TestApp, ip = IP): Promise<string> {
  const response = await test.send('login', { password: PASSWORD }, { ip });
  expect(response.statusCode).toBe(200);
  const body = response.json() as { twoFactorRequired: true; challenge: string };
  expect(body.twoFactorRequired).toBe(true);
  return body.challenge;
}

describe('enrolment', () => {
  it('is off at first and available with a master key', async () => {
    const test = await buildApp();
    const cookie = await test.passwordSession();
    expect((await test.send('twoFactor', undefined, { cookie })).json()).toEqual({ enabled: false, recoveryCodesLeft: 0, available: true });
  });

  it('start returns a secret and otpauth address, stores the secret encrypted and is not active yet', async () => {
    const test = await buildApp();
    const cookie = await test.passwordSession();
    const response = await test.send('startTwoFactor', {}, { cookie });
    expect(response.statusCode).toBe(200);
    const { secret, uri } = response.json() as { secret: string; uri: string };
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(new URL(uri).searchParams.get('secret')).toBe(secret);
    const row = getTwoFactor(test.db)!;
    expect(row.enabledAt).toBeNull();
    expect(row.secretEnc.toString('latin1')).not.toContain(secret);
    expect(decryptSecret(test.masterKey!, 'two_factor', 'totp_secret', row.secretEnc)).toBe(secret);
    // Not active: the password alone still logs in.
    expect((await test.send('login', { password: PASSWORD })).json()).toEqual({ ok: true });
  });

  it('confirm activates only with a valid code and returns 10 recovery codes, stored as hashes only', async () => {
    const test = await buildApp();
    const cookie = await test.passwordSession();
    const { secret } = (await test.send('startTwoFactor', {}, { cookie })).json() as { secret: string };
    const wrong = await test.send('confirmTwoFactor', { secret, code: codeAt(test, secret, 3) }, { cookie });
    expect(wrong.statusCode).toBe(400);
    expect(wrong.json().error).toBe('invalid_code');
    expect(isTwoFactorOn(test.db)).toBe(false);

    const ok = await test.send('confirmTwoFactor', { secret, code: codeAt(test, secret) }, { cookie });
    expect(ok.statusCode).toBe(200);
    const { recoveryCodes } = ok.json() as { recoveryCodes: string[] };
    expect(recoveryCodes).toHaveLength(10);
    expect((await test.send('twoFactor', undefined, { cookie })).json()).toEqual({ enabled: true, recoveryCodesLeft: 10, available: true });
    const stored = (test.db.prepare('SELECT code_hash FROM recovery_code').all() as { code_hash: string }[]).map((row) => row.code_hash);
    expect(stored).toHaveLength(10);
    for (const code of recoveryCodes) expect(stored.some((hash) => hash.includes(code.replace(/-/g, '')))).toBe(false);
  });

  it('confirm ends every other session and keeps the own one', async () => {
    const test = await buildApp();
    const other = await test.passwordSession('10.9.9.9');
    const { cookie } = await enable(test);
    expect((await test.overview(cookie)).statusCode).toBe(200);
    expect((await test.overview(other)).statusCode).toBe(401);
  });

  it('refuses start and confirm while it is on, and confirm without a started enrolment', async () => {
    const test = await buildApp();
    const fresh = await test.passwordSession();
    expect((await test.send('confirmTwoFactor', { secret: 'JBSWY3DPEHPK3PXP', code: '123456' }, { cookie: fresh })).json().error).toBe('setup_replaced');
    expect((await test.send('confirmTwoFactor', { code: '123456' }, { cookie: fresh })).statusCode).toBe(400);
    const { cookie, secret } = await enable(test);
    const before = getTwoFactor(test.db)!.secretEnc;
    expect((await test.send('startTwoFactor', {}, { cookie })).json().error).toBe('already_on');
    expect((await test.send('confirmTwoFactor', { secret, code: codeAt(test, secret) }, { cookie })).json().error).toBe('already_on');
    expect(getTwoFactor(test.db)!.secretEnc.equals(before)).toBe(true);
  });

  it('says so when the setup was started again elsewhere, instead of "wrong code"', async () => {
    const test = await buildApp();
    const cookie = await test.passwordSession();
    const first = ((await test.send('startTwoFactor', {}, { cookie })).json() as { secret: string }).secret;
    const second = ((await test.send('startTwoFactor', {}, { cookie })).json() as { secret: string }).secret;
    const stale = await test.send('confirmTwoFactor', { secret: first, code: codeAt(test, first) }, { cookie });
    expect(stale.statusCode).toBe(409);
    expect(stale.json().error).toBe('setup_replaced');
    expect((await test.send('confirmTwoFactor', { secret: second, code: codeAt(test, second) }, { cookie })).statusCode).toBe(200);
  });

  it('refuses to switch on for a session that ended while the request waited', async () => {
    const test = await buildApp();
    const cookie = await test.passwordSession();
    const { secret } = (await test.send('startTwoFactor', {}, { cookie })).json() as { secret: string };
    // The session is gone by the time the confirmation is written (e.g. a password change on the CLI).
    test.during.handler = () => void test.db.prepare('DELETE FROM session').run();
    const response = await test.send('confirmTwoFactor', { secret, code: codeAt(test, secret) }, { cookie });
    expect(response.statusCode).toBe(401);
    expect(isTwoFactorOn(test.db)).toBe(false);
  });

  it('stores no new key for a session that ended while the request waited', async () => {
    const test = await buildApp();
    const cookie = await test.passwordSession();
    test.during.handler = () => void test.db.prepare('DELETE FROM session').run();
    expect((await test.send('startTwoFactor', {}, { cookie })).statusCode).toBe(401);
    expect(getTwoFactor(test.db)).toBeNull();
  });

  it('cannot be switched on without a master key', async () => {
    const test = await buildApp({ masterKey: null });
    const cookie = await test.passwordSession();
    expect((await test.send('twoFactor', undefined, { cookie })).json().available).toBe(false);
    const response = await test.send('startTwoFactor', {}, { cookie });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('no_master_key');
  });
});

describe('login with two-factor login on', () => {
  it('creates no session after the password, only after a valid code', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    const sessions = () => (test.db.prepare('SELECT COUNT(*) AS count FROM session').get() as { count: number }).count;
    const sessionsBefore = sessions();
    const step1 = await test.send('login', { password: PASSWORD });
    expect(step1.headers['set-cookie']).toBeUndefined();
    expect(sessions()).toBe(sessionsBefore);
    const { challenge } = step1.json() as { challenge: string };

    const step2 = await test.send('loginCode', { challenge, code: codeAt(test, secret) });
    expect(step2.statusCode).toBe(200);
    expect(step2.json()).toEqual({ ok: true });
    const cookie = cookieOf(step2);
    expect((await test.overview(cookie)).statusCode).toBe(200);
    expect(sessions()).toBe(sessionsBefore + 1);
  });

  it('accepts the neighbouring step but no code twice (replay), also not the one used to confirm', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    // The confirm code belongs to the previous step: it is still in the window, but used.
    const confirmCode = codeAt(test, secret, -1);
    expect((await test.send('loginCode', { challenge: await challengeOf(test), code: confirmCode })).json().error).toBe('invalid_code');

    const code = codeAt(test, secret, 1);
    expect((await test.send('loginCode', { challenge: await challengeOf(test), code })).statusCode).toBe(200);
    const again = await test.send('loginCode', { challenge: await challengeOf(test), code });
    expect(again.statusCode).toBe(401);
    expect(again.json().error).toBe('invalid_code');
    // The current step is before the used one now: refused too.
    expect((await test.send('loginCode', { challenge: await challengeOf(test), code: codeAt(test, secret) })).statusCode).toBe(401);
  });

  it('ends a challenge after 3 wrong codes, so even the right code needs the password again', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    const challenge = await challengeOf(test);
    for (let i = 0; i < 3; i += 1) expect((await test.send('loginCode', { challenge, code: '000000' }, { ip: `10.3.0.${i}` })).json().error).toBe('invalid_code');
    const late = await test.send('loginCode', { challenge, code: codeAt(test, secret) }, { ip: '10.3.0.9' });
    expect(late.statusCode).toBe(401);
    expect(late.json().error).toBe('login_expired');
  });

  it('counts every code in the login throttle of the IP; a correct password does not reset it', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    const attacker = '10.6.6.6';
    // Password right, code wrong: five codes per IP, then everything from this IP is blocked.
    for (let i = 0; i < 5; i += 1) {
      const challenge = await challengeOf(test, attacker);
      expect((await test.send('loginCode', { challenge, code: '000000' }, { ip: attacker })).json().error).toBe('invalid_code');
    }
    const blocked = await test.send('login', { password: PASSWORD }, { ip: attacker });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.headers['retry-after']).toBeDefined();
    // Wrong codes raise the global delay that every attempt waits for.
    expect(test.waits.at(-1)).toBeGreaterThan(0);
    // Another address is not blocked and gets in with a valid code.
    expect((await test.send('loginCode', { challenge: await challengeOf(test, '10.6.6.7'), code: codeAt(test, secret) }, { ip: '10.6.6.7' })).statusCode).toBe(200);
  });

  it('lets the owner finish the code step after 4 wrong passwords', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    for (let i = 0; i < 4; i += 1) expect((await test.send('login', { password: 'typo typo typo typo' })).statusCode).toBe(401);
    const response = await test.send('loginCode', { challenge: await challengeOf(test), code: codeAt(test, secret) });
    expect(response.statusCode).toBe(200);
  });

  it('stops checking codes after 10 wrong ones in an hour from all IPs together', async () => {
    const test = await buildApp();
    const { secret, recoveryCodes } = await enable(test);
    await failCodes(test, '10.7.0');
    const challenge = await challengeOf(test, '10.7.1.1');
    const blocked = await test.send('loginCode', { challenge, code: codeAt(test, secret) }, { ip: '10.7.1.1' });
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json().message).toMatch(/Too many wrong codes/);
    // Blocked checks give their per-IP attempt back: this address still gets the cap answer, not the IP limit.
    for (let i = 0; i < 5; i += 1) {
      const again = await test.send('loginCode', { challenge, code: codeAt(test, secret) }, { ip: '10.7.1.1' });
      expect(again.json().message).toMatch(/Too many wrong codes/);
    }
    // A recovery code is not checked either, and is not used up.
    expect((await test.send('loginCode', { challenge, code: recoveryCodes[0]! }, { ip: '10.7.1.1' })).statusCode).toBe(429);
    test.clock.now += 60 * 60_000;
    expect((await test.send('loginCode', { challenge: await challengeOf(test, '10.7.1.2'), code: recoveryCodes[0]! }, { ip: '10.7.1.2' })).statusCode).toBe(200);
  });

  it('lifts the cap on wrong codes at once when the password is changed (CLI)', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    await failCodes(test, '10.8.0');
    expect((await test.send('loginCode', { challenge: await challengeOf(test, '10.8.1.1'), code: codeAt(test, secret) }, { ip: '10.8.1.1' })).statusCode).toBe(429);
    const newPassword = 'a completely new password';
    await setPassword(test.db, newPassword, { demo: false });
    const step1 = await test.send('login', { password: newPassword }, { ip: '10.8.1.2' });
    const { challenge } = step1.json() as { challenge: string };
    expect((await test.send('loginCode', { challenge, code: codeAt(test, secret) }, { ip: '10.8.1.2' })).statusCode).toBe(200);
  });

  it('sends an open login back to the password after a password change, even while codes are blocked', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    await failCodes(test, '10.10.0');
    const open = await challengeOf(test, '10.10.1.1');
    await setPassword(test.db, 'a completely new password', { demo: false });
    const response = await test.send('loginCode', { challenge: open, code: codeAt(test, secret) }, { ip: '10.10.1.1' });
    expect(response.json().error).toBe('login_expired');
  });

  it('lets a recovery code through after an app code it could not check, from the same address', async () => {
    const test = await buildApp();
    const { secret, recoveryCodes } = await enable(test);
    test.db.prepare('UPDATE two_factor SET secret_enc = ?').run(Buffer.alloc(40, 7));
    for (let i = 0; i < 4; i += 1) expect((await test.send('login', { password: 'typo typo typo typo' })).statusCode).toBe(401);
    const challenge = await challengeOf(test);
    expect((await test.send('loginCode', { challenge, code: codeAt(test, secret) })).json().error).toBe('secret_unreadable');
    expect((await test.send('loginCode', { challenge, code: recoveryCodes[0]! })).statusCode).toBe(200);
  });

  it('does not count app codes it cannot check (unreadable secret); recovery codes still work', async () => {
    const test = await buildApp();
    const { secret, recoveryCodes } = await enable(test);
    test.db.prepare('UPDATE two_factor SET secret_enc = ?').run(Buffer.alloc(40, 7));
    for (let i = 0; i <= MAX_CODE_FAILURES_PER_HOUR; i += 1) {
      const ip = `10.11.0.${i}`;
      const response = await test.send('loginCode', { challenge: await challengeOf(test, ip), code: codeAt(test, secret) }, { ip });
      expect(response.statusCode).toBe(401);
      expect(response.json().error).toBe('secret_unreadable');
    }
    expect((await test.send('loginCode', { challenge: await challengeOf(test, '10.11.1.1'), code: recoveryCodes[0]! }, { ip: '10.11.1.1' })).statusCode).toBe(200);
  });

  it('charges no attempt for an unknown challenge', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    for (let i = 0; i < 6; i += 1) expect((await test.send('loginCode', { challenge: 'B'.repeat(43), code: '000000' })).json().error).toBe('login_expired');
    expect((await test.send('loginCode', { challenge: await challengeOf(test), code: codeAt(test, secret) })).statusCode).toBe(200);
  });

  it('logs in once with each recovery code', async () => {
    const test = await buildApp();
    const { recoveryCodes, cookie } = await enable(test);
    const code = recoveryCodes[0]!.toUpperCase();
    const first = await test.send('loginCode', { challenge: await challengeOf(test), code });
    expect(first.statusCode).toBe(200);
    expect((await test.send('twoFactor', undefined, { cookie: cookieOf(first) })).json().recoveryCodesLeft).toBe(9);
    const second = await test.send('loginCode', { challenge: await challengeOf(test), code });
    expect(second.json().error).toBe('invalid_code');
    expect((await test.overview(cookie)).statusCode).toBe(200);
  });

  it('lets a challenge expire after 5 minutes', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    const challenge = await challengeOf(test);
    test.clock.now += CHALLENGE_MS;
    const response = await test.send('loginCode', { challenge, code: codeAt(test, secret) });
    expect(response.statusCode).toBe(401);
    expect(response.json().error).toBe('login_expired');
  });

  it('voids a challenge when the password was changed meanwhile (CLI)', async () => {
    const test = await buildApp();
    const { secret } = await enable(test);
    const challenge = await challengeOf(test);
    await setPassword(test.db, 'a completely new password', { demo: false });
    expect((await test.send('loginCode', { challenge, code: codeAt(test, secret) })).json().error).toBe('login_expired');
  });

  it('answers 400 for a malformed code step and 401 for an unknown challenge', async () => {
    const test = await buildApp();
    await enable(test);
    expect((await test.send('loginCode', { challenge: 'x' })).statusCode).toBe(400);
    expect((await test.send('loginCode', { code: '123456' })).statusCode).toBe(400);
    expect((await test.send('loginCode', { challenge: 'x', code: '1'.repeat(65) })).statusCode).toBe(400);
    expect((await test.send('loginCode', { challenge: 'A'.repeat(43), code: '123456' })).json().error).toBe('login_expired');
  });

  it('still takes recovery codes when the master key is missing', async () => {
    const test = await buildApp();
    const { secret, recoveryCodes } = await enable(test);
    const now = new Date(test.clock.now);
    expect(useSecondFactor(test.db, null, codeAt(test, secret), now)).toBe('unreadable');
    expect(useSecondFactor(test.db, null, recoveryCodes[1]!, now)).toBe('ok');
    expect(useSecondFactor(test.db, null, '12345', now)).toBe('wrong');
  });
});

describe('disable', () => {
  it('needs the right password and a valid code, then ends other sessions and the password alone logs in again', async () => {
    const test = await buildApp();
    const { cookie, secret } = await enable(test);
    const other = cookieOf(await test.send('loginCode', { challenge: await challengeOf(test, '10.8.8.8'), code: codeAt(test, secret) }, { ip: '10.8.8.8' }));
    test.clock.now += 30_000;

    const wrongPassword = await test.send('disableTwoFactor', { password: 'not the password', code: codeAt(test, secret) }, { cookie });
    expect(wrongPassword.statusCode).toBe(400);
    expect(wrongPassword.json().error).toBe('invalid_password');
    const wrongCode = await test.send('disableTwoFactor', { password: PASSWORD, code: '000000' }, { cookie });
    expect(wrongCode.json().error).toBe('invalid_code');
    expect(isTwoFactorOn(test.db)).toBe(true);

    const ok = await test.send('disableTwoFactor', { password: PASSWORD, code: codeAt(test, secret) }, { cookie });
    expect(ok.statusCode).toBe(200);
    expect(getTwoFactor(test.db)).toBeNull();
    expect(test.db.prepare('SELECT COUNT(*) AS count FROM recovery_code').get()).toEqual({ count: 0 });
    expect((await test.overview(cookie)).statusCode).toBe(200);
    expect((await test.overview(other)).statusCode).toBe(401);
    expect((await test.send('login', { password: PASSWORD }, { ip: '10.4.4.4' })).json()).toEqual({ ok: true });
  });

  it('takes a recovery code instead of the app code', async () => {
    const test = await buildApp();
    const { cookie, recoveryCodes } = await enable(test);
    expect((await test.send('disableTwoFactor', { password: PASSWORD, code: recoveryCodes[2]! }, { cookie })).statusCode).toBe(200);
    expect(isTwoFactorOn(test.db)).toBe(false);
  });

  it('counts wrong codes in the cap from all IPs together', async () => {
    const test = await buildApp();
    const { cookie, secret } = await enable(test);
    for (let i = 0; i < MAX_CODE_FAILURES_PER_HOUR; i += 1) {
      const ip = `10.9.0.${i}`;
      expect((await test.send('disableTwoFactor', { password: PASSWORD, code: '000000' }, { cookie, ip })).json().error).toBe('invalid_code');
    }
    expect((await test.send('disableTwoFactor', { password: PASSWORD, code: codeAt(test, secret) }, { cookie, ip: '10.9.1.1' })).statusCode).toBe(429);
    expect(isTwoFactorOn(test.db)).toBe(true);
    // Blocked requests give their per-IP attempt back.
    for (let i = 0; i < 5; i += 1) {
      const again = await test.send('disableTwoFactor', { password: PASSWORD, code: codeAt(test, secret) }, { cookie, ip: '10.9.1.1' });
      expect(again.json().message).toMatch(/Too many wrong codes/);
    }
  });

  it('answers "off" without counting a wrong code when another tab switched it off meanwhile', async () => {
    const test = await buildApp();
    const { cookie, secret } = await enable(test);
    // A wrong password first, so the next request waits for the global delay; two-factor login goes off during that wait.
    await test.send('disableTwoFactor', { password: 'not the password', code: '000000' }, { cookie });
    test.during.wait = () => void test.db.prepare('DELETE FROM two_factor').run();
    const response = await test.send('disableTwoFactor', { password: PASSWORD, code: codeAt(test, secret) }, { cookie });
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toBe('not_on');
    // Its attempt came back: only the wrong password of the first request counts, so 4 more tries are allowed.
    test.during.wait = () => {};
    for (let i = 0; i < 4; i += 1) expect((await test.send('login', { password: 'typo typo typo typo' })).statusCode).toBe(401);
  });

  it('refuses when the session ended while the password was checked', async () => {
    const test = await buildApp();
    const { cookie, secret } = await enable(test);
    // A wrong password first, so the next request waits for the global delay; the session ends during that wait.
    await test.send('disableTwoFactor', { password: 'not the password', code: '000000' }, { cookie });
    test.during.wait = () => void test.db.prepare('DELETE FROM session').run();
    const response = await test.send('disableTwoFactor', { password: PASSWORD, code: codeAt(test, secret) }, { cookie });
    expect(response.statusCode).toBe(401);
    expect(isTwoFactorOn(test.db)).toBe(true);
  });

  it('counts in the login throttle, so a stolen session cannot guess the password or codes', async () => {
    const test = await buildApp();
    const { cookie } = await enable(test);
    for (let i = 0; i < 5; i += 1) expect((await test.send('disableTwoFactor', { password: PASSWORD, code: '000000' }, { cookie })).statusCode).toBe(400);
    expect((await test.send('disableTwoFactor', { password: PASSWORD, code: '000000' }, { cookie })).statusCode).toBe(429);
  });

  it('answers 409 while off and 400 without password or code', async () => {
    const test = await buildApp();
    const cookie = await test.passwordSession();
    expect((await test.send('disableTwoFactor', { password: PASSWORD, code: '123456' }, { cookie })).statusCode).toBe(409);
    expect((await test.send('disableTwoFactor', { code: '123456' }, { cookie })).statusCode).toBe(400);
    expect((await test.send('disableTwoFactor', { password: PASSWORD }, { cookie })).statusCode).toBe(400);
  });

  it('CLI disable-2fa switches it off and logs every session out', async () => {
    const test = await buildApp();
    const { cookie } = await enable(test);
    expect(disableTwoFactorFromCli(test.db)).toBe(true);
    expect(isTwoFactorOn(test.db)).toBe(false);
    expect(findSession(test.db, hashSessionId(cookie.split('=')[1]!))).toBeNull();
    expect((await test.send('login', { password: PASSWORD }, { ip: '10.5.5.5' })).json()).toEqual({ ok: true });
    // Nothing to switch off: nothing changes, nobody is logged out.
    const fresh = await test.passwordSession('10.5.5.6');
    expect(disableTwoFactorFromCli(test.db)).toBe(false);
    expect((await test.overview(fresh)).statusCode).toBe(200);
  });
});

describe('demo mode', () => {
  it('shows a secret but stores nothing and refuses confirm and disable', async () => {
    const test = await buildApp({ demo: true });
    const cookie = await test.passwordSession();
    const start = await test.send('startTwoFactor', {}, { cookie });
    expect(start.statusCode).toBe(200);
    const { secret } = start.json() as { secret: string };
    expect(getTwoFactor(test.db)).toBeNull();
    const confirm = await test.send('confirmTwoFactor', { secret, code: codeAt(test, secret) }, { cookie });
    expect(confirm.statusCode).toBe(403);
    expect(confirm.json().error).toBe('demo');
    expect((await test.send('disableTwoFactor', { password: PASSWORD, code: '123456' }, { cookie })).statusCode).toBe(403);
    expect(isTwoFactorOn(test.db)).toBe(false);
  });
});

describe('route protection', () => {
  it('needs a session for every two-factor settings route, the code step is public', async () => {
    const test = await buildApp();
    for (const name of ['twoFactor', 'startTwoFactor', 'confirmTwoFactor', 'disableTwoFactor'] as const) {
      expect((await test.send(name, { code: '123456', password: PASSWORD })).statusCode, name).toBe(401);
    }
    expect(API_ROUTES.loginCode.public).toBe(true);
    expect((await test.send('loginCode', { challenge: 'A'.repeat(43), code: '123456' })).json().error).toBe('login_expired');
  });
});

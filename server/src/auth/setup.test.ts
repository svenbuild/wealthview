import type * as NodeCrypto from 'node:crypto';
import Fastify from 'fastify';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import { memoryDb } from '../db/testing';
import { getSetting } from '../db/repo/settings';
import { hasPassword, PASSWORD_HASH_SETTING, setFirstPassword, setPassword, SETUP_CODE_SETTING } from './cliPassword';
import { authPlugin } from './index';
import { verifyPassword } from './password';
import { newSetupCode, sameCode, SetupCode, setupOpen, storedSetupCode } from './setup';
import { LoginThrottle, MAX_ATTEMPTS } from './throttle';

// Passes through to the real function; lets the test see that the code comparison uses it.
const crypto = vi.hoisted(() => ({ timingSafeEqual: null as null | ReturnType<typeof vi.fn> }));
vi.mock('node:crypto', async (importOriginal) => {
  const original = await importOriginal<typeof NodeCrypto>();
  crypto.timingSafeEqual = vi.fn(original.timingSafeEqual);
  return { ...original, timingSafeEqual: crypto.timingSafeEqual };
});

const CODE = 'ABCD-EFGH-JKMN-PQRS';
const PASSWORD = 'a long first password for the friend';
const JSON_TYPE = { 'content-type': 'application/json' };

function testLog() {
  const lines: { message: string; data?: Record<string, unknown> }[] = [];
  const write = (message: string, data?: Record<string, unknown>) => lines.push({ message, data });
  return { lines, log: { debug() {}, info: write, warn: write, error: write } };
}

/** Auth plugin only, a fake clock for the throttle and no real waiting. `fresh`: no password yet, setup code made. */
async function buildApp(options: { fresh: boolean; codes?: string[] }) {
  const clock = { now: Date.parse('2026-11-23T12:00:00.000Z') };
  const config = { ...loadConfig({ WV_DATA_DIR: 'unused' }), now: () => new Date(clock.now) };
  const db = memoryDb();
  if (!options.fresh) await setPassword(db, 'the owner has had this password for long', { demo: false });
  const { lines, log } = testLog();
  const codes = [...(options.codes ?? [CODE])];
  const setupCode = options.fresh ? new SetupCode(log, () => codes.shift() ?? newSetupCode()) : null;
  const open = () => setupOpen(db, setupCode);
  const waits: number[] = [];
  const app = Fastify();
  await app.register(authPlugin, {
    db,
    config,
    masterKey: null,
    setupCode,
    throttle: new LoginThrottle(() => clock.now),
    sleep: async (ms) => {
      waits.push(ms);
    },
  });
  await app.ready();
  const setup = (body: unknown, ip = '203.0.113.5') =>
    app.inject({ method: 'POST', url: '/api/auth/setup', headers: JSON_TYPE, payload: JSON.stringify(body), remoteAddress: ip });
  return { app, db, lines, waits, setup, open };
}

describe('setup code', () => {
  it('is 16 characters without look-alikes, in groups of four', () => {
    const code = newSetupCode();
    expect(code).toMatch(/^[A-HJKMNP-Z2-9]{4}(-[A-HJKMNP-Z2-9]{4}){3}$/);
    expect(newSetupCode()).not.toBe(code);
  });

  it('compares in constant time, ignoring case, spaces and dashes', () => {
    crypto.timingSafeEqual!.mockClear();
    expect(sameCode('abcd efgh jkmn pqrs', CODE)).toBe(true);
    expect(sameCode('ABCDEFGHJKMNPQRS', CODE)).toBe(true);
    expect(sameCode('ABCD-EFGH-JKMN-PQRT', CODE)).toBe(false);
    // Any length: both sides are hashed first, so timingSafeEqual always gets two equal-length digests.
    expect(sameCode('', CODE)).toBe(false);
    expect(sameCode('X'.repeat(64), CODE)).toBe(false);
    expect(crypto.timingSafeEqual).toHaveBeenCalledTimes(5);
  });

  it('is printed to the log when made', () => {
    const { lines, log } = testLog();
    new SetupCode(log, () => CODE);
    expect(lines).toEqual([expect.objectContaining({ data: { setupCode: CODE } })]);
  });
});

describe('stored setup code', () => {
  it('stays the same over restarts and is gone with the first password', async () => {
    const db = memoryDb();
    const code = storedSetupCode(db);
    expect(storedSetupCode(db)).toBe(code);
    const { lines, log } = testLog();
    expect(new SetupCode(log, () => storedSetupCode(db)).matches(code)).toBe(true);
    expect(lines[0]!.message).toContain(code);
    await setFirstPassword(db, PASSWORD);
    expect(getSetting(db, SETUP_CODE_SETTING)).toBeNull();
  });

  it('is gone too when the password is set with the command', async () => {
    const db = memoryDb();
    storedSetupCode(db);
    await setPassword(db, PASSWORD, { demo: false });
    expect(getSetting(db, SETUP_CODE_SETTING)).toBeNull();
  });
});

describe('first-run setup', () => {
  it('sets the first password with the code from the log and logs in', async () => {
    const { db, setup, open } = await buildApp({ fresh: true });
    expect(open()).toBe(true);
    const response = await setup({ code: 'abcd-efgh-jkmn-pqrs', password: PASSWORD });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ ok: true });
    expect(String(response.headers['set-cookie'])).toMatch(/^__Host-wv_session=/);
    expect(await verifyPassword(PASSWORD, getSetting(db, PASSWORD_HASH_SETTING))).toBe(true);
  });

  it('refuses a wrong code, slows everyone down and blocks the address after the login limit', async () => {
    const { db, setup, waits } = await buildApp({ fresh: true });
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const response = await setup({ code: 'WRONG-CODE', password: PASSWORD });
      expect(response.statusCode).toBe(401);
      expect(response.json().error).toBe('invalid_setup_code');
    }
    // The global delay grew with each wrong code (the first attempt waited for nothing).
    expect(waits.length).toBe(MAX_ATTEMPTS - 1);
    expect(waits[waits.length - 1]).toBeGreaterThan(waits[0]!);
    // The correct code from the same address is blocked too, until the window is over.
    const blocked = await setup({ code: CODE, password: PASSWORD });
    expect(blocked.statusCode).toBe(429);
    expect(hasPassword(db)).toBe(false);
    // Another address still gets through (after the global delay).
    expect((await setup({ code: CODE, password: PASSWORD }, '198.51.100.9')).statusCode).toBe(200);
  });

  it('keeps the code valid however many wrong codes strangers send from other addresses', async () => {
    const { db, setup, lines } = await buildApp({ fresh: true });
    for (let attempt = 0; attempt < 30; attempt += 1) {
      expect((await setup({ code: 'WRONG', password: PASSWORD }, `203.0.113.${attempt + 1}`)).statusCode).toBe(401);
    }
    expect(lines.filter((line) => line.data?.setupCode)).toHaveLength(1);
    expect((await setup({ code: CODE, password: PASSWORD }, '198.51.100.1')).statusCode).toBe(200);
    expect(hasPassword(db)).toBe(true);
  });

  it('refuses a short password before the code is checked (costs no attempt)', async () => {
    const { setup, db } = await buildApp({ fresh: true });
    for (let attempt = 0; attempt < MAX_ATTEMPTS + 2; attempt += 1) {
      const response = await setup({ code: CODE, password: 'too short' });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toBe('weak_password');
    }
    expect((await setup({ code: 7, password: PASSWORD })).statusCode).toBe(400);
    expect((await setup({ code: CODE, password: PASSWORD })).statusCode).toBe(200);
    expect(hasPassword(db)).toBe(true);
  });

  it('is gone for good once a password exists, even with the right code', async () => {
    const { setup, open, db } = await buildApp({ fresh: true });
    expect((await setup({ code: CODE, password: PASSWORD })).statusCode).toBe(200);
    const stored = getSetting(db, PASSWORD_HASH_SETTING);
    expect(open()).toBe(false);
    const again = await setup({ code: CODE, password: 'someone else wants this instance' });
    expect(again.statusCode).toBe(404);
    expect(again.json().error).toBe('not_found');
    expect(getSetting(db, PASSWORD_HASH_SETTING)).toBe(stored);
  });

  it('closes when the password is set with the CLI meanwhile', async () => {
    const { setup, open, db } = await buildApp({ fresh: true });
    await setPassword(db, 'set on the command line instead', { demo: false });
    expect(open()).toBe(false);
    expect((await setup({ code: CODE, password: PASSWORD })).statusCode).toBe(404);
  });

  it('does not exist on an instance that started with a password (the owner)', async () => {
    const { setup, open, db, lines } = await buildApp({ fresh: false });
    const stored = getSetting(db, PASSWORD_HASH_SETTING);
    expect(lines).toEqual([]);
    expect(open()).toBe(false);
    expect((await setup({ code: CODE, password: PASSWORD })).statusCode).toBe(404);
    expect(getSetting(db, PASSWORD_HASH_SETTING)).toBe(stored);
  });
});

describe('health and the setup', () => {
  it('reports the setup only while a fresh instance has no password', async () => {
    const config = loadConfig({ WV_DATA_DIR: 'unused' });
    const { createTestServer } = await import('../testServer');
    const fresh = await createTestServer({ config, db: memoryDb(), setupCode: new SetupCode(testLog().log, () => CODE) });
    expect((await fresh.app.inject({ url: '/api/health' })).json()).toMatchObject({ setupRequired: true });
    await setPassword(fresh.db, PASSWORD, { demo: false });
    expect((await fresh.app.inject({ url: '/api/health' })).json()).toMatchObject({ setupRequired: false });
    const owner = await createTestServer({ config });
    expect((await owner.app.inject({ url: '/api/health' })).json()).toMatchObject({ setupRequired: false });
    expect((await owner.app.inject({ method: 'GET', url: '/api/auth/setup' })).statusCode).toBe(401);
  });
});

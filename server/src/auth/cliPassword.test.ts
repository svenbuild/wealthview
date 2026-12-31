import { describe, expect, it } from 'vitest';
import { memoryDb } from '../db/testing';
import { findSession } from '../db/repo/sessions';
import { getSetting } from '../db/repo/settings';
import { loadConfig } from '../config';
import { DEMO_PASSWORD, PASSWORD_HASH_SETTING, passwordProblem, setPassword } from './cliPassword';
import { verifyPassword } from './password';
import { createSession, hashSessionId } from './sessions';

describe('setPassword', () => {
  it('refuses passwords shorter than 16 characters and stores nothing', async () => {
    const db = memoryDb();
    await expect(setPassword(db, 'x'.repeat(15), { demo: false })).rejects.toThrow(/at least 16/);
    await expect(setPassword(db, '', { demo: false })).rejects.toThrow();
    expect(getSetting(db, PASSWORD_HASH_SETTING)).toBeNull();
  });

  it('counts characters, not UTF-16 units: 8 emoji are too short, 16 are enough', async () => {
    const db = memoryDb();
    const emoji = (count: number) => Array.from({ length: count }, (_, index) => String.fromCodePoint(0x1f600 + index)).join('');
    await expect(setPassword(db, emoji(8), { demo: false })).rejects.toThrow(/at least 16/);
    await setPassword(db, emoji(16), { demo: false });
    expect(await verifyPassword(emoji(16), getSetting(db, PASSWORD_HASH_SETTING))).toBe(true);
  });

  it('accepts exactly 16 characters, stores only a hash', async () => {
    const db = memoryDb();
    const password = 'abcdefghijklmnop';
    await setPassword(db, password, { demo: false });
    const stored = getSetting(db, PASSWORD_HASH_SETTING)!;
    expect(stored).not.toContain(password);
    expect(await verifyPassword(password, stored)).toBe(true);
    expect(await verifyPassword('abcdefghijklmnoq', stored)).toBe(false);
  });

  it('refuses a password the login could never accept (over 1000 characters)', async () => {
    await expect(setPassword(memoryDb(), 'x'.repeat(1001), { demo: false })).rejects.toThrow(/too long \(at most 1000/);
  });

  it('refuses a short piece that is only repeated: these are the first ones somebody tries', async () => {
    const db = memoryDb();
    for (const password of ['1234567890123456', 'passwordpassword', 'a'.repeat(20), 'abcabcabcabcabcab', '😀'.repeat(16)]) {
      await expect(setPassword(db, password, { demo: false }), password).rejects.toThrow('repeats');
    }
    for (const password of ['correct horse battery staple', 'password1password2']) expect(passwordProblem(password, { demo: false })).toBeNull();
  });

  it('skips the length rule only in demo mode', async () => {
    const db = memoryDb();
    await setPassword(db, DEMO_PASSWORD, { demo: true });
    expect(await verifyPassword(DEMO_PASSWORD, getSetting(db, PASSWORD_HASH_SETTING))).toBe(true);
    await expect(setPassword(db, DEMO_PASSWORD, { demo: false })).rejects.toThrow(/at least 16/);
  });

  it('deletes all sessions when a new password is set', async () => {
    const db = memoryDb();
    const config = loadConfig({ WV_DEMO: '1', WV_DATA_DIR: 'unused' });
    const first = createSession(db, config, 'a');
    const second = createSession(db, config, 'b');
    await setPassword(db, 'a brand new long password', { demo: false });
    expect(findSession(db, hashSessionId(first.id))).toBeNull();
    expect(findSession(db, hashSessionId(second.id))).toBeNull();
  });

  it('keeps the old password and the sessions when the new one is refused', async () => {
    const db = memoryDb();
    const config = loadConfig({ WV_DEMO: '1', WV_DATA_DIR: 'unused' });
    await setPassword(db, 'the first long password', { demo: false });
    const session = createSession(db, config, 'a');
    await expect(setPassword(db, 'short', { demo: false })).rejects.toThrow();
    expect(findSession(db, hashSessionId(session.id))).not.toBeNull();
    expect(await verifyPassword('the first long password', getSetting(db, PASSWORD_HASH_SETTING))).toBe(true);
  });
});

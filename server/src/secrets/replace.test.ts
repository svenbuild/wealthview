import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { isTwoFactorOn, startEnrolment } from '../auth/twoFactor';
import { loadConfig } from '../config';
import type { Db } from '../db/db';
import { memoryDb } from '../db/testing';
import { addDocument } from '../tax/documents';
import { generatedMasterKeyPath, generateMasterKey, loadMasterKey, sealSecrets, type MasterKey } from './index';
import { replaceMasterKey } from './replace';
import { describeUnreadable, unreadableWith } from './unreadable';

const NOW = new Date('2026-12-31T12:00:00Z');
let folder: string;
let db: Db;

/** A source with API keys, two-factor login and a paper for the taxes. */
function fill(key: MasterKey): void {
  db.prepare("INSERT INTO source (id, kind, name, config_json, secret_enc, enabled, sync_interval_min, created_at) VALUES ('s1', 'kraken', 'My Kraken', '{}', ?, 1, 60, ?)").run(sealSecrets(key, 's1', { apiKey: 'a' }), NOW.toISOString());
  startEnrolment(db, key, NOW, true);
  db.prepare("UPDATE two_factor SET enabled_at = '2026-12-31'").run();
  addDocument(db, key, 2026, { kind: 'other', name: 'Bill', data: Buffer.from('%PDF-1.4 bill').toString('base64') }, NOW);
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'wv-replace-'));
  db = memoryDb();
});
afterEach(() => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

describe('a lost master key', () => {
  it('is replaced; the command names what has to be entered again and switches two-factor login off', () => {
    fill(generateMasterKey());
    const said = replaceMasterKey(db, loadConfig({ WV_DATA_DIR: folder }));
    expect(said).toContain('"My Kraken"');
    expect(said).toContain('papers for the taxes');
    expect(said).toContain('Two-factor login was switched off');
    expect(isTwoFactorOn(db)).toBe(false);
    expect(loadMasterKey(generatedMasterKeyPath(folder))).toHaveLength(32);
  });

  it('is not replaced while it works, and a wrong one is kept', () => {
    const key = generateMasterKey();
    fill(key);
    const path = generatedMasterKeyPath(folder);
    writeFileSync(path, key.toString('hex'));
    expect(() => replaceMasterKey(db, loadConfig({ WV_DATA_DIR: folder }))).toThrow(/opens everything/);
    expect(isTwoFactorOn(db)).toBe(true);
    writeFileSync(path, generateMasterKey().toString('hex'));
    replaceMasterKey(db, loadConfig({ WV_DATA_DIR: folder }));
    expect(readdirSync(folder).sort()).toEqual(['master.key', expect.stringMatching(/^master\.key\.old-/)]);
  });

  it('leaves a key file of the operator alone', () => {
    expect(() => replaceMasterKey(db, loadConfig({ WV_DATA_DIR: folder, WV_MASTER_KEY_FILE: '/run/secrets/key' }))).toThrow(/WV_MASTER_KEY_FILE/);
    expect(readdirSync(folder)).toEqual([]);
  });

  it('is noticed at the start: only what the key does not open is named', () => {
    const key = generateMasterKey();
    expect(describeUnreadable(unreadableWith(db, key, 'newest'))).toEqual([]);
    fill(key);
    expect(describeUnreadable(unreadableWith(db, key, 'newest'))).toEqual([]);
    expect(describeUnreadable(unreadableWith(db, generateMasterKey(), 'newest'))).toHaveLength(3);
  });
});

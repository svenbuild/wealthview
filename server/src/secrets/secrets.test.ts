import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { memoryDb } from '../db/testing';
import {
  decryptSecret,
  encryptSecret,
  generatedMasterKeyPath,
  generateMasterKey,
  holdsEncryptedSecrets,
  loadMasterKey,
  loadOrCreateMasterKey,
  openSecrets,
  parseMasterKey,
  redact,
  redactUrl,
  sealSecrets,
} from './index';

const key = generateMasterKey();

describe('secret box', () => {
  it('round-trips a value', () => {
    const blob = encryptSecret(key, 'source-1', 'apiSecret', 'very secret value');
    expect(blob.toString('utf8')).not.toContain('very secret value');
    expect(decryptSecret(key, 'source-1', 'apiSecret', blob)).toBe('very secret value');
  });

  it('uses a fresh IV per value', () => {
    const a = encryptSecret(key, 's', 'f', 'same');
    const b = encryptSecret(key, 's', 'f', 'same');
    expect(a.equals(b)).toBe(false);
  });

  it('rejects a tampered IV, tag or ciphertext', () => {
    const blob = encryptSecret(key, 's', 'f', 'value');
    for (const index of [1, 14, blob.length - 1]) {
      const changed = Buffer.from(blob);
      changed[index] = changed[index]! ^ 0xff;
      expect(() => decryptSecret(key, 's', 'f', changed)).toThrow();
    }
  });

  it('rejects a blob moved to another source or field (swapped AAD)', () => {
    const blob = encryptSecret(key, 'source-1', 'apiKey', 'value');
    expect(() => decryptSecret(key, 'source-2', 'apiKey', blob)).toThrow();
    expect(() => decryptSecret(key, 'source-1', 'apiSecret', blob)).toThrow();
  });

  it('rejects a wrong key and an unknown key version', () => {
    const blob = encryptSecret(key, 's', 'f', 'value');
    expect(() => decryptSecret(generateMasterKey(), 's', 'f', blob)).toThrow();
    const otherVersion = Buffer.from(blob);
    otherVersion[0] = 2;
    expect(() => decryptSecret(key, 's', 'f', otherVersion)).toThrow(/version/);
  });

  it('seals and opens all fields of a source', () => {
    const sealed = sealSecrets(key, 'source-1', { apiKey: 'k-123456', apiSecret: 's-123456' });
    expect(sealed.toString('utf8')).not.toContain('k-123456');
    expect(openSecrets(key, 'source-1', sealed)).toEqual({ apiKey: 'k-123456', apiSecret: 's-123456' });
    expect(() => openSecrets(key, 'source-2', sealed)).toThrow();
  });

  it('parses hex and base64 master keys of 32 bytes only', () => {
    expect(parseMasterKey('ab'.repeat(32)).length).toBe(32);
    expect(parseMasterKey(Buffer.alloc(32, 7).toString('base64')).length).toBe(32);
    expect(() => parseMasterKey('abcd')).toThrow(/32 bytes/);
  });
});

describe('redaction', () => {
  it('hides API keys in query strings and known secret values', () => {
    expect(redactUrl('https://api.etherscan.io/v2/api?chainid=1&apikey=ABC123')).not.toContain('ABC123');
    const text = redact('failed https://api.blockscout.com/v2/api?apikey=XYZ987 using s3cr3t-value', ['s3cr3t-value']);
    expect(text).not.toContain('XYZ987');
    expect(text).not.toContain('s3cr3t-value');
  });
});

describe('master key made on the first start (no WV_MASTER_KEY_FILE)', () => {
  let folder: string;
  beforeEach(() => {
    folder = mkdtempSync(join(tmpdir(), 'wv-master-key-'));
  });
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it('creates the key once in the data folder and reads the same key on every later start', () => {
    const path = generatedMasterKeyPath(folder);
    expect(path).toBe(join(folder, 'master.key'));
    const first = loadOrCreateMasterKey(path, () => true);
    expect(first.created).toBe(true);
    expect(first.key).toHaveLength(32);
    expect(readFileSync(path, 'utf8')).toMatch(/^[0-9a-f]{64}\n$/);
    // No temporary file is left.
    expect(readdirSync(folder)).toEqual(['master.key']);
    const second = loadOrCreateMasterKey(path, () => true);
    expect(second.created).toBe(false);
    expect(second.key.equals(first.key)).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('is readable by the owner only (mode 600)', () => {
    const path = generatedMasterKeyPath(folder);
    loadOrCreateMasterKey(path, () => true);
    expect(statSync(path).mode & 0o777).toBe(0o600);
  });

  it('never replaces a broken key file with a new key', () => {
    const path = generatedMasterKeyPath(folder);
    writeFileSync(path, 'not a key');
    expect(() => loadOrCreateMasterKey(path, () => true)).toThrow(/32 bytes/);
    expect(readFileSync(path, 'utf8')).toBe('not a key');
  });

  it('makes no new key when the database already holds encrypted secrets (a lost or moved key file)', () => {
    const path = generatedMasterKeyPath(folder);
    expect(() => loadOrCreateMasterKey(path, () => false)).toThrow(/missing.*wv new-master-key/);
    expect(existsSync(path)).toBe(false);
  });

  it('names the file that is not a key', () => {
    const path = generatedMasterKeyPath(folder);
    writeFileSync(path, '');
    expect(() => loadMasterKey(path)).toThrow(`The master key ${path} cannot be used`);
  });

  it('knows when the database holds secrets sealed with a key', () => {
    const db = memoryDb();
    expect(holdsEncryptedSecrets(db)).toBe(false);
    db.prepare("INSERT INTO two_factor (id, secret_enc, created_at) VALUES (1, x'00', '2026-11-23')").run();
    expect(holdsEncryptedSecrets(db)).toBe(true);
    db.close();
  });
});

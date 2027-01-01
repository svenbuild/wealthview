// AES-256-GCM secret box (DESIGN.md 4). Blob layout: [key version 1 byte][IV 12 bytes][auth tag 16 bytes][ciphertext].
// AAD = source id + field name, so a ciphertext cannot be moved to another row or field.
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, fsyncSync, linkSync, openSync, readFileSync, rmSync, writeSync } from 'node:fs';
import { join } from 'node:path';

import type { Db } from '../db/db';
import { errorMessage } from '../errorMessage';
import { StartError } from '../startError';

export { redact, redactUrl } from './redact';

const KEY_VERSION = 1;
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

export type MasterKey = Buffer;

/** Reads a 32-byte key from a file holding 64 hex characters or base64. */
export function loadMasterKey(path: string): MasterKey {
  try {
    return parseMasterKey(readFileSync(path, 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw error;
    throw new StartError(`The master key ${path} cannot be used: ${errorMessage(error)}`, { cause: error });
  }
}

export function parseMasterKey(text: string): MasterKey {
  const value = text.trim();
  const key = /^[0-9a-fA-F]{64}$/.test(value) ? Buffer.from(value, 'hex') : Buffer.from(value, 'base64');
  if (key.length !== 32) throw new Error('Master key must be 32 bytes (64 hex characters or base64)');
  return key;
}

export function generateMasterKey(): MasterKey {
  return randomBytes(32);
}

/** True when the database holds anything sealed with a master key: API keys of a source, the two-factor secret, a paper for the taxes, the key of the AI or of CoinGecko. */
export function holdsEncryptedSecrets(db: Db): boolean {
  return db.prepare("SELECT 1 FROM source WHERE secret_enc IS NOT NULL UNION ALL SELECT 1 FROM two_factor UNION ALL SELECT 1 FROM tax_document_file UNION ALL SELECT 1 FROM setting WHERE key IN ('ai_key', 'coingecko_key') LIMIT 1").get() !== undefined;
}

/** Name of the master key made on the first start in the data folder when no WV_MASTER_KEY_FILE is given. */
const GENERATED_MASTER_KEY_FILE = 'master.key';

export function generatedMasterKeyPath(dataDir: string): string {
  return join(dataDir, GENERATED_MASTER_KEY_FILE);
}

/** Link errors of file systems without hard links (some network shares): the key is then written in place. */
const NO_HARD_LINKS = new Set(['EPERM', 'ENOTSUP', 'ENOSYS', 'EOPNOTSUPP']);

/** Writes `text` to a new file (fails when it exists), readable by the owner only, and flushes it to the disk. */
function writeNewFile(path: string, text: string): void {
  const file = openSync(path, 'wx', 0o600);
  try {
    writeSync(file, text);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
}

/**
 * Reads the master key at `path`, or makes a new one there when the file does not exist and `mayCreate()` says so (no
 * encrypted secrets stored yet: a new key could never open them). The file is readable by the owner only (mode 600) and
 * appears complete: written under a random temporary name, then linked into place, which never replaces a file that a
 * second start made at the same moment (that start then reads it). Where the file system has no hard links, the key is
 * written in place, still never over an existing file.
 */
export function loadOrCreateMasterKey(path: string, mayCreate: () => boolean): { key: MasterKey; created: boolean } {
  try {
    return { key: loadMasterKey(path), created: false };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
  if (!mayCreate()) {
    throw new StartError(`The master key ${path} is missing, but the database contains data only it can decrypt (API keys, tax documents). Put your copy of the file back there. If it is lost for good, create a new one with: docker compose run --rm wealthview wv new-master-key. All transactions and numbers are kept. The command tells you what is lost.`);
  }
  const key = generateMasterKey();
  const text = `${key.toString('hex')}
`;
  const temporary = `${path}.${randomBytes(8).toString('hex')}.tmp`;
  const existing = () => ({ key: loadMasterKey(path), created: false });
  try {
    writeNewFile(temporary, text);
    linkSync(temporary, path);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? '';
    if (code === 'EEXIST') return existing();
    if (!NO_HARD_LINKS.has(code)) throw error;
    try {
      writeNewFile(path, text);
    } catch (fallback) {
      if ((fallback as NodeJS.ErrnoException).code === 'EEXIST') return existing();
      throw fallback;
    }
  } finally {
    rmSync(temporary, { force: true });
  }
  return { key, created: true };
}

function additionalData(sourceId: string, field: string): Buffer {
  return Buffer.from(`${sourceId}\u0000${field}`, 'utf8');
}

export function encryptSecret(key: MasterKey, sourceId: string, field: string, plaintext: string | Buffer): Buffer {
  const iv = randomBytes(IV_LENGTH);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(additionalData(sourceId, field));
  const ciphertext = Buffer.concat([cipher.update(typeof plaintext === 'string' ? Buffer.from(plaintext, 'utf8') : plaintext), cipher.final()]);
  return Buffer.concat([Buffer.from([KEY_VERSION]), iv, cipher.getAuthTag(), ciphertext]);
}

/** Throws when the blob was changed, belongs to another source or field, or uses an unknown key version. */
export function decryptSecret(key: MasterKey, sourceId: string, field: string, blob: Buffer): string {
  return decryptBytes(key, sourceId, field, blob).toString('utf8');
}

export function decryptBytes(key: MasterKey, sourceId: string, field: string, blob: Buffer): Buffer {
  if (blob.length < 1 + IV_LENGTH + TAG_LENGTH) throw new Error('Secret blob too short');
  if (blob[0] !== KEY_VERSION) throw new Error(`Unknown secret key version ${blob[0]}`);
  const iv = blob.subarray(1, 1 + IV_LENGTH);
  const tag = blob.subarray(1 + IV_LENGTH, 1 + IV_LENGTH + TAG_LENGTH);
  const ciphertext = blob.subarray(1 + IV_LENGTH + TAG_LENGTH);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(additionalData(sourceId, field));
  decipher.setAuthTag(tag);
  try {
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (error) {
    // OpenSSL says "Unsupported state or unable to authenticate data", and this reaches the user as the state of a source.
    throw new Error('it was encrypted with another master key', { cause: error });
  }
}

/** Encrypts all secret fields of a source into the value of `source.secret_enc` (JSON of base64 blobs). */
export function sealSecrets(key: MasterKey, sourceId: string, secrets: Record<string, string>): Buffer {
  const sealed: Record<string, string> = {};
  for (const [field, value] of Object.entries(secrets)) {
    sealed[field] = encryptSecret(key, sourceId, field, value).toString('base64');
  }
  return Buffer.from(JSON.stringify(sealed), 'utf8');
}

export function openSecrets(key: MasterKey, sourceId: string, sealed: Buffer): Record<string, string> {
  const blobs = JSON.parse(sealed.toString('utf8')) as Record<string, string>;
  const secrets: Record<string, string> = {};
  for (const [field, blob] of Object.entries(blobs)) {
    secrets[field] = decryptSecret(key, sourceId, field, Buffer.from(blob, 'base64'));
  }
  return secrets;
}

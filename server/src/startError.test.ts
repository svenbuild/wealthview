import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabaseForUpdate } from './backup/versionSnapshot';
import { loadConfig } from './config';
import { startProblem } from './startError';
import { silentLog } from './testServer';

let folder: string;
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), 'wv-start-'))));
afterEach(() => {
  chmodSync(folder, 0o700);
  rmSync(folder, { recursive: true, force: true });
});

const problemOf = (dataDir: string) => {
  try {
    openDatabaseForUpdate(loadConfig({ WV_DATA_DIR: dataDir }), silentLog).close();
    return null;
  } catch (error) {
    return startProblem(error);
  }
};
const cannotTest = process.platform === 'win32' || process.getuid?.() === 0;

describe('what keeps the server from starting', () => {
  it.skipIf(cannotTest)('names the user and the owner of a data folder it cannot write', () => {
    chmodSync(folder, 0o500);
    const user = `${process.getuid!()}:${process.getgid!()}`;
    expect(problemOf(folder)).toContain(`cannot be written: WealthView runs as user ${user}, the folder belongs to ${user}. Give the folder to that user (sudo chown -R ${user}`);
    expect(problemOf(join(folder, 'new'))).toContain('cannot be written');
  });

  it.skipIf(cannotTest)('names a database file of another user', () => {
    writeFileSync(join(folder, 'wealthview.db'), '');
    chmodSync(join(folder, 'wealthview.db'), 0o400);
    expect(problemOf(folder)).toMatch(/wealthview\.db cannot be written: WealthView runs as user/);
  });

  it('says that a damaged database needs a backup', () => {
    writeFileSync(join(folder, 'wealthview.db'), 'this is no database at all, and it is long enough to be read as one'.repeat(20));
    expect(problemOf(folder)).toMatch(/^The database is damaged\. Put a backup back/);
  });

  it('knows a full disk and a taken port, and leaves the rest to the stack', () => {
    expect(startProblem(Object.assign(new Error('database or disk is full'), { code: 'SQLITE_FULL' }))).toMatch(/^The disk is full/);
    expect(startProblem(Object.assign(new Error('x'), { code: 'EADDRINUSE', port: 8080 }))).toMatch(/^Port 8080 is already in use/);
    expect(startProblem(new Error('something else'))).toBeNull();
  });
});

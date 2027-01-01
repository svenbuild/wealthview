import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type Config } from '../config';
import { openRealDatabase } from '../db/db';
import { getSetting, setSetting } from '../db/repo/settings';
import { backupCommand, checkCommand, restoreCommand } from './commands';
import { backupsDir } from './index';

let folder: string;
let config: Config;
let said: string[];

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'wv-commands-'));
  config = loadConfig({ WV_DATA_DIR: folder });
  said = [];
  vi.spyOn(console, 'log').mockImplementation((line: string) => void said.push(line));
  setMarker('before');
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(folder, { recursive: true, force: true });
});

function setMarker(value: string): void {
  const db = openRealDatabase(config.dbPath);
  setSetting(db, 'marker', value);
  db.close();
}
function marker(): string | null {
  const db = openRealDatabase(config.dbPath);
  const value = getSetting(db, 'marker');
  db.close();
  return value;
}
const newestBackup = () => readdirSync(backupsDir(config))[0]!;

describe('backup commands', () => {
  it('restore takes the bare name of a file in the backups folder', async () => {
    backupCommand(config);
    setMarker('after');
    await restoreCommand(config, newestBackup());
    expect(marker()).toBe('before');
    // Whoever takes the first nightly backup by mistake gets told that nothing is in it.
    expect(said.at(-1)).toContain('It contains no transactions');
  });

  it('restore takes a file sent to standard input and leaves nothing of it behind', async () => {
    backupCommand(config);
    const bytes = readFileSync(join(backupsDir(config), newestBackup()));
    setMarker('after');
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([bytes]) as never);
    await restoreCommand(config, '-');
    expect(marker()).toBe('before');
    expect(readdirSync(folder).filter((name) => name.includes('.tmp') || name.includes('received'))).toEqual([]);
  });

  it('says so when nothing was sent, and lists the backups when none was named', async () => {
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([]) as never);
    await expect(restoreCommand(config, '-')).rejects.toThrow(/No data received/);
    backupCommand(config);
    await expect(restoreCommand(config, undefined)).rejects.toThrow(newestBackup());
    expect(marker()).toBe('before');
  });

  it('check-backup proves a backup on a copy and refuses a broken one; the live data stays', async () => {
    backupCommand(config);
    setMarker('after');
    await checkCommand(config, newestBackup());
    expect(said.join('\n')).toMatch(/OK: the backup is complete and works with this version\. 0 transactions\./);
    expect(marker()).toBe('after');
    const broken = join(folder, 'broken.db');
    writeFileSync(broken, 'not a database'.repeat(100));
    await expect(checkCommand(config, broken)).rejects.toThrow(/not a SQLite database/);
    // Cut off on the way (a full stick, a broken download), and sent.
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(Readable.from([readFileSync(join(backupsDir(config), newestBackup())).subarray(0, 200_000)]) as never);
    await expect(restoreCommand(config, '-')).rejects.toThrow(/^The file sent is damaged or incomplete/);
    expect(readdirSync(folder).filter((name) => name.startsWith('checking'))).toEqual([]);
  });
});

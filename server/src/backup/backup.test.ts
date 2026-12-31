import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../config';
import { openRealDatabase, type Db } from '../db/db';
import { backupsDir, getBackupStatus, listBackups, runNightlyBackup, writeBackupFile } from './index';

let folder: string;
let config: Config;
let db: Db;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'wv-backup-'));
  config = loadConfig({ WV_DATA_DIR: folder });
  db = openRealDatabase(config.dbPath);
});

afterEach(() => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

const day = (n: number) => new Date(Date.UTC(2026, 0, n, 0, 15));
const setSetting = (key: string, value: string) => db.prepare('INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)').run(key, value);

describe('runNightlyBackup', () => {
  it('writes a dated VACUUM INTO copy that holds the current data, also data still in the WAL', async () => {
    setSetting('marker', 'in-the-wal');
    const result = await runNightlyBackup(db, config, new Date('2026-11-21T00:15:00Z'));
    expect(result?.file).toBe(join(backupsDir(config), 'wealthview-2026-11-21.db'));
    expect(result?.pruned).toEqual([]);

    const copy = new Database(result!.file, { readonly: true });
    expect(copy.prepare('SELECT value FROM setting WHERE key = ?').get('marker')).toEqual({ value: 'in-the-wal' });
    expect(copy.pragma('integrity_check', { simple: true })).toBe('ok');
    copy.close();
  });

  it('names the file by the UTC date, whatever the local time zone', async () => {
    const result = await runNightlyBackup(db, config, new Date('2026-12-31T23:59:59Z'));
    expect(result?.file.endsWith('wealthview-2026-12-31.db')).toBe(true);
  });

  it('keeps the newest 14 and deletes only older backup files', async () => {
    mkdirSync(backupsDir(config), { recursive: true });
    writeFileSync(join(backupsDir(config), 'notes.txt'), 'keep me');
    writeFileSync(join(backupsDir(config), 'wealthview-2026-01-01.db.bak'), 'keep me too');

    const pruned: string[] = [];
    for (let n = 1; n <= 20; n += 1) {
      const result = await runNightlyBackup(db, config, day(n));
      pruned.push(...(result?.pruned ?? []));
    }

    const names = listBackups(config);
    expect(names).toHaveLength(14);
    expect(names[0]).toBe('wealthview-2026-01-07.db');
    expect(names.at(-1)).toBe('wealthview-2026-01-20.db');
    expect(pruned.map((path) => path.split(/[\\/]/).at(-1))).toEqual([1, 2, 3, 4, 5, 6].map((n) => `wealthview-2026-01-0${n}.db`));
    expect(readdirSync(backupsDir(config)).sort()).toEqual(['notes.txt', 'wealthview-2026-01-01.db.bak', ...names].sort());
  });

  it('a manual snapshot never replaces a nightly backup, is not pruned and is not counted', async () => {
    const manual = writeBackupFile(db, config, 'manual-2026-01-01T00-00-00-000Z.db');
    for (let n = 1; n <= 20; n += 1) await runNightlyBackup(db, config, day(n));

    expect(existsSync(manual)).toBe(true);
    expect(listBackups(config)).toHaveLength(14);
    expect(getBackupStatus(config).count).toBe(14);
    if (process.platform !== 'win32') expect(statSync(manual).mode & 0o077).toBe(0); // owner only
  });

  it('replaces the file of the same day and leaves no temporary file', async () => {
    setSetting('marker', 'first');
    await runNightlyBackup(db, config, day(5));
    setSetting('marker', 'second');
    const result = await runNightlyBackup(db, config, day(5));

    const copy = new Database(result!.file, { readonly: true });
    expect(copy.prepare('SELECT value FROM setting WHERE key = ?').get('marker')).toEqual({ value: 'second' });
    copy.close();
    expect(readdirSync(backupsDir(config))).toEqual(['wealthview-2026-01-05.db']);
  });

  it('lets the server work meanwhile, and holds one state of the database', async () => {
    const add = db.prepare("INSERT INTO balance_snapshot (account_id, asset_id, time, amount) VALUES ('transit', 'CHF', ?, '1')");
    const fill = db.transaction((from: number, count: number) => {
      for (let index = from; index < from + count; index++) add.run(String(index).padStart(12, '0'));
    });
    fill(0, 60_000);
    let done = false;
    const backup = runNightlyBackup(db, config, day(6)).finally(() => (done = true));
    let turns = 0;
    for (let next = 60_000; !done; next += 2) {
      fill(next, 2);
      turns++;
      await new Promise((resolve) => setImmediate(resolve));
    }
    expect(turns).toBeGreaterThan(5);
    const copy = new Database((await backup)!.file, { readonly: true });
    // Two rows are written at a time: never half of them in the copy.
    expect((copy.prepare('SELECT COUNT(*) FROM balance_snapshot').pluck().get() as number) % 2).toBe(0);
    expect(copy.pragma('journal_mode', { simple: true })).toBe('delete');
    copy.close();
  });

  it('clears what a backup left that was cut off, and nothing else', async () => {
    mkdirSync(backupsDir(config), { recursive: true });
    for (const name of ['wealthview-2026-01-03.db.tmp', 'manual-x.db.tmp']) writeFileSync(join(backupsDir(config), name), 'half');
    await runNightlyBackup(db, config, day(7));
    expect(readdirSync(backupsDir(config)).sort()).toEqual(['manual-x.db.tmp', 'wealthview-2026-01-07.db']);
  });

  it('makes no backup in demo mode', async () => {
    const demo = { ...config, demo: true };
    expect(await runNightlyBackup(db, demo, day(5))).toBeNull();
    expect(existsSync(backupsDir(config))).toBe(false);
  });
});

describe('getBackupStatus', () => {
  it('is empty before the first backup', () => {
    expect(getBackupStatus(config)).toEqual({ lastBackupAt: null, lastFile: null, count: 0, lastError: null });
  });

  it('reports newest file, count and time after backups', async () => {
    await runNightlyBackup(db, config, day(1));
    await runNightlyBackup(db, config, day(2));
    const status = getBackupStatus(config);
    expect(status.lastFile).toBe('wealthview-2026-01-02.db');
    expect(status.count).toBe(2);
    expect(status.lastError).toBeNull();
    expect(Number.isNaN(Date.parse(status.lastBackupAt ?? ''))).toBe(false);
  });

  it('shows a failure until the next backup works', async () => {
    // A file where the backups folder should be makes the backup fail.
    writeFileSync(backupsDir(config), 'in the way');
    await expect(runNightlyBackup(db, config, day(3))).rejects.toThrow();
    expect(getBackupStatus(config).lastError).toBeTruthy();

    rmSync(backupsDir(config));
    await runNightlyBackup(db, config, day(4));
    expect(getBackupStatus(config).lastError).toBeNull();
    expect(readdirSync(backupsDir(config))).toEqual(['wealthview-2026-01-04.db']);
  });
});

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createSession } from '../auth/sessions';
import { loadConfig, type Config } from '../config';
import { connectorRegistry } from '../connectors/index';
import { DEMO_MARKER_KEY, openDatabase, openRealDatabase, runMigrations } from '../db/db';
import { deleteAllSessions } from '../db/repo/sessions';
import { createTestServer } from '../testServer';
import { runNightlyBackup } from './index';
import { restoreBackup } from './restore';

let folder: string;
let config: Config;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'wv-restore-'));
  config = loadConfig({ WV_DATA_DIR: folder });
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

const now = new Date('2026-11-21T06:00:00Z');

function writeSetting(path: string, key: string, value: string): void {
  const db = openRealDatabase(path);
  db.prepare('INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)').run(key, value);
  db.close();
}

function readSetting(path: string, key: string): string | undefined {
  const db = new Database(path, { readonly: true });
  const row = db.prepare('SELECT value FROM setting WHERE key = ?').get(key) as { value: string } | undefined;
  db.close();
  return row?.value;
}

/** The full server on the real database file (no scheduler). */
async function startServerOn(path: string) {
  const db = openRealDatabase(path);
  const { app } = await createTestServer({ db, config, connectors: connectorRegistry(false) });
  return { app, db };
}

describe('restore drill', () => {
  it('backs up a live database, loses it, restores the backup and the server starts on it', async () => {
    writeSetting(config.dbPath, 'display_currency', 'USD');
    const live = openRealDatabase(config.dbPath);
    const backup = await runNightlyBackup(live, config, now);
    live.close();
    rmSync(config.dbPath);
    expect(existsSync(config.dbPath)).toBe(false);

    const result = restoreBackup(backup!.file, folder, now);
    expect(result.database).toBe(config.dbPath);
    expect(result.savedAs).toEqual([]);

    const { app, db } = await startServerOn(config.dbPath);
    const health = await app.inject({ method: 'GET', url: '/api/health' });
    expect(health.statusCode).toBe(200);
    expect(health.json()).toMatchObject({ version: config.version });
    expect(db.prepare('SELECT value FROM setting WHERE key = ?').get('display_currency')).toEqual({ value: 'USD' });
    await app.close();
    db.close();
  });

  it('ends the logins that were open when the backup was made: one of them may belong to a lost phone', async () => {
    const live = openRealDatabase(config.dbPath);
    createSession(live, config, 'lost phone');
    const backup = await runNightlyBackup(live, config, now);
    deleteAllSessions(live);
    live.close();
    restoreBackup(backup!.file, folder, now);
    const restored = openRealDatabase(config.dbPath);
    expect(restored.prepare('SELECT count(*) AS open FROM session').get()).toEqual({ open: 0 });
    restored.close();
  });

  it('keeps the replaced database next to the restored one and leaves no stale WAL files at the live path', async () => {
    writeSetting(config.dbPath, 'marker', 'backed-up');
    const live = openRealDatabase(config.dbPath);
    const backup = await runNightlyBackup(live, config, now);
    live.prepare('INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)').run('marker', 'newer');
    live.close();
    // What a crashed or killed server leaves behind: WAL and shared-memory files that do not belong to the backup.
    writeFileSync(`${config.dbPath}-wal`, 'stale wal');
    writeFileSync(`${config.dbPath}-shm`, 'stale shm');

    const result = restoreBackup(backup!.file, folder, now);

    expect(existsSync(`${config.dbPath}-wal`)).toBe(false);
    expect(readSetting(config.dbPath, 'marker')).toBe('backed-up');
    const saved = 'wealthview.db.before-restore-2026-11-21T06-00-00-000Z';
    // The stop check opens the old database once, which merges and removes a leftover WAL, so only the database is certain to be saved.
    expect(basename(result.savedAs[0]!)).toBe(saved);
    expect(readSetting(result.savedAs[0]!, 'marker')).toBe('newer');
  });
});

describe('restore refuses bad input and changes nothing', () => {
  const untouched = () => {
    expect(readSetting(config.dbPath, 'marker')).toBe('live');
    expect(readdirSync(folder).filter((name) => name.includes('before-restore') || name.endsWith('.restoring'))).toEqual([]);
  };

  beforeEach(() => writeSetting(config.dbPath, 'marker', 'live'));

  it('a missing file', () => {
    expect(() => restoreBackup(join(folder, 'nope.db'), folder, now)).toThrow(/not found/);
    untouched();
  });

  it('a file that is not SQLite', () => {
    const bad = join(folder, 'bad.db');
    writeFileSync(bad, 'this is not a database, just text that is long enough to look like a file');
    expect(() => restoreBackup(bad, folder, now)).toThrow(/not a SQLite database|not a WealthView/);
    untouched();
  });

  it('a SQLite file that is not WealthView', () => {
    const other = join(folder, 'other.db');
    const db = new Database(other);
    db.exec('CREATE TABLE x (a)');
    db.close();
    expect(() => restoreBackup(other, folder, now)).toThrow(/not a WealthView database/);
    untouched();
  });

  it('a demo database', () => {
    const demo = join(folder, 'copy-of-demo.db');
    const db = openDatabase(demo);
    runMigrations(db);
    db.prepare('INSERT INTO setting (key, value) VALUES (?, ?)').run(DEMO_MARKER_KEY, '1');
    db.close();
    expect(() => restoreBackup(demo, folder, now)).toThrow(/demo database/);
    untouched();
  });

  it('a backup whose migration fails: the live database stays in place, no leftovers', () => {
    const broken = join(folder, 'broken.db');
    const db = openRealDatabase(broken);
    db.exec('DELETE FROM schema_migration'); // makes the start-up migration run again on existing tables
    db.close();
    expect(() => restoreBackup(broken, folder, now)).toThrow(/live database was not changed/);
    untouched();
    expect(readdirSync(folder).filter((name) => name.includes('.restoring'))).toEqual([]);
  });

  it('a live database that another process has open (the server is still running)', () => {
    const running = openRealDatabase(config.dbPath);
    try {
      const backup = join(folder, 'good.db');
      writeFileSync(backup, readFileSync(config.dbPath));
      expect(() => restoreBackup(backup, folder, now)).toThrow(/Stop it first/);
    } finally {
      running.close();
    }
    untouched();
  });

  it('a backup made by a newer version (migration the image does not know)', () => {
    const newer = join(folder, 'newer.db');
    const db = openRealDatabase(newer);
    db.prepare('INSERT INTO schema_migration (version, name, applied_at) VALUES (?, ?, ?)').run(99999, '99999_future.sql', now.toISOString());
    db.close();
    expect(() => restoreBackup(newer, folder, now)).toThrow(/newer version.*99999/);
    untouched();
  });

  it('a copy of a live database whose newest data is still in a WAL file', () => {
    const copy = join(folder, 'copied-while-running.db');
    const db = openRealDatabase(copy);
    db.prepare('INSERT INTO setting (key, value) VALUES (?, ?)').run('marker', 'only-in-wal');
    try {
      expect(() => restoreBackup(copy, folder, now)).toThrow(/WAL file/);
    } finally {
      db.close();
    }
    untouched();
  });

  it('the live database itself', () => {
    expect(() => restoreBackup(config.dbPath, folder, now)).toThrow(/live database/);
    untouched();
  });
});

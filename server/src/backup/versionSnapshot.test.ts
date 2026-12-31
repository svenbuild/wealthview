import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig, type Config } from '../config';
import { openRealDatabase } from '../db/db';
import { getSetting } from '../db/repo/settings';
import { backupsDir } from './index';
import { LAST_RUN_VERSION_SETTING, openDatabaseForUpdate, snapshotBeforeUpdate, UPDATE_SNAPSHOT_SETTING, UPDATE_SNAPSHOTS_TO_KEEP } from './versionSnapshot';

const log = { debug() {}, info() {}, warn() {}, error() {} };
let folder: string;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'wv-version-'));
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

function configOf(version: string, demo = false): Config {
  return { ...loadConfig({ WV_DATA_DIR: folder }), version, demo };
}

/** Starts like main.ts does and leaves a marker of this run in the database. */
function start(version: string): Config {
  const config = configOf(version);
  const db = openDatabaseForUpdate(config, log);
  db.prepare('INSERT OR REPLACE INTO setting (key, value) VALUES (?, ?)').run(`ran-${version}`, 'yes');
  db.close();
  return config;
}

const snapshots = (config: Config) => (existsSync(backupsDir(config)) ? readdirSync(backupsDir(config)).filter((name) => name.startsWith('before-update-')).sort() : []);

/** The database file without migrations or snapshot, for setting up a state by hand. */
function withRaw<T>(config: Config, use: (db: Database.Database) => T): T {
  const db = new Database(config.dbPath);
  try {
    return use(db);
  } finally {
    db.close();
  }
}

const lastMigration = (config: Config) =>
  String(withRaw(config, (db) => (db.prepare('SELECT MAX(version) AS last FROM schema_migration').get() as { last: number }).last)).padStart(4, '0');

describe('snapshot before an update', () => {
  it('writes nothing for a new database or a restart of the same version', () => {
    const config = start('1.0.9');
    start('1.0.9');
    expect(snapshots(config)).toEqual([]);
  });

  it('copies the database of the old version before the new one runs, and keeps the data', () => {
    start('1.0.9');
    const config = start('1.0.10');
    const name = `before-update-1.0.9-to-1.0.10-m${lastMigration(config)}.db`;
    expect(snapshots(config)).toEqual([name]);
    const copy = new Database(join(backupsDir(config), name), { readonly: true });
    expect(copy.prepare('SELECT value FROM setting WHERE key = ?').get('ran-1.0.9')).toEqual({ value: 'yes' });
    expect(copy.prepare('SELECT value FROM setting WHERE key = ?').get('ran-1.0.10')).toBeUndefined();
    copy.close();
    const db = openRealDatabase(config.dbPath);
    expect(getSetting(db, LAST_RUN_VERSION_SETTING)).toBe('1.0.10');
    expect(getSetting(db, 'ran-1.0.9')).toBe('yes');
    db.close();
  });

  it('also copies before a pending migration when the version stayed the same (two test builds of one version)', () => {
    const config = start('1.0.10');
    const last = lastMigration(config);
    // As if this build brought the newest migration: it is not recorded as applied yet.
    const name = withRaw(config, (db) => {
      db.prepare('DELETE FROM schema_migration WHERE version = ?').run(Number(last));
      return snapshotBeforeUpdate(db, config, log);
    });
    expect(name).toMatch(/before-update-1\.0\.10-to-1\.0\.10-m\d{4}\.db$/);
    expect(snapshots(config)).toHaveLength(1);
  });

  it('keeps the first copy when an update whose migrations failed is tried again', () => {
    start('1.0.9');
    const config = configOf('1.0.10');
    const name = `before-update-1.0.9-to-1.0.10-m${lastMigration(config)}.db`;
    mkdirSync(backupsDir(config), { recursive: true });
    writeFileSync(join(backupsDir(config), name), 'the copy of the first try');
    // The first try noted its copy, then its migrations failed (the note is still there).
    withRaw(config, (db) => db.prepare('INSERT INTO setting (key, value) VALUES (?, ?)').run(UPDATE_SNAPSHOT_SETTING, name));
    start('1.0.10');
    expect(snapshots(config)).toEqual([name]);
    expect(readFileSync(join(backupsDir(config), name), 'utf8')).toBe('the copy of the first try');
    // The update is complete: the note is gone.
    expect(withRaw(config, (db) => db.prepare('SELECT 1 FROM setting WHERE key = ?').get(UPDATE_SNAPSHOT_SETTING))).toBeUndefined();
  });

  it('keeps the first copy when the update was interrupted after some of its migrations', () => {
    start('1.0.9');
    const config = configOf('1.0.10');
    // The first try copied the database at an earlier migration, noted it, applied some migrations and stopped.
    const first = 'before-update-1.0.9-to-1.0.10-m0001.db';
    mkdirSync(backupsDir(config), { recursive: true });
    writeFileSync(join(backupsDir(config), first), 'the copy from before all migrations');
    withRaw(config, (db) => db.prepare('INSERT INTO setting (key, value) VALUES (?, ?)').run(UPDATE_SNAPSHOT_SETTING, first));
    start('1.0.10');
    expect(snapshots(config)).toEqual([first]);
  });

  it('writes a fresh copy when the same update comes again after a rollback (newer data than the old copy)', () => {
    start('1.0.9');
    const config = configOf('1.0.10');
    const name = `before-update-1.0.9-to-1.0.10-m${lastMigration(config)}.db`;
    mkdirSync(backupsDir(config), { recursive: true });
    writeFileSync(join(backupsDir(config), name), 'an old copy from before the rollback');
    start('1.0.10');
    const copy = new Database(join(backupsDir(config), name), { readonly: true });
    expect(copy.prepare('SELECT value FROM setting WHERE key = ?').get('ran-1.0.9')).toEqual({ value: 'yes' });
    copy.close();
  });

  it('stops before the migrations when the copy cannot be written', () => {
    start('1.0.9');
    const config = configOf('1.0.10');
    // A file where the backups folder should be: the copy fails.
    writeFileSync(backupsDir(config), 'not a folder');
    expect(() => openDatabaseForUpdate(config, log)).toThrow();
    expect(withRaw(config, (db) => db.prepare('SELECT value FROM setting WHERE key = ?').get(LAST_RUN_VERSION_SETTING))).toEqual({ value: '1.0.9' });
  });

  it('names a database from before this check "unknown"', () => {
    const config = start('1.0.9');
    withRaw(config, (db) => db.prepare('DELETE FROM setting WHERE key = ?').run(LAST_RUN_VERSION_SETTING));
    start('1.0.10');
    expect(snapshots(config)[0]).toMatch(/^before-update-unknown-to-1\.0\.10-m\d{4}\.db$/);
  });

  it(`keeps the newest ${UPDATE_SNAPSHOTS_TO_KEEP} snapshots`, () => {
    const versions = ['1.0.1', '1.0.2', '1.0.3', '1.0.4', '1.0.5', '1.0.6'];
    let config = configOf('1.0.1');
    for (const version of versions) {
      config = start(version);
      // Distinct times, oldest first, so the order does not depend on the clock resolution of the file system.
      for (const name of snapshots(config)) {
        const time = new Date(Date.UTC(2026, 0, 1 + versions.indexOf(name.match(/-to-(.+?)-m/)![1]!)));
        utimesSync(join(backupsDir(config), name), time, time);
      }
    }
    expect(snapshots(config).map((name) => name.match(/^before-update-(.+?)-m/)![1])).toEqual(['1.0.3-to-1.0.4', '1.0.4-to-1.0.5', '1.0.5-to-1.0.6']);
  });

  it('refuses a database that a newer version migrated, before any copy', () => {
    const config = start('1.0.10');
    withRaw(config, (db) => db.prepare('INSERT INTO schema_migration (version, name, applied_at) VALUES (9999, ?, ?)').run('9999_future.sql', '2027-01-01'));
    expect(() => start('1.0.9')).toThrow(/newer version.*9999/);
    expect(snapshots(config)).toEqual([]);
  });

  it('makes no snapshot in demo mode', () => {
    start('1.0.9');
    const config = configOf('1.0.10', true);
    expect(withRaw(config, (db) => snapshotBeforeUpdate(db, config, log))).toBeNull();
  });
});

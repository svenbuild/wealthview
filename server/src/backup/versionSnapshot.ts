// Snapshot before an update (docs/UPDATE.md): when the app opens a database that another version
// ran on last, or that has migrations pending, it writes backups/before-update-<old>-to-<new>-m<last migration>.db before
// the migrations change anything. Right after the copy the database notes its name (UPDATE_SNAPSHOT_SETTING) until the
// migrations succeed: a restart after a failed or interrupted migration finds the note and keeps the copy made before
// it (a crash loop writes nothing new), while any later update, also the same one tried again after a rollback, writes a
// fresh copy.
// The version that ran last is kept in the setting table. The newest UPDATE_SNAPSHOTS_TO_KEEP of these files are kept.
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import type { Logger } from '@wealthview/shared';
import type { Config } from '../config';
import { lastAppliedMigration, openRealDatabase, pendingMigrations, type Db } from '../db/db';
import { assertDataWritable } from '../startError';
import { deleteSetting, getSetting, setSetting } from '../db/repo/settings';
import { backupsDir, writeBackupFile } from './index';

export const LAST_RUN_VERSION_SETTING = 'app_version_last_run';
/** Name of the snapshot of an update whose migrations have not finished yet. */
export const UPDATE_SNAPSHOT_SETTING = 'update_snapshot_pending';
export const UPDATE_SNAPSHOTS_TO_KEEP = 3;
const UPDATE_SNAPSHOT = /^before-update-.+\.db$/;

/** Letters, digits, dots and dashes only, so a version can be part of a file name. */
function fileSafe(version: string): string {
  return version.replace(/[^0-9A-Za-z.-]/g, '_');
}

/**
 * Call before the migrations. Returns the snapshot's path, or null when none is needed (same version and nothing
 * pending, a new database, demo). A version from before this check is named "unknown". A failed snapshot throws, so
 * the update stops before the migrations touch the data.
 */
export function snapshotBeforeUpdate(db: Db, config: Config, log: Logger): string | null {
  const last = lastAppliedMigration(db);
  if (config.demo || last === 0) return null;
  const previous = getSetting(db, LAST_RUN_VERSION_SETTING);
  if (previous === config.version && pendingMigrations(db).length === 0) return null;
  const update = `before-update-${fileSafe(previous ?? 'unknown')}-to-${fileSafe(config.version)}-`;
  const name = `${update}m${String(last).padStart(4, '0')}.db`;
  // An earlier try of this update stopped in its migrations (maybe after some of them): its copy is from before all of
  // them, keep it and write no other (more copies would push it out of the newest few).
  const pending = getSetting(db, UPDATE_SNAPSHOT_SETTING);
  if (pending?.startsWith(update) && existsSync(join(backupsDir(config), pending))) return join(backupsDir(config), pending);
  const file = writeBackupFile(db, config, name);
  setSetting(db, UPDATE_SNAPSHOT_SETTING, name);
  log.info('Backup before update written', { from: previous ?? 'unknown', to: config.version, file });
  pruneUpdateSnapshots(config);
  return file;
}

/** Call after the migrations: this version is now the one that ran last, and the update is complete. */
function recordRunVersion(db: Db, config: Config): void {
  if (config.demo) return;
  if (getSetting(db, LAST_RUN_VERSION_SETTING) !== config.version) setSetting(db, LAST_RUN_VERSION_SETTING, config.version);
  if (getSetting(db, UPDATE_SNAPSHOT_SETTING) !== null) deleteSetting(db, UPDATE_SNAPSHOT_SETTING);
}

/** Opens and migrates the real database with the snapshot first (server start and CLI). */
export function openDatabaseForUpdate(config: Config, log: Logger): Db {
  assertDataWritable(config.dataDir, config.dbPath);
  const db = openRealDatabase(config.dbPath, (opened) => snapshotBeforeUpdate(opened, config, log));
  recordRunVersion(db, config);
  return db;
}

/** Keeps the newest UPDATE_SNAPSHOTS_TO_KEEP snapshots (by time written; the names do not sort by time). */
function pruneUpdateSnapshots(config: Config): void {
  const dir = backupsDir(config);
  const files = readdirSync(dir)
    .filter((name) => UPDATE_SNAPSHOT.test(name))
    .map((name) => ({ path: join(dir, name), time: statSync(join(dir, name)).mtimeMs }))
    .sort((a, b) => b.time - a.time);
  for (const file of files.slice(UPDATE_SNAPSHOTS_TO_KEEP)) rmSync(file.path, { force: true });
}

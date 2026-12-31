// Puts a backup file back as the live database (the server must be stopped). Used by `restoreCli.ts`.
import { accessSync, constants, copyFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { databasePath } from '../config';
import { isDemoDatabase, openDatabase, runMigrations, unknownMigrations, type Db } from '../db/db';
import { deleteAllSessions } from '../db/repo/sessions';
import { errorMessage } from '../errorMessage';

interface RestoreResult {
  /** The restored database file. */
  database: string;
  /** What was in place before, moved aside (not deleted): the database and its -wal and -shm files, if any. */
  savedAs: string[];
}

/** Refuses a file that is not a healthy WealthView database. Opens it read-only, so the file is never changed. */
function assertUsableBackup(path: string): void {
  if (!existsSync(path)) throw new Error(`Backup file not found: ${path}`);
  try {
    accessSync(path, constants.R_OK);
  } catch {
    throw new Error(`${path} cannot be read by this user (often after "docker cp", which gives the file to root). Send the file instead: ... wv restore - < backup.db`);
  }
  // A backup is one complete file. A WAL next to it means a copy of a live database, whose newest data would be lost.
  if (existsSync(`${path}-wal`) && statSync(`${path}-wal`).size > 0) throw new Error(`${path} has a WAL file next to it; use a backup file made by the server`);
  let backup: Database.Database | undefined;
  try {
    backup = new Database(path, { readonly: true, fileMustExist: true });
    const result = backup.pragma('integrity_check', { simple: true });
    if (result !== 'ok') throw new Error(`${path} is damaged and cannot be used (${String(result).split('\n').slice(0, 2).join(' ')}). Take another backup.`);
    const tables = backup.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('setting', 'schema_migration', 'source')").all();
    if (tables.length < 3) throw new Error(`${path} is not a WealthView database`);
    // A rollback must not put a database that a newer version migrated under an older image.
    const unknown = unknownMigrations(backup);
    if (unknown.length > 0) throw new Error(`${path} was made by a newer version (unknown migrations ${unknown.join(', ')}); restore it with the image of that version`);
    if (isDemoDatabase(backup)) throw new Error(`${path} is a demo database; refusing to restore it as real data`);
  } catch (error) {
    if (error instanceof Database.SqliteError) throw new Error(`${path} is ${error.code.startsWith('SQLITE_CORRUPT') ? 'damaged or incomplete' : 'not a SQLite database'}: ${error.message}. Take another backup.`, { cause: error });
    throw error;
  } finally {
    backup?.close();
  }
}

/** Refuses to go on while another process (the running server) has the live database open. Other errors are ignored: a broken database is what a restore is for. */
function assertServerStopped(database: string): void {
  if (!existsSync(database)) return;
  let live: Database.Database | undefined;
  try {
    live = new Database(database, { timeout: 0 });
    live.pragma('locking_mode = EXCLUSIVE');
    live.exec('BEGIN EXCLUSIVE; COMMIT');
    live.pragma('wal_checkpoint(TRUNCATE)'); // a readable database leaves no WAL behind, so removing it later loses nothing
  } catch (error) {
    if (error instanceof Database.SqliteError && error.code === 'SQLITE_BUSY') throw new Error('The server seems to be running. Stop it first, then restore.', { cause: error });
  } finally {
    live?.close();
  }
}

/** Copies `source` to `staged` and applies pending migrations, as a server start would. */
function stage(source: string, staged: string): Db {
  copyFileSync(source, staged);
  const copy = openDatabase(staged);
  try {
    runMigrations(copy);
  } catch (error) {
    copy.close(); // Windows cannot delete an open file
    throw error;
  }
  return copy;
}

const removeDatabase = (path: string) => ['', '-wal', '-shm'].forEach((suffix) => rmSync(path + suffix, { force: true }));

/** Proves that a backup can be restored, on a copy that is deleted afterwards; `look` reads from it. */
export function checkBackup(backupFile: string, dataDir: string, look: (db: Db) => void): void {
  const source = resolve(backupFile);
  assertUsableBackup(source);
  const staged = join(resolve(dataDir), `checking-${process.pid}.tmp`);
  try {
    const copy = stage(source, staged);
    try {
      look(copy);
    } finally {
      copy.close();
    }
  } finally {
    removeDatabase(staged);
  }
}

/**
 * Replaces <dataDir>/wealthview.db with `backupFile`. The server must be stopped (checked).
 * The copy is first opened and migrated under a temporary name, so a copy that does not work never reaches the live path.
 * The current database is then kept next to it as wealthview.db.before-restore-<time> (with its -wal and -shm files),
 * so nothing is lost by a wrong pick.
 */
export function restoreBackup(backupFile: string, dataDir: string, now: Date): RestoreResult {
  const source = resolve(backupFile);
  const database = databasePath(resolve(dataDir), false);
  if (source === database) throw new Error('The backup file is the live database; pick a file from the backups folder');
  assertUsableBackup(source);
  assertServerStopped(database);

  mkdirSync(resolve(dataDir), { recursive: true });
  const staged = `${database}.restoring`;
  removeDatabase(staged);
  try {
    const copy = stage(source, staged);
    try {
      // A login ended since the backup (a lost phone, a new password) must not come back with it.
      deleteAllSessions(copy);
    } finally {
      copy.close();
    }
  } catch (error) {
    removeDatabase(staged);
    throw new Error(`The backup could not be opened and migrated, the live database was not changed: ${errorMessage(error)}`, { cause: error });
  }

  // The old files are copied, not moved, and the new database replaces the live file in one rename: the live path is never missing.
  const stamp = now.toISOString().replace(/[:.]/g, '-');
  const savedAs: string[] = [];
  for (const suffix of ['', '-wal', '-shm']) {
    if (!existsSync(database + suffix)) continue;
    const saved = `${database}.before-restore-${stamp}${suffix}`;
    copyFileSync(database + suffix, saved);
    savedAs.push(saved);
  }
  for (const suffix of ['-wal', '-shm']) rmSync(database + suffix, { force: true }); // they belong to the old database
  renameSync(staged, database);
  return { database, savedAs };
}

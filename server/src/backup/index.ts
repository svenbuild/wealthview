// Nightly backup (DESIGN.md section 4): VACUUM INTO <data dir>/backups/wealthview-YYYY-MM-DD.db, keep the newest 14.
// The sync scheduler (sync/index.ts) calls runNightlyBackup once a night. `restore.ts` puts a backup back.
import { chmodSync, existsSync, mkdirSync, readdirSync, rmSync, renameSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import Database from 'better-sqlite3';
import type { BackupStatus } from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { errorMessage } from '../errorMessage';

export const BACKUPS_TO_KEEP = 14;
const BACKUP_FILE = /^wealthview-\d{4}-\d{2}-\d{2}\.db$/;
/** What a nightly backup leaves when the server is stopped in the middle of it. */
const UNFINISHED_FILE = /^wealthview-\d{4}-\d{2}-\d{2}\.db\.tmp$/;

export interface BackupResult {
  /** Full path of the backup file written. */
  file: string;
  /** Full paths of the older backups deleted to keep 14. */
  pruned: string[];
}

/** Folder of the backups inside the data folder. */
export function backupsDir(config: Config): string {
  return join(config.dataDir, 'backups');
}

/** Backup files, oldest first (the date in the name sorts like the time). Other files in the folder are ignored. */
export function listBackups(config: Config): string[] {
  const dir = backupsDir(config);
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return [];
  return readdirSync(dir)
    .filter((name) => BACKUP_FILE.test(name))
    .sort();
}

// The last failure per data folder, shown in Settings until the next backup works. Kept in memory on purpose:
// a restart means a fresh start, and the next nightly run reports again.
const lastErrors = new Map<string, string>();

/**
 * VACUUM INTO backups/wealthview-YYYY-MM-DD.db (UTC date of `now`) and prune to 14.
 * The copy is written under a temporary name, checked, and renamed into place, so a half-written or damaged file never
 * counts as a backup. A second run on the same day replaces that day's file. Demo mode makes no backups (returns null).
 * Throws on failure after remembering the message for `getBackupStatus`.
 */
export async function runNightlyBackup(db: Db, config: Config, now: Date): Promise<BackupResult | null> {
  if (config.demo) return null;
  try {
    const result = await writeBackup(db, config, now);
    lastErrors.delete(config.dataDir);
    return result;
  } catch (error) {
    lastErrors.set(config.dataDir, errorMessage(error));
    throw error;
  }
}

async function writeBackup(db: Db, config: Config, now: Date): Promise<BackupResult> {
  const name = `wealthview-${now.toISOString().slice(0, 10)}.db`;
  // A database in memory (tests) has no file another connection could open.
  if (db.memory) return { file: writeBackupFile(db, config, name), pruned: prune(config) };
  const { file, temporary } = backupPaths(config, name);
  for (const left of readdirSync(backupsDir(config))) if (UNFINISHED_FILE.test(left)) rmSync(join(backupsDir(config), left), { force: true });
  try {
    finish(temporary, file, await copyInThread(db.name, temporary));
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return { file, pruned: prune(config) };
}

/** Plain JavaScript for a thread of its own: no TypeScript, no imports, so it runs the same from source and from the bundle. */
const COPY_THREAD = `
  const { parentPort, workerData } = require('node:worker_threads');
  const Database = require(workerData.sqlite);
  const open = (path) => new Database(path, { readonly: true, fileMustExist: true, timeout: 5000 });
  const live = open(workerData.from);
  try {
    live.prepare('VACUUM INTO ?').run(workerData.to);
  } finally {
    live.close();
  }
  const copy = open(workerData.to);
  try {
    parentPort.postMessage(copy.pragma('integrity_check', { simple: true }));
  } finally {
    copy.close();
  }
`;

/**
 * Copies the live database in a thread with a connection of its own and checks the copy; gives the result of the check.
 * Both take seconds once a server has run for a year, and nobody could open a page meanwhile.
 */
function copyInThread(from: string, to: string): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
    const thread = new Worker(COPY_THREAD, { eval: true, workerData: { sqlite, from, to } });
    let result: unknown;
    thread.once('message', (message) => (result = message));
    thread.once('error', reject);
    // The thread has closed both files by then.
    thread.once('exit', () => resolve(result));
  });
}

/**
 * VACUUM INTO backups/<name> via a temporary file that is checked and then renamed into place.
 * Names that do not match the nightly pattern (see backupCli.ts) are never pruned.
 */
export function writeBackupFile(db: Db, config: Config, name: string): string {
  const { file, temporary } = backupPaths(config, name);
  try {
    db.prepare('VACUUM INTO ?').run(temporary);
    finish(temporary, file, checkIntegrity(temporary));
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
  return file;
}

/** The backup file and the one it is written to first, in an existing folder. */
function backupPaths(config: Config, name: string): { file: string; temporary: string } {
  const dir = backupsDir(config);
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  const temporary = `${file}.tmp`;
  rmSync(temporary, { force: true });
  return { file, temporary };
}

/** Puts a checked copy into place. */
function finish(temporary: string, file: string, integrity: unknown): void {
  if (integrity !== 'ok') throw new Error(`Backup copy failed the integrity check: ${String(integrity)}`);
  chmodSync(temporary, 0o600); // the history is for the owner only
  renameSync(temporary, file);
}

function checkIntegrity(path: string): unknown {
  const copy = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return copy.pragma('integrity_check', { simple: true });
  } finally {
    copy.close();
  }
}

function prune(config: Config): string[] {
  const old = listBackups(config).slice(0, -BACKUPS_TO_KEEP);
  const dir = backupsDir(config);
  return old.map((name) => {
    const path = join(dir, name);
    rmSync(path, { force: true }); // another run may have pruned it already
    return path;
  });
}

/** Shown in Settings: newest backup (file name, time it was written), how many exist, last failure. */
export function getBackupStatus(config: Config): BackupStatus {
  const files = listBackups(config);
  const newest = files.at(-1);
  return {
    lastBackupAt: newest ? statSync(join(backupsDir(config), newest)).mtime.toISOString() : null,
    lastFile: newest ?? null,
    count: files.length,
    lastError: lastErrors.get(config.dataDir) ?? null,
  };
}

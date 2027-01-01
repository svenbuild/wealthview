// The commands around backups, for `wv` (cli.ts) and the older entry points backup.js and restore.js.
import { createWriteStream, existsSync, readdirSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import Database from 'better-sqlite3';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { loadMasterKey, generatedMasterKeyPath } from '../secrets/index';
import { describeUnreadable, unreadableWith } from '../secrets/unreadable';
import { assertDataWritable, StartError } from '../startError';
import { backupsDir, writeBackupFile } from './index';
import { checkBackup, restoreBackup } from './restore';

/** A snapshot now, also while the server runs. It never replaces a nightly backup and is never deleted. */
export function backupCommand(config: Config): void {
  if (config.demo) throw new Error('Backup works on the real database only; unset WV_DEMO');
  if (!existsSync(config.dbPath)) throw new StartError(`There is no database ${config.dbPath} to back up.`);
  // Never creates or migrates anything: a wrong data folder fails here instead of "backing up" an empty database.
  const db = new Database(config.dbPath, { readonly: true, fileMustExist: true });
  try {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    console.log(`Backup written: ${writeBackupFile(db, config, `manual-${stamp}.db`)}`);
  } finally {
    db.close();
  }
}

/** The backups that are there, newest first. */
function available(config: Config): string {
  const dir = backupsDir(config);
  const files = existsSync(dir) ? readdirSync(dir).filter((name) => name.endsWith('.db')) : [];
  if (files.length === 0) return `There is no backup in ${dir}.`;
  const lines = files.map((name) => ({ name, time: statSync(join(dir, name)).mtime })).sort((a, b) => b.time.getTime() - a.time.getTime());
  return `Backups in ${dir}, newest first:\n${lines.map(({ name, time }) => `  ${time.toISOString().slice(0, 16).replace('T', ' ')}  ${name}`).join('\n')}`;
}

/**
 * Calls `use` with the backup the user named: a path, the bare name of a file in the backups folder, or "-" for a file
 * sent to standard input (from another machine, without copying it into the data folder first).
 */
async function withBackup(config: Config, given: string | undefined, use: (file: string) => void): Promise<void> {
  if (config.demo) throw new Error('This works on the real database only; unset WV_DEMO');
  if (!given || (given.startsWith('-') && given !== '-')) throw new StartError(`Name a backup file, or - to send one.\n${available(config)}`);
  if (given !== '-') return use(given === basename(given) && !existsSync(given) ? join(backupsDir(config), given) : given);
  assertDataWritable(config.dataDir, config.dbPath);
  const received = join(config.dataDir, `received-${process.pid}.tmp`);
  try {
    await pipeline(process.stdin, createWriteStream(received, { mode: 0o600 }));
    if (statSync(received).size === 0) throw new StartError('No data received. Send the file like this: ... wv restore - < backup.db (with docker compose also the option -T).');
    use(received);
  } catch (error) {
    // Its name in the data folder says nothing to who sent it.
    throw error instanceof Error && error.message.includes(received) ? new Error(error.message.replaceAll(received, 'The file sent'), { cause: error }) : error;
  } finally {
    for (const suffix of ['', '-wal', '-shm']) rmSync(received + suffix, { force: true });
  }
}

function contentOf(db: Db): string {
  const { count, last } = db.prepare('SELECT count(*) AS count, max(time) AS last FROM entry').get() as { count: number; last: string | null };
  return `${count} transactions${last ? `, the newest of ${last.slice(0, 10)}` : ''}`;
}

export function restoreCommand(config: Config, given: string | undefined): Promise<void> {
  return withBackup(config, given, (file) => {
    assertDataWritable(config.dataDir, config.dbPath);
    const result = restoreBackup(file, config.dataDir, new Date());
    console.log(`Restored ${result.database} from ${given === '-' ? 'the file sent' : file}`);
    for (const saved of result.savedAs) console.log(`Previous data kept as ${saved}`);
    const db = new Database(result.database, { readonly: true });
    const content = contentOf(db);
    db.close();
    console.log(content === '0 transactions' ? 'It contains no transactions. Was it made before you added anything? Choose another backup to get them back.' : `It contains ${content}.`);
  });
}

/** Opens a copy of the backup as the server would and says what is in it. The live data is not touched. */
export function checkCommand(config: Config, given: string | undefined): Promise<void> {
  return withBackup(config, given, (file) => {
    const keyFile = config.masterKeyFile ?? generatedMasterKeyPath(config.dataDir);
    const key = existsSync(keyFile) ? loadMasterKey(keyFile) : null;
    checkBackup(file, config.dataDir, (db) => {
      console.log(`OK: the backup is complete and works with this version. ${contentOf(db)}.`);
      const missing = key ? describeUnreadable(unreadableWith(db, key, 'all')) : [];
      if (!key) console.log(`There is no master key ${keyFile}, so nothing encrypted was checked.`);
      else if (missing.length === 0) console.log('This server\'s master key can decrypt everything in it.');
      else console.log(`This server's master key can't decrypt:\n${missing.map((line) => `  ${line}`).join('\n')}`);
    });
  });
}

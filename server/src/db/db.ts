import Database from 'better-sqlite3';
import { existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { StartError } from '../startError';

export type Db = Database.Database;

/** Folder of the numbered migration files. Works from source (src/db/) and from the bundle (dist/). */
const MIGRATIONS_DIR = fileURLToPath(new URL('./migrations/', import.meta.url));

/** Setting key that marks a database built by the demo seed. */
export const DEMO_MARKER_KEY = 'demo_database';

export function openDatabase(path: string): Db {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  return db;
}

interface Migration {
  version: number;
  name: string;
  sql: string;
}

/** Reads `<number>_<topic>.sql` files sorted by number. */
export function readMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  return readdirSync(dir)
    .filter((file) => /^\d+_[\w-]+\.sql$/.test(file))
    .map((file) => ({
      version: Number(file.split('_')[0]),
      name: file,
      sql: readFileSync(join(dir, file), 'utf8'),
    }))
    .sort((a, b) => a.version - b.version);
}

/** Versions of the applied migrations; none while the table does not exist yet (a new database). */
function appliedVersions(db: Db): number[] {
  const table = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'schema_migration'").get();
  if (!table) return [];
  return (db.prepare('SELECT version FROM schema_migration ORDER BY version').all() as { version: number }[]).map((row) => row.version);
}

/** Migrations this version has that the database has not applied yet. */
export function pendingMigrations(db: Db): Migration[] {
  const applied = new Set(appliedVersions(db));
  return readMigrations().filter((migration) => !applied.has(migration.version));
}

/** Highest applied migration, 0 for a new database. */
export function lastAppliedMigration(db: Db): number {
  return appliedVersions(db).at(-1) ?? 0;
}

/** Applied migrations this version does not know: a newer version ran on the database. */
export function unknownMigrations(db: Db): number[] {
  const known = new Set(readMigrations().map((migration) => migration.version));
  return appliedVersions(db).filter((version) => !known.has(version));
}

/** Applies every migration not applied yet, each in its own transaction. Returns the names applied now. */
export function runMigrations(db: Db, dir: string = MIGRATIONS_DIR): string[] {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migration (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`);
  const migrations = readMigrations(dir);
  const versions = migrations.map((migration) => migration.version);
  if (new Set(versions).size !== versions.length) throw new Error('Two migration files share one number');

  const isApplied = db.prepare('SELECT 1 FROM schema_migration WHERE version = ?');
  const record = db.prepare('INSERT INTO schema_migration (version, name, applied_at) VALUES (?, ?, ?)');
  const done: string[] = [];
  for (const migration of migrations) {
    // IMMEDIATE takes the write lock first, so a CLI run and a server start never apply the same file twice.
    const applied = db
      .transaction(() => {
        if (isApplied.get(migration.version)) return false;
        db.exec(migration.sql);
        record.run(migration.version, migration.name, new Date().toISOString());
        return true;
      })
      .immediate();
    if (applied) done.push(migration.name);
  }
  return done;
}

/**
 * Refuses paths that would mix demo and real data: demo mode only opens demo.db, normal mode never opens it.
 * An existing demo.db without the demo marker (e.g. a copied real database) is refused too.
 */
export function assertDatabaseAllowed(path: string, demo: boolean): void {
  const isDemoFile = basename(path) === 'demo.db';
  if (demo && !isDemoFile) throw new Error(`Demo mode refuses to open ${path}; it only uses demo.db`);
  if (!demo && isDemoFile) throw new Error(`Refusing to use the demo database ${path} outside demo mode`);
}

/**
 * Whether an existing database file carries the demo marker. Opens it read-only, so a foreign file is never changed.
 * Returns null when the file does not exist.
 */
export function fileIsDemoDatabase(path: string): boolean | null {
  if (!existsSync(path)) return null;
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return isDemoDatabase(db);
  } finally {
    db.close();
  }
}

/**
 * Opens and migrates the real database. Refuses demo.db by name, any file that carries the demo marker, and a database
 * that a newer version migrated (an older image would run on tables it does not know, e.g. after a wrong `latest`).
 * `beforeMigrations` runs on the opened database before any migration (the snapshot before an update, versionSnapshot.ts).
 */
export function openRealDatabase(path: string, beforeMigrations?: (db: Db) => void): Db {
  assertDatabaseAllowed(path, false);
  if (fileIsDemoDatabase(path)) throw new StartError(`${path} is a demo database; refusing to use it as real data`);
  const db = openDatabase(path);
  try {
    const unknown = unknownMigrations(db);
    if (unknown.length > 0) {
      throw new StartError(`${path} was migrated by a newer version of WealthView (unknown migrations ${unknown.join(', ')}); start that version, or restore a backup made by this one`);
    }
    beforeMigrations?.(db);
    runMigrations(db);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

export function isDemoDatabase(db: Db): boolean {
  const hasSettings = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'setting'").get();
  if (!hasSettings) return false;
  return db.prepare('SELECT 1 FROM setting WHERE key = ?').get(DEMO_MARKER_KEY) !== undefined;
}

// Read models built from whole tables stay in memory until one of their tables changes. Reading them again for every
// page and every recompute was most of the server's work (hundreds of thousands of rows over a few years).
//
// Triggers of this connection count the changed rows per table, so every way to change a row counts: a repo function,
// a cascade, plain SQL. A commit of another connection (the CLI) counts for every table (PRAGMA data_version).
import type { Db } from './db';

/**
 * Written by a recompute, hundreds of thousands of rows one by one: a trigger would triple the time of that. Their
 * changes are what is left of all changes of the connection (total_changes) without the counted ones of every other table.
 * A statement on another table that fails halfway lowers that number, so it alone can miss a change: whatever writes
 * these tables does it through `write` below, which never leaves an old value behind.
 */
const ENGINE_TABLES = ['daily_flow', 'daily_position', 'engine_meta', 'realized_event'];

type Table = 'account' | 'asset' | 'balance_snapshot' | 'entry' | 'entry_note' | 'entry_override' | 'party_category' | 'plan_cost' | 'price_daily' | 'price_latest' | 'setting' | 'shop_answer' | 'source' | 'transfer_link';
/**
 * What a kept value depends on: a table, `<table> deletes` for one whose new and changed rows do not matter to it, or the
 * engine tables together.
 */
type CountedTable = Table | `${Table} deletes` | 'engine tables';

const versions = new WeakMap<Db, { get(): unknown }>();

/** Goes up with every commit of another connection (PRAGMA data_version), asked through one prepared statement: a page asks thousands of times. */
export function dataVersion(db: Db): string {
  let statement = versions.get(db);
  if (!statement) versions.set(db, (statement = db.prepare('PRAGMA data_version').pluck()));
  return String(statement.get());
}

type Counts = (counted: CountedTable) => number;
const countsOf = new WeakMap<Db, Counts>();

/** Changed rows per table on this connection; null while they cannot be counted yet. */
function changeCounts(db: Db): Counts | null {
  const known = countsOf.get(db);
  if (known) return known;
  // Triggers created inside a transaction would be gone after a rollback, and the count would stand still.
  if (db.inTransaction) return null;
  // A statement on many rows (a source removed) that fires a temporary trigger writes to the temporary database: kept in
  // memory, so a container without a temp folder can still do it.
  db.pragma('temp_store = MEMORY');
  const counts = new Map<string, number>();
  let counted = 0;
  const count = (name: string) => counts.set(name, (counts.get(name) ?? 0) + 1);
  // Plain tables only (a virtual one has no triggers), whatever their name: the file may hold tables of another tool.
  const tables = db.prepare("SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\'").pluck().all() as string[];
  const quoted = (name: string) => `"${name.replaceAll('"', '""')}"`;
  for (const table of tables.filter((name) => !ENGINE_TABLES.includes(name))) {
    for (const event of ['INSERT', 'UPDATE', 'DELETE']) {
      const name = `wv_${table}_${event.toLowerCase()}`;
      db.function(name, () => {
        counted++;
        count(table);
        if (event === 'DELETE') count(`${table} deletes`);
        return null;
      });
      db.exec(`CREATE TEMP TRIGGER IF NOT EXISTS ${quoted(name)} AFTER ${event} ON main.${quoted(table)} BEGIN SELECT ${quoted(name)}(); END`);
    }
  }
  const allChanges = db.prepare('SELECT total_changes()').pluck();
  const read: Counts = (name) => (name === 'engine tables' ? (allChanges.get() as number) - counted : (counts.get(name) ?? 0));
  countsOf.set(db, read);
  return read;
}

export interface Kept<Args extends string[], T> {
  /** The kept value for `args`, or the one `load` makes now. Shared by every caller: never change it. */
  (db: Db, ...args: Args): T;
  /**
   * For a caller that writes the tables itself: `work` does it in one transaction and returns what they hold then, so
   * nobody reads the rows back.
   */
  write(db: Db, work: () => { args: Args; value: T }[]): void;
}

/** Values kept per database for different arguments (currencies, views); the one unused for longest goes first. */
const MAX_VALUES = 4;

/** `load` with its results kept until a row of `tables` changes; `most` of them at a time. */
export function keepUntilChanged<Args extends string[], T>(tables: readonly CountedTable[], load: (db: Db, ...args: Args) => T, most = MAX_VALUES): Kept<Args, T> {
  const keptOf = new WeakMap<Db, Map<string, { stamp: string; value: T }>>();
  const stampOf = (db: Db) => {
    const counts = changeCounts(db);
    return counts && `${dataVersion(db)}|${tables.map(counts).join('|')}`;
  };
  const put = (db: Db, key: string, stamp: string | null, value: T) => {
    if (stamp === null) return;
    let values = keptOf.get(db);
    if (!values) keptOf.set(db, (values = new Map()));
    // A value of an earlier state of the tables is never used again: its memory goes at once.
    for (const [other, known] of values) if (known.stamp !== stamp) values.delete(other);
    values.delete(key);
    values.set(key, { stamp, value });
    if (values.size > most) values.delete(values.keys().next().value!);
  };
  const kept = (db: Db, ...args: Args): T => {
    const key = args.join('|');
    const stamp = stampOf(db);
    const values = keptOf.get(db);
    const known = values?.get(key);
    if (known && known.stamp === stamp) {
      values!.delete(key);
      values!.set(key, known);
      return known.value;
    }
    const value = load(db, ...args);
    // Kept under the stamp from before loading: a change committed meanwhile (another connection) makes it old. Not what
    // was read inside a transaction: a rollback would take it back.
    if (!db.inTransaction) put(db, key, stamp, value);
    return value;
  };
  const write = (db: Db, work: () => { args: Args; value: T }[]) => {
    const version = dataVersion(db);
    const written = work();
    const stamp = stampOf(db);
    // Another connection committed around it, or a transaction around it can still take it back: read again next time.
    if (db.inTransaction || !stamp?.startsWith(`${version}|`)) {
      keptOf.delete(db);
      return;
    }
    for (const { args, value } of written) put(db, args.join('|'), stamp, value);
  };
  return Object.assign(kept, { write });
}

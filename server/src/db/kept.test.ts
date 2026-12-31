import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { describe, expect, it } from 'vitest';
import { openDatabase, runMigrations, type Db } from './db';
import { keepUntilChanged } from './kept';

function database(path = ':memory:'): Db {
  const db = openDatabase(path);
  runMigrations(db);
  return db;
}

const addAccount = (db: Db, id: string) =>
  db.prepare("INSERT INTO account (id, source_id, external_id, name, type) VALUES (?, 'manual', ?, ?, 'wallet')").run(id, id, id);
const addEntry = (db: Db, id: string, accountId: string) =>
  db
    .prepare("INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount) VALUES (?, ?, ?, '2026-01-01T00:00:00.000Z', ?, 'deposit', 'CHF', '1')")
    .run(id, accountId, id, id);

/** Two connections to one database file. */
function withTwoConnections(work: (db: Db, other: Db) => void) {
  const folder = mkdtempSync(join(tmpdir(), 'wealthview-kept-'));
  const db = database(join(folder, 'a.db'));
  const other = openDatabase(join(folder, 'a.db'));
  try {
    work(db, other);
  } finally {
    other.close();
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

/** Counts entries, and how often it was asked to. */
function counter(tables: Parameters<typeof keepUntilChanged>[0] = ['entry']) {
  let loads = 0;
  const count = keepUntilChanged(tables, (db: Db, account: string) => {
    loads++;
    return db.prepare('SELECT COUNT(*) FROM entry WHERE account_id = ?').pluck().get(account) as number;
  });
  return { count, loads: () => loads };
}

describe('keepUntilChanged', () => {
  it('loads once per argument until a row of its tables changes, however it changes', () => {
    const db = database();
    addAccount(db, 'A');
    addAccount(db, 'B');
    const { count, loads } = counter();
    expect([count(db, 'A'), count(db, 'A'), count(db, 'B')]).toEqual([0, 0, 0]);
    expect(loads()).toBe(2);
    addEntry(db, 'e1', 'A');
    expect([count(db, 'A'), count(db, 'A')]).toEqual([1, 1]);
    expect(loads()).toBe(3);
    // A table it does not read.
    db.prepare("INSERT INTO setting (key, value) VALUES ('a', 'b')").run();
    db.prepare("UPDATE asset SET name = 'x' WHERE id = 'CHF'").run();
    expect(count(db, 'A')).toBe(1);
    expect(loads()).toBe(3);
    // A cascade: the account goes and takes its entry along.
    db.prepare("DELETE FROM account WHERE id = 'A'").run();
    expect(count(db, 'A')).toBe(0);
    db.prepare("UPDATE entry SET amount = '2'").run();
    expect(loads()).toBe(4);
  });

  it('works beside tables of another tool, whatever their name', () => {
    const db = database();
    addAccount(db, 'A');
    db.exec('CREATE TABLE "entry-old" (a); CREATE TABLE "order" (a); CREATE TABLE "with ""quotes"" in it" (a); CREATE VIRTUAL TABLE search USING fts5 (text)');
    const { count } = counter(['entry', 'engine tables']);
    expect(count(db, 'A')).toBe(0);
    db.exec(`INSERT INTO "entry-old" VALUES (1); INSERT INTO "order" VALUES (1); INSERT INTO "with ""quotes"" in it" VALUES (1); INSERT INTO search VALUES ('x')`);
    addEntry(db, 'e1', 'A');
    expect(count(db, 'A')).toBe(1);
  });

  it('needs no temp folder: what its triggers write stays in memory', () => {
    const db = database();
    counter().count(db, 'A');
    const MEMORY = 2;
    expect(db.pragma('temp_store', { simple: true })).toBe(MEMORY);
    expect(db.prepare('SELECT COUNT(*) FROM sqlite_temp_master').pluck().get()).toBeGreaterThan(0);
  });

  it('can depend on the deleted rows of a table only', () => {
    const db = database();
    addAccount(db, 'A');
    const { count, loads } = counter(['entry deletes']);
    addEntry(db, 'e1', 'A');
    expect(count(db, 'A')).toBe(1);
    db.prepare("UPDATE entry SET amount = '2'").run();
    addEntry(db, 'e2', 'A');
    expect(count(db, 'A')).toBe(1);
    db.prepare("DELETE FROM entry WHERE id = 'e1'").run();
    expect([count(db, 'A'), loads()]).toEqual([1, 2]);
  });

  it('sees every change of the engine tables, and only those, without a trigger on them', () => {
    const db = database();
    addAccount(db, 'A');
    addEntry(db, 'e1', 'A');
    let loads = 0;
    const positions = keepUntilChanged(['engine tables'], (of: Db) => {
      loads++;
      return of.prepare('SELECT COUNT(*) FROM daily_position').pluck().get() as number;
    });
    const check = (rows: number, expectedLoads: number) => expect([positions(db), positions(db), loads]).toEqual([rows, rows, expectedLoads]);
    check(0, 1);
    // Every other table: nothing to load again, however its rows change.
    addEntry(db, 'e2', 'A');
    db.prepare("UPDATE entry SET amount = '3'").run();
    db.prepare("INSERT INTO entry_override (entry_id, ignored) VALUES ('e2', 1)").run();
    db.prepare("DELETE FROM entry WHERE id = 'e2'").run();
    db.prepare("INSERT INTO setting (key, value) VALUES ('a', 'b') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run();
    db.prepare("INSERT INTO setting (key, value) VALUES ('a', 'c') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run();
    db.prepare("INSERT INTO session (id_hash, created_at, expires_at) VALUES ('s', 'a', 'b')").run();
    db.prepare("INSERT INTO price_latest (asset_id, chf, time, provider) VALUES ('USD', 1, 't', 'p')").run();
    check(0, 1);
    const add = db.prepare("INSERT INTO daily_position (currency, day, account_id, asset_id, quantity, value, cost) VALUES ('CHF', ?, 'A', 'CHF', '1', 1, 1)");
    for (const day of ['2026-01-01', '2026-01-02', '2026-01-03']) add.run(day);
    check(3, 2);
    db.prepare('UPDATE daily_position SET value = 2').run();
    check(3, 3);
    db.prepare("DELETE FROM daily_position WHERE day = '2026-01-01'").run();
    check(2, 4);
    // A cascade, together with a change of the same size elsewhere.
    db.prepare("DELETE FROM account WHERE id = 'A'").run();
    check(0, 5);
    db.prepare('DELETE FROM daily_position').run();
    check(0, 5);
  });

  it('is right during and after a transaction that is rolled back', () => {
    const db = database();
    addAccount(db, 'A');
    const { count } = counter();
    // The very first question comes inside a transaction: nothing can be counted yet.
    expect(() =>
      db.transaction(() => {
        addEntry(db, 'e1', 'A');
        expect(count(db, 'A')).toBe(1);
        throw new Error('stop');
      })(),
    ).toThrow('stop');
    expect(count(db, 'A')).toBe(0);
    expect(() =>
      db.transaction(() => {
        addEntry(db, 'e2', 'A');
        expect(count(db, 'A')).toBe(1);
        throw new Error('stop');
      })(),
    ).toThrow('stop');
    expect(count(db, 'A')).toBe(0);
    addEntry(db, 'e3', 'A');
    expect(count(db, 'A')).toBe(1);
  });

  it('sees what another connection committed', () =>
    withTwoConnections((db, other) => {
      addAccount(db, 'A');
      const { count } = counter();
      expect(count(db, 'A')).toBe(0);
      addEntry(other, 'e1', 'A');
      expect(count(db, 'A')).toBe(1);
    }));

  it('keeps what a writer says it wrote, unless another connection wrote too', () =>
    withTwoConnections((db, other) => {
      addAccount(db, 'A');
      const { count, loads } = counter();
      count(db, 'A');
      const add = (id: string, value: number, before = () => {}) =>
        count.write(db, () => {
          before();
          db.transaction(() => addEntry(db, id, 'A')).immediate();
          return [{ args: ['A'], value }];
        });
      add('e1', 1);
      expect(count(db, 'A')).toBe(1);
      expect(loads()).toBe(1);
      add('e2', 2, () => addEntry(other, 'x', 'A'));
      expect(count(db, 'A')).toBe(3);
      expect(loads()).toBe(2);
    }));

  it('does not keep what a writer wrote inside a transaction that is rolled back', () => {
    const db = database();
    addAccount(db, 'A');
    const { count } = counter();
    expect(count(db, 'A')).toBe(0);
    expect(() =>
      db.transaction(() => {
        count.write(db, () => {
          db.transaction(() => addEntry(db, 'e1', 'A'))();
          return [{ args: ['A'], value: 1 }];
        });
        expect(count(db, 'A')).toBe(1);
        throw new Error('stop');
      })(),
    ).toThrow('stop');
    expect(count(db, 'A')).toBe(0);
  });

  it('leaves no old value behind when it does not keep the new one', () => {
    const db = database();
    addAccount(db, 'A');
    const total = keepUntilChanged(['engine tables'], (of: Db) => of.prepare('SELECT SUM(value) FROM daily_position').pluck().get() as number);
    db.prepare("INSERT INTO daily_position (currency, day, account_id, asset_id, quantity, value, cost) VALUES ('CHF', '2026-01-01', 'A', 'CHF', '1', 5, 1)").run();
    expect(total(db)).toBe(5);
    // Fails after its trigger fired: one change of the engine tables less is counted.
    expect(() => db.prepare("INSERT INTO price_daily (asset_id, day, chf, provider) VALUES ('NOPE', '2026-01-01', 1, 'p')").run()).toThrow('FOREIGN KEY');
    db.transaction(() =>
      total.write(db, () => {
        db.prepare('UPDATE daily_position SET value = 6').run();
        return [{ args: [], value: 6 }];
      }),
    )();
    expect(total(db)).toBe(6);
  });

  it('does not keep it either when another connection writes right after it', () =>
    withTwoConnections((db, other) => {
      // The version is asked before and after the work: the other connection writes just before an answer is given.
      const pragma = db.pragma.bind(db);
      let asked = 0;
      let writeBefore = 0;
      addAccount(db, 'A');
      db.pragma = ((source: string, options?: Parameters<Db['pragma']>[1]) => {
        if (source === 'data_version' && ++asked === writeBefore) other.prepare('DELETE FROM entry').run();
        return pragma(source, options);
      }) as Db['pragma'];
      for (const late of [1, 2, 3, 4]) {
        db.prepare('DELETE FROM entry').run();
        const { count } = counter();
        count(db, 'A');
        asked = 0;
        writeBefore = late;
        count.write(db, () => {
          db.transaction(() => addEntry(db, `e${late}`, 'A')).immediate();
          return [{ args: ['A'], value: 1 }];
        });
        writeBefore = 0;
        expect(count(db, 'A'), `written before question ${late}`).toBe(db.prepare('SELECT COUNT(*) FROM entry').pluck().get());
      }
    }));

  it('lets go of the values of an earlier state', async () => {
    const db = database();
    addAccount(db, 'A');
    const made: WeakRef<{ day: string }>[] = [];
    const rows = keepUntilChanged(['entry'], (_db: Db, day: string) => {
      const value = { day };
      made.push(new WeakRef(value));
      return value;
    });
    for (const day of ['monday', 'tuesday', 'wednesday']) {
      addEntry(db, day, 'A');
      rows(db, day);
    }
    setFlagsFromString('--expose-gc');
    // A WeakRef holds its target until the current job ends.
    await new Promise((resolve) => setTimeout(resolve, 0));
    (runInNewContext('gc') as () => void)();
    expect(made.map((ref) => ref.deref()?.day)).toEqual([undefined, undefined, 'wednesday']);
  });

  it('keeps few values per database, the newest', () => {
    const db = database();
    const { count, loads } = counter();
    for (const account of ['a', 'b', 'c', 'd', 'e']) count(db, account);
    count(db, 'e');
    expect(loads()).toBe(5);
    count(db, 'a');
    expect(loads()).toBe(6);
  });
});

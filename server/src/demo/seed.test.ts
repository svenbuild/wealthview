import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import { openDatabase, openRealDatabase, runMigrations, type Db } from '../db/db';
import { memoryDb } from '../db/testing';
import { prepareDemoDatabase, seedDemo } from './seed';
import { DEMO_UNPRICED_ASSET, demoAssets, demoEntries, demoLinks, demoPrices, demoTransfers } from './story';

async function seededMemoryDb() {
  const db = memoryDb();
  await seedDemo(db);
  return db;
}

const count = (db: ReturnType<typeof openDatabase>, sql: string) => (db.prepare(sql).get() as { n: number }).n;

/** SHA-256 over the content of every table (migration bookkeeping excluded, it holds apply times). */
function databaseContentHash(db: Db): string {
  const hash = createHash('sha256');
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT IN ('schema_migration', 'sqlite_sequence') ORDER BY name")
    .all() as { name: string }[];
  for (const { name } of tables) {
    const columns = (db.prepare(`PRAGMA table_info(${name})`).all() as { name: string }[]).map((column) => column.name);
    const rows = db.prepare(`SELECT * FROM ${name} ORDER BY ${columns.join(', ')}`).raw().all();
    hash.update(name);
    hash.update(JSON.stringify(rows, (_key, value) => (Buffer.isBuffer(value) ? value.toString('base64') : value)));
  }
  return hash.digest('hex');
}

describe('demo seed', () => {
  it('is deterministic: two runs produce identical database content', async () => {
    const first = databaseContentHash(await seededMemoryDb());
    const second = databaseContentHash(await seededMemoryDb());
    expect(first).toBe(second);
  });

  it('stores exactly the exported demo story', async () => {
    const db = await seededMemoryDb();
    const ids = (db.prepare('SELECT id FROM entry ORDER BY id').all() as { id: string }[]).map((row) => row.id);
    expect(ids).toEqual(demoEntries.map((entry) => entry.id).sort());
    expect(count(db, 'SELECT COUNT(*) AS n FROM price_daily')).toBe(demoPrices.length);
    expect(count(db, 'SELECT COUNT(*) AS n FROM transfer_link')).toBe(demoLinks.length);
  });

  it('covers the story required by DESIGN.md 7.1', async () => {
    const db = await seededMemoryDb();
    expect(db.prepare("SELECT kind FROM source WHERE id NOT IN ('transit', 'manual') ORDER BY kind").all()).toEqual([
      { kind: 'kraken' },
      { kind: 'onekey' },
      { kind: 'revolutx' },
    ]);
    expect(demoAssets.length).toBeGreaterThanOrEqual(11);
    expect(demoAssets.some((asset) => asset.id === 'USDC')).toBe(true);
    // 3 years of history.
    expect(demoEntries.map((entry) => entry.time).sort()[0]!.slice(0, 10) <= '2023-12-03').toBe(true);
    for (const kind of ['deposit', 'withdrawal', 'trade', 'fee', 'income', 'internal']) {
      expect(count(db, `SELECT COUNT(*) AS n FROM entry WHERE kind = '${kind}'`)).toBeGreaterThan(0);
    }
    // A crypto swap (trade group without fiat legs) and trades paid in USD and EUR.
    expect(count(db, "SELECT COUNT(DISTINCT group_id) AS n FROM entry WHERE kind = 'trade' AND asset_id = 'USD'")).toBe(1);
    expect(count(db, "SELECT COUNT(*) AS n FROM entry WHERE kind = 'trade' AND asset_id = 'EUR'")).toBeGreaterThan(10);
    expect(demoTransfers.filter((transfer) => transfer.expected === 'ambiguous')).toHaveLength(1);
    // The unpriced asset has no price and is held only briefly.
    expect(demoPrices.some((price) => price.assetId === DEMO_UNPRICED_ASSET)).toBe(false);
    const unpriced = demoEntries.filter((entry) => entry.assetId === DEMO_UNPRICED_ASSET).map((entry) => Date.parse(entry.time));
    expect((Math.max(...unpriced) - Math.min(...unpriced)) / 86_400_000).toBeLessThan(30);
    // One failed sync.
    expect(count(db, 'SELECT COUNT(*) AS n FROM sync_state WHERE last_error IS NOT NULL')).toBe(1);
    // USD prices exist so the USD view can be derived.
    expect(count(db, "SELECT COUNT(*) AS n FROM price_daily WHERE asset_id = 'USD'")).toBeGreaterThan(700);
  });

  it('demo mode refuses the real database and foreign demo files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    await expect(prepareDemoDatabase(join(dir, 'wealthview.db'))).rejects.toThrow(/Demo mode refuses/);
    const foreign = openDatabase(join(dir, 'demo.db'));
    runMigrations(foreign);
    foreign.close();
    await expect(prepareDemoDatabase(join(dir, 'demo.db'))).rejects.toThrow(/not a demo database/);
  });

  it('does not change a foreign file while refusing it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    const foreign = new Database(join(dir, 'demo.db'));
    foreign.exec("CREATE TABLE important (value TEXT); INSERT INTO important VALUES ('keep');");
    foreign.close();
    await expect(prepareDemoDatabase(join(dir, 'demo.db'))).rejects.toThrow(/not a demo database/);
    const check = new Database(join(dir, 'demo.db'), { readonly: true });
    expect(check.pragma('journal_mode', { simple: true })).toBe('delete');
    expect(check.prepare('SELECT value FROM important').get()).toEqual({ value: 'keep' });
    check.close();
  });

  it('refuses a demo.db link, even a dangling one, and never creates its target', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    try {
      symlinkSync(join(dir, 'wealthview.db'), join(dir, 'demo.db'), 'file');
    } catch {
      return; // Creating links needs extra rights on Windows; CI (Linux) runs this test.
    }
    await expect(prepareDemoDatabase(join(dir, 'demo.db'))).rejects.toThrow(/is a link/);
    expect(existsSync(join(dir, 'wealthview.db'))).toBe(false);
  });

  it('normal mode refuses a demo database renamed to the real file name', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    const demo = await prepareDemoDatabase(join(dir, 'demo.db'));
    await demo.backup(join(dir, 'wealthview.db'));
    demo.close();
    expect(() => openRealDatabase(join(dir, 'wealthview.db'))).toThrow(/is a demo database/);
  });

  it('creates a missing data folder (fresh checkout)', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'wv-demo-')), 'missing', 'demo.db');
    const db = await prepareDemoDatabase(path);
    expect(db.prepare("SELECT value FROM setting WHERE key = 'demo_database'").get()).toEqual({ value: '1' });
    db.close();
  });

  it('builds in its own folder, leaves other files alone and cleans up', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    writeFileSync(join(dir, 'demo.db.building'), 'someone else');
    writeFileSync(join(dir, 'demo.db-wal'), 'stale journal');
    // An old build folder of someone else is not touched either.
    mkdirSync(join(dir, '.demo-build-old'));
    utimesSync(join(dir, '.demo-build-old'), new Date(2000, 0, 1), new Date(2000, 0, 1));
    const db = await prepareDemoDatabase(join(dir, 'demo.db'));
    expect(db.prepare("SELECT value FROM setting WHERE key = 'demo_database'").get()).toEqual({ value: '1' });
    db.close();
    expect(readFileSync(join(dir, 'demo.db.building'), 'utf8')).toBe('someone else');
    expect(readdirSync(dir).filter((name) => name.startsWith('.demo-build-'))).toEqual(['.demo-build-old']);
  });

  it('refuses a second start while the first holds the demo database, and the first keeps working', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    const path = join(dir, 'demo.db');
    const first = await prepareDemoDatabase(path);
    await expect(prepareDemoDatabase(path)).rejects.toThrow(/Another demo server/);
    expect(first.prepare("SELECT value FROM setting WHERE key = 'demo_database'").get()).toEqual({ value: '1' });
    first.close();
    // Closing released the lock: a new start works.
    const second = await prepareDemoDatabase(path);
    second.close();
  });

  it('explains an old lock file that is not a lock database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    writeFileSync(join(dir, 'demo.db.lock'), '12345');
    await expect(prepareDemoDatabase(join(dir, 'demo.db'))).rejects.toThrow(/not a lock database/);
  });

  it('releases the lock after a refused start', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    const foreign = openDatabase(join(dir, 'demo.db'));
    runMigrations(foreign);
    foreign.close();
    await expect(prepareDemoDatabase(join(dir, 'demo.db'))).rejects.toThrow(/not a demo database/);
    const probe = new Database(join(dir, 'demo.db.lock'), { timeout: 0 });
    expect(() => probe.exec('BEGIN IMMEDIATE')).not.toThrow();
    probe.close();
  });

  it('rebuilds an existing demo database', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-demo-'));
    const path = join(dir, 'demo.db');
    const first = await prepareDemoDatabase(path);
    const hash = databaseContentHash(first);
    first.prepare("INSERT INTO setting (key, value) VALUES ('changed', '1')").run();
    first.close();
    const second = await prepareDemoDatabase(path);
    expect(databaseContentHash(second)).toBe(hash);
    second.close();
  });
});

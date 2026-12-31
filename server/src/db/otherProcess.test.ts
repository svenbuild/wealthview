// What the server keeps in memory (kept.ts) must not hide what another process writes into the database: the CLI, a
// tool the owner uses on the file, a migration of another version. A restore needs the server stopped (restore.ts), so
// it always starts with empty memory.
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OverviewResponse, ReconciliationResponse, TransactionsResponse } from '@wealthview/shared';
import { recomputeAll } from '../sync/recompute';
import { DEMO_NOW } from '../config';
import { seedDemo } from '../demo/seed';
import { createTestServer } from '../testServer';
import { openDatabase, runMigrations, type Db } from './db';

const folder = mkdtempSync(join(tmpdir(), 'wealthview-other-process-'));
const path = join(folder, 'a.db');
const TODAY = DEMO_NOW.slice(0, 10);
let db: Db;
let get: <T>(url: string) => Promise<T>;

/** Runs SQL on the file in a process of its own, as its own connection. */
function otherProcess(sql: string): void {
  const sqlite = createRequire(import.meta.url).resolve('better-sqlite3');
  const script = `const db = require(${JSON.stringify(sqlite)})(process.argv[1]); db.pragma('foreign_keys = ON'); db.exec(process.argv[2]); db.close();`;
  execFileSync(process.execPath, ['-e', script, path, sql], { windowsHide: true });
}

/** Every answer is what a server that has nothing in memory yet gives on the same file. */
async function expectFresh(urls: string[]): Promise<void> {
  const other = openDatabase(path);
  try {
    const { inject } = await createTestServer({ db: other });
    // The percents of Invest and Crypto are those of a view: it counts with the entries of the last recompute, like the
    // stored numbers of "All" beside it. A server that just started has had none.
    const ofAll = (answer: object) => ({ ...answer, groups: undefined });
    for (const url of urls) expect(ofAll(await get(url)), url).toEqual(ofAll((await inject({ method: 'GET', url })).json() as object));
  } finally {
    other.close();
  }
}

beforeAll(async () => {
  db = openDatabase(path);
  runMigrations(db);
  await seedDemo(db);
  recomputeAll(db, TODAY);
  const { inject } = await createTestServer({ db });
  get = async <T>(url: string) => {
    const answer = await inject({ method: 'GET', url });
    expect(answer.statusCode, answer.body).toBe(200);
    return answer.json() as T;
  };
});

afterAll(() => {
  db.close();
  rmSync(folder, { recursive: true, force: true });
});

const OVERVIEW = '/api/overview?range=ALL&currency=CHF';
const PAGES = [OVERVIEW, '/api/overview?range=1Y&currency=USD', '/api/assets', '/api/assets/BTC?range=ALL', '/api/transactions?limit=20', '/api/operations?limit=20', '/api/reconciliation'];

describe('a change by another process', () => {
  it.each([
    ['the engine tables', "UPDATE daily_position SET value = value * 2 WHERE currency = 'CHF' AND day = '2026-01-15'"],
    ['daily prices', "UPDATE price_daily SET chf = chf * 1.5 WHERE asset_id = 'BTC' AND day >= '2026-11-10'"],
    ['the latest price', "UPDATE price_latest SET chf = chf * 1.1 WHERE asset_id = 'BTC'"],
    ['entries', "UPDATE entry SET amount = '-1', note = 'changed' WHERE external_id = 'kr-wd-chf'"],
    ['a hidden asset', "UPDATE asset SET hidden = 1 WHERE id = 'SOL'"],
    ['a removed account', "DELETE FROM account WHERE name = 'OneKey Arbitrum'"],
    ['a migration that adds a column, a table and an index', 'ALTER TABLE entry ADD COLUMN extra TEXT; CREATE TABLE later (a); CREATE INDEX later_entry ON entry (extra)'],
  ])('shows on every page: %s', async (_name, sql) => {
    for (const url of PAGES) await get(url);
    otherProcess(sql);
    await expectFresh(PAGES);
  });

  it('is in the next recompute, which leaves the same rows as one of a server that just started', () => {
    otherProcess("UPDATE entry SET amount = '-2500' WHERE external_id = 'kr-wd-chf'; UPDATE daily_position SET cost = 1 WHERE day = '2025-01-15'; DELETE FROM realized_event WHERE currency = 'USD' AND id % 3 = 0");
    recomputeAll(db, TODAY);
    const tables = (of: Db) =>
      ['daily_position ORDER BY currency, day, account_id, asset_id', 'daily_flow ORDER BY currency, entry_id, kind', 'engine_meta ORDER BY currency, key'].map((table) => of.prepare(`SELECT * FROM ${table}`).all());
    const events = (of: Db) => of.prepare('SELECT currency, entry_group, time, account_id, asset_id, quantity, proceeds, cost, pnl FROM realized_event ORDER BY currency, time, id').all();
    const written = [...tables(db), events(db)];
    const other = openDatabase(path);
    for (const table of ['daily_position', 'daily_flow', 'engine_meta', 'realized_event']) other.prepare(`DELETE FROM ${table}`).run();
    recomputeAll(other, TODAY);
    expect([...tables(other), events(other)]).toEqual(written);
    other.close();
  });

  it('keeps counting after a migration that builds a table anew', async () => {
    await get(OVERVIEW);
    otherProcess(
      "PRAGMA foreign_keys = OFF; BEGIN; CREATE TABLE price_new (asset_id TEXT NOT NULL REFERENCES asset (id) ON DELETE CASCADE, day TEXT NOT NULL, chf REAL NOT NULL, provider TEXT NOT NULL, PRIMARY KEY (asset_id, day)); INSERT INTO price_new SELECT * FROM price_daily; DROP TABLE price_daily; ALTER TABLE price_new RENAME TO price_daily; COMMIT",
    );
    await expectFresh(PAGES);
    const before = await get<OverviewResponse>(OVERVIEW);
    db.prepare("UPDATE price_daily SET chf = chf * 3 WHERE asset_id = 'BTC'").run();
    db.prepare("DELETE FROM price_latest WHERE asset_id = 'BTC'").run();
    const after = await get<OverviewResponse>(OVERVIEW);
    expect(after.tiles.netWorth).toBeGreaterThan(before.tiles.netWorth);
    await expectFresh([OVERVIEW]);
    expect((await get<TransactionsResponse>('/api/transactions')).total).toBeGreaterThan(0);
    expect((await get<ReconciliationResponse>('/api/reconciliation')).rows.length).toBeGreaterThan(0);
  });
});

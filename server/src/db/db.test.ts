import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { databasePath } from '../config';
import { assertDatabaseAllowed, openDatabase, readMigrations, runMigrations } from './db';

const TABLES = [
  'source',
  'sync_state',
  'account',
  'asset',
  'entry',
  'entry_override',
  'transfer_link',
  'balance_snapshot',
  'price_daily',
  'price_latest',
  'daily_position',
  'realized_event',
  'daily_flow',
  'engine_meta',
  'session',
  'setting',
  'two_factor',
  'recovery_code',
  'kursliste',
];

describe('migration runner', () => {
  it('applies all migrations on an empty database and creates the full schema', () => {
    const db = openDatabase(':memory:');
    expect(runMigrations(db)).toEqual(['0001_init.sql', '0101_two_factor.sql', '0102_auto_price.sql', '0103_retry_at.sql', '0104_kursliste.sql', '0105_duplicates_and_notes.sql', '0106_manual_source.sql', '0107_hidden_sources.sql', '0108_bank_pairs.sql', '0109_right_places.sql', '0110_account_labels.sql', '0111_fund_commission.sql', '0112_spending_categories.sql', '0113_misnamed_prices.sql', '0114_plan.sql', '0115_year_amounts.sql', '0116_shops.sql', '0117_used.sql', '0118_entry_note.sql', '0119_tax_document.sql', '0120_picked_logo.sql', '0121_passkey.sql']);
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => (row as { name: string }).name);
    for (const table of TABLES) expect(tables).toContain(table);
    expect(db.prepare("SELECT type FROM account WHERE id = 'transit'").get()).toEqual({ type: 'transit' });
    expect(db.prepare("SELECT enabled FROM source WHERE id = 'transit'").get()).toEqual({ enabled: 0 });
  });

  it('gives stored futures rows and dividends their place (0109)', () => {
    const db = openDatabase(':memory:');
    const dir = mkdtempSync(join(tmpdir(), 'wv-migrations-'));
    const place = readMigrations().find((item) => item.name === '0109_right_places.sql')!;
    for (const { name, sql } of readMigrations()) if (name < place.name) writeFileSync(join(dir, name), sql);
    runMigrations(db, dir);
    db.exec(`
      INSERT INTO source (id, kind, name, created_at) VALUES ('k', 'kraken', 'K', 'now'), ('r', 'raiffeisen', 'R', 'now');
      INSERT INTO account (id, source_id, external_id, name, type, backfill_complete) VALUES ('01ARZ3NDEKTSV4RRFFQ69G5FAV', 'k', 'spot', 'Kraken', 'exchange', 1), ('b', 'r', 'iban', 'Funds', 'bank', 1);
      INSERT INTO asset (id, symbol, name, kind, decimals) VALUES ('ISIN:CH0012345672', 'Fund', 'Fund', 'fund', 3), ('ISIN:CH0112345678', 'Other', 'Other', 'fund', 3);
      INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount, note, raw_json) VALUES
        ('e1', '01ARZ3NDEKTSV4RRFFQ69G5FAV', 'L1', 't', 'x:R1', 'trade', 'CHF', '-1', NULL, '{"id":"L1","type":"trade"}'),
        ('e2', '01ARZ3NDEKTSV4RRFFQ69G5FAV', 'L2:fee', 't', 'x:Unknown', 'fee', 'USD', '-1', NULL, '{"id":"L2","type":"derivativesfuturestrade"}'),
        ('e3', 'b', 'd', 't', 'b:d', 'income', 'CHF', '5', 'Bardividende 10, Fund Valoren-Nr. 1234567, Referenz-Nr. 9', NULL),
        ('e4', 'b', 'i', 't', 'b:i', 'income', 'CHF', '1', 'Abschlussbetreffnis', NULL);
      INSERT INTO daily_flow (currency, day, account_id, asset_id, entry_id, kind, quantity, value) VALUES ('CHF', 'd', 'b', 'CHF', 'e3', 'income', '5', 5);`);
    writeFileSync(join(dir, place.name), place.sql);
    runMigrations(db, dir);
    expect(db.prepare('SELECT id, account_id AS account, group_id AS "group", of_asset AS "of" FROM entry ORDER BY id').all()).toEqual([
      { id: 'e1', account: '01ARZ3NDEKTSV4RRFFQ69G5FAV', group: 'x:R1', of: null },
      { id: 'e2', account: '01ARZ3NDEKTSV4RRFFQ69G5FUT', group: '01ARZ3NDEKTSV4RRFFQ69G5FUT:L2', of: null },
      { id: 'e3', account: 'b', group: 'b:d', of: 'ISIN:CH0012345672' },
      { id: 'e4', account: 'b', group: 'b:i', of: null },
    ]);
    expect(db.prepare("SELECT external_id AS id, backfill_complete AS complete FROM account WHERE source_id = 'k' ORDER BY id").all()).toEqual([{ id: 'futures', complete: 1 }, { id: 'spot', complete: 1 }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM daily_flow').get()).toEqual({ n: 1 });
  });

  it('takes the commission out of stored fund purchases and gives the fees of savings plans their fund (0111)', () => {
    const db = openDatabase(':memory:');
    const dir = mkdtempSync(join(tmpdir(), 'wv-migrations-'));
    const place = readMigrations().find((item) => item.name === '0111_fund_commission.sql')!;
    for (const { name, sql } of readMigrations()) if (name < place.name) writeFileSync(join(dir, name), sql);
    runMigrations(db, dir);
    db.exec(`
      INSERT INTO source (id, kind, name, created_at) VALUES ('r', 'raiffeisen', 'R', 'now');
      INSERT INTO account (id, source_id, external_id, name, type) VALUES ('b', 'r', 'iban', 'Funds', 'bank');
      INSERT INTO asset (id, symbol, name, kind, decimals) VALUES ('ISIN:CH0012345672', 'Fund', 'Fund', 'fund', 3);
      INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount, note) VALUES
        ('01ARZ3NDEKTSV4RRFFQ69G5FA1', 'b', 'x', 't', 'b:x', 'trade', 'CHF', '-85.5', 'Zeichnung 0.042, Fund Valoren-Nr. 1234567, Referenz-Nr. 9 Kurs CHF 2''010.50'),
        ('e2', 'b', 'x:fund', 't', 'b:x', 'trade', 'ISIN:CH0012345672', '0.042', 'same'),
        ('01ARZ3NDEKTSV4RRFFQ69G5FA3', 'b', 'y', 't', 'b:y', 'trade', 'CHF', '-10', 'Zeichnung 0.1, Fund Kurs CHF 100.00'),
        ('e4', 'b', 'y:fund', 't', 'b:y', 'trade', 'ISIN:CH0012345672', '0.1', 'same'),
        ('e5', 'b', 'z:fee', 't', 'b:z', 'fee', 'CHF', '-2', 'Einzug Sparplan mit ISIN IE00AAAAAAA1 inkl. Gebühr');`);
    writeFileSync(join(dir, place.name), place.sql);
    runMigrations(db, dir);
    expect(db.prepare("SELECT external_id AS id, kind, amount, group_id AS \"group\", of_asset AS \"of\" FROM entry WHERE asset_id = 'CHF' ORDER BY external_id").all()).toEqual([
      { id: 'x', kind: 'trade', amount: '-84.44', group: 'b:x', of: null },
      { id: 'x:fee', kind: 'fee', amount: '-1.06', group: 'b:x', of: null },
      { id: 'y', kind: 'trade', amount: '-10', group: 'b:y', of: null },
      { id: 'z:fee', kind: 'fee', amount: '-2', group: 'b:z', of: 'ISIN:IE00AAAAAAA1' },
    ]);
  });

  it('is idempotent', () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    expect(runMigrations(db)).toEqual([]);
  });

  it('applies later files in numeric order and only once', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-migrations-'));
    writeFileSync(join(dir, '0201_b.sql'), 'CREATE TABLE b (id INTEGER);');
    writeFileSync(join(dir, '0001_a.sql'), 'CREATE TABLE a (id INTEGER);');
    writeFileSync(join(dir, 'notes.txt'), 'ignored');
    expect(readMigrations(dir).map((migration) => migration.name)).toEqual(['0001_a.sql', '0201_b.sql']);
    const db = openDatabase(':memory:');
    expect(runMigrations(db, dir)).toEqual(['0001_a.sql', '0201_b.sql']);
    writeFileSync(join(dir, '0202_c.sql'), 'CREATE TABLE c (id INTEGER);');
    expect(runMigrations(db, dir)).toEqual(['0202_c.sql']);
  });

  it('rolls back a failing migration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'wv-migrations-'));
    writeFileSync(join(dir, '0001_bad.sql'), 'CREATE TABLE ok (id INTEGER); THIS IS NOT SQL;');
    const db = openDatabase(':memory:');
    expect(() => runMigrations(db, dir)).toThrow();
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'ok'").get()).toBeUndefined();
  });

  it('enforces foreign keys with cascade', () => {
    const db = openDatabase(':memory:');
    runMigrations(db);
    db.prepare("INSERT INTO source (id, kind, name, created_at) VALUES ('s1', 'kraken', 'K', 'now')").run();
    db.prepare("INSERT INTO account (id, source_id, external_id, name, type) VALUES ('a1', 's1', 'x', 'A', 'exchange')").run();
    db.prepare(
      "INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount) VALUES ('e1', 'a1', 'x1', 't', 'g', 'deposit', 'CHF', '1')",
    ).run();
    db.prepare("DELETE FROM source WHERE id = 's1'").run();
    expect(db.prepare('SELECT COUNT(*) AS n FROM entry').get()).toEqual({ n: 0 });
  });
});

describe('demo database guard', () => {
  it('refuses the real database in demo mode and the demo database outside it', () => {
    expect(() => assertDatabaseAllowed('/data/wealthview.db', true)).toThrow(/Demo mode refuses/);
    expect(() => assertDatabaseAllowed('/data/demo.db', false)).toThrow(/demo database/);
    expect(() => assertDatabaseAllowed(databasePath('/data', true), true)).not.toThrow();
    expect(() => assertDatabaseAllowed(databasePath('/data', false), false)).not.toThrow();
  });
});

// Tests of the repos: accounts, assets, entries (overrides, transfer links), snapshots, sources, derived tables.
import { describe, expect, it } from 'vitest';
import type { EngineResult } from '../../engine/index';
import { rawEntry } from '../../sync/testing';
import { memoryDb, readPositions } from '../testing';
import { deleteAccountsNotIn, listAccounts, setBackfillComplete, upsertAccount } from './accounts';
import { getAsset, insertMissingAssets, listAssets, setAssetSettings } from './assets';
import { EMPTY_META, readEngineMeta, readFlows, readRealized, writeEngineResults } from './derived';
import {
  countEntriesBySource,
  deleteOverride,
  deleteTransferLink,
  getEntry,
  isKnownEntry,
  listEntries,
  listOverrides,
  listTransferLinks,
  setOverride,
  setTransferLink,
  upsertEntries,
} from './entries';
import { sourceKindsByAsset, upsertDailyPrices } from './prices';
import { insertSnapshots, latestSnapshots } from './snapshots';
import { deleteSource, getSource, getSyncState, insertSource, listSources, resetSyncState, saveSyncState, updateSource } from './sources';

function withAccount() {
  const database = memoryDb();
  insertSource(database, { id: 's1', kind: 'kraken', name: 'Kraken', config: { a: 1 }, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
  insertMissingAssets(database, [{ id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 }]);
  const account = upsertAccount(database, 's1', { externalId: 'spot', name: 'Spot', type: 'exchange', chain: null, historyComplete: true });
  return { database, account };
}

describe('sources repo', () => {
  it('stores, lists without transit, updates and deletes sources', () => {
    const database = memoryDb();
    insertSource(database, { id: 's1', kind: 'kraken', name: 'Kraken', config: { x: 1 }, secretEnc: Buffer.from('sealed'), enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
    expect(listSources(database).map((source) => source.id)).toEqual(['s1']);
    expect(getSource(database, 'transit')).toBeNull();
    updateSource(database, 's1', { name: 'K', config: { x: 2 }, enabled: false, syncIntervalMin: 5, secretEnc: null });
    expect(getSource(database, 's1')).toMatchObject({ name: 'K', config: { x: 2 }, enabled: false, syncIntervalMin: 5, hasSecret: false, secretEnc: null });
    deleteSource(database, 's1');
    expect(getSource(database, 's1')).toBeNull();
    deleteSource(database, 'transit');
    expect(database.prepare("SELECT COUNT(*) AS n FROM source WHERE id = 'transit'").get()).toEqual({ n: 1 });
  });

  it('patches the sync state and resets only checkpoint, window and cursor', () => {
    const { database } = withAccount();
    expect(getSyncState(database, 's1')).toBeNull();
    saveSyncState(database, 's1', { checkpoint: { t: 1 }, window: { from: 'a', to: 'b' }, cursor: 3, lastRunAt: 'r' });
    saveSyncState(database, 's1', { lastError: 'boom' });
    expect(getSyncState(database, 's1')).toEqual({ sourceId: 's1', checkpoint: { t: 1 }, window: { from: 'a', to: 'b' }, cursor: 3, lastRunAt: 'r', lastOkAt: null, lastError: 'boom', retryAt: null });
    resetSyncState(database, 's1');
    expect(getSyncState(database, 's1')).toMatchObject({ checkpoint: null, window: null, cursor: null, lastRunAt: 'r', lastError: 'boom' });
  });
});

describe('accounts repo', () => {
  it('keeps id and backfill flag on upsert, lists transit only without a source filter', () => {
    const { database, account } = withAccount();
    setBackfillComplete(database, account.id, true);
    const again = upsertAccount(database, 's1', { externalId: 'spot', name: 'Renamed', type: 'exchange', chain: null, historyComplete: false });
    expect(again).toMatchObject({ id: account.id, name: 'Renamed', backfillComplete: true });
    expect(listAccounts(database, 's1')).toHaveLength(1);
    expect(listAccounts(database).map((item) => item.id)).toContain('transit');
  });

  it('deletes accounts the source no longer lists, with their entries', () => {
    const { database, account } = withAccount();
    const other = upsertAccount(database, 's1', { externalId: 'earn', name: 'Earn', type: 'exchange', chain: null, historyComplete: true });
    upsertEntries(database, other.id, [rawEntry('earn', 'e1', '2026-01-02T00:00:00.000Z', 'deposit', 'BTC', '1')]);
    expect(deleteAccountsNotIn(database, 's1', ['spot'])).toBe(1);
    expect(listAccounts(database, 's1').map((item) => item.id)).toEqual([account.id]);
    expect(listEntries(database).total).toBe(0);
  });
});

describe('storing what is there already', () => {
  it('writes nothing for an account, an entry or a price that did not change, and every changed field', () => {
    const { database, account } = withAccount();
    const changes = () => database.prepare('SELECT total_changes()').pluck().get() as number;
    const written = (work: () => unknown) => {
      const before = changes();
      work();
      return changes() - before;
    };
    const raw = { externalId: 'spot', name: 'Spot', type: 'exchange' as const, chain: null, historyComplete: true };
    expect(written(() => expect(upsertAccount(database, 's1', raw)).toEqual(account))).toBe(0);
    expect(written(() => upsertAccount(database, 's1', { ...raw, name: 'New name' }))).toBe(1);
    expect(written(() => expect(upsertAccount(database, 's1', { ...raw, name: 'New name', chain: 'btc' })).toMatchObject({ id: account.id, chain: 'btc' }))).toBe(1);
    expect(written(() => setBackfillComplete(database, account.id, true))).toBe(1);
    expect(written(() => setBackfillComplete(database, account.id, true))).toBe(0);

    const entry = { ...rawEntry('spot', 'a', '2026-01-02T10:00:00.000Z', 'deposit', 'BTC', '1'), txHash: undefined as string | undefined, quoteChf: undefined as number | undefined };
    const store = (change: Partial<typeof entry>) => written(() => upsertEntries(database, account.id, [{ ...entry, ...change }]));
    expect(store({})).toBe(1);
    expect(store({})).toBe(0);
    const fields: Partial<typeof entry>[] = [{ time: '2026-01-03T10:00:00.000Z' }, { groupId: 'other' }, { kind: 'income' }, { asset: 'CHF' }, { amount: '2' }, { txHash: 'x' }, { quoteChf: 5 }, { raw: { other: 1 } }];
    for (const change of fields) {
      expect(store(change), JSON.stringify(change)).toBe(1);
      expect(store(change), JSON.stringify(change)).toBe(0);
      expect(store({}), JSON.stringify(change)).toBe(1);
    }

    const price = { assetId: 'BTC', day: '2026-01-02', chf: 5, provider: 'a' };
    expect([price, price, { ...price, chf: 6 }, { ...price, chf: 6, provider: 'b' }].map((row) => written(() => expect(upsertDailyPrices(database, [row])).toBe(1)))).toEqual([1, 0, 1, 1]);
  });
});

describe('removing a source', () => {
  it('takes its accounts, entries and their engine rows along and leaves the schema as it was', () => {
    const database = memoryDb();
    for (const id of ['s1', 's2']) insertSource(database, { id, kind: 'kraken', name: id, config: {}, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
    const [first, second] = ['s1', 's2'].map((id) => upsertAccount(database, id, { externalId: 'spot', name: id, type: 'exchange', chain: null, historyComplete: true }).id) as [string, string];
    const entry = (externalId: string) => rawEntry('spot', externalId, '2026-01-02T10:00:00.000Z', 'deposit', 'CHF', '1');
    upsertEntries(database, first, ['a', 'b', 'c'].map(entry));
    upsertEntries(database, second, ['d'].map(entry));
    const flow = database.prepare("INSERT INTO daily_flow (currency, day, account_id, asset_id, entry_id, kind, quantity, value) VALUES ('CHF', '2026-01-02', ?, 'CHF', ?, 'deposit', '1', 1)");
    for (const row of listEntries(database).rows) flow.run(row.accountId, row.id);
    const schema = () => database.prepare('SELECT type, name, sql FROM sqlite_master ORDER BY name').all();
    const before = schema();

    deleteSource(database, 's1');
    expect(listEntries(database).rows.map((row) => row.externalId)).toEqual(['d']);
    expect(database.prepare('SELECT account_id FROM daily_flow').pluck().all()).toEqual([second]);
    expect(schema()).toEqual(before);
    // Also inside a transaction of the caller, as a config change does it.
    database.transaction(() => expect(deleteAccountsNotIn(database, 's2', [])).toBe(1))();
    expect(listEntries(database).total).toBe(0);
    expect(database.prepare('SELECT COUNT(*) FROM daily_flow').pluck().get()).toBe(0);
    expect(schema()).toEqual(before);
  });
});

describe('assets repo', () => {
  it('never overwrites existing assets and stores user settings', () => {
    const database = memoryDb();
    expect(insertMissingAssets(database, [{ id: 'CHF', symbol: 'X', name: 'X', kind: 'crypto', decimals: 0 }, { id: 'SPAM', symbol: 'SP', name: 'Spam', kind: 'crypto', decimals: 18, hidden: true }])).toBe(1);
    expect(getAsset(database, 'CHF')).toMatchObject({ symbol: 'CHF', kind: 'fiat' });
    expect(getAsset(database, 'SPAM')).toMatchObject({ hidden: true, priceRef: null });
    setAssetSettings(database, 'SPAM', { priceRef: { coingeckoId: 'spam' }, hidden: false });
    expect(getAsset(database, 'SPAM')).toMatchObject({ hidden: false, priceRef: { coingeckoId: 'spam' } });
    insertMissingAssets(database, [{ id: 'SPAM', symbol: 'SP', name: 'Spam', kind: 'crypto', decimals: 18, hidden: true }]);
    expect(getAsset(database, 'SPAM')!.hidden).toBe(false);
    expect(listAssets(database).map((asset) => asset.id)).toEqual(['CHF', 'SPAM', 'USD']);
  });
});

describe('entries repo', () => {
  it('upserts idempotently, keeps ids, overrides and links, and prefixes group ids', () => {
    const { database, account } = withAccount();
    const raws = [rawEntry('spot', 'a', '2026-01-02T00:00:00.000Z', 'deposit', 'BTC', '1'), rawEntry('spot', 'b', '2026-01-03T00:00:00.000Z', 'withdrawal', 'BTC', '-1')];
    expect(upsertEntries(database, account.id, raws)).toBe(2);
    const first = listEntries(database).rows;
    setOverride(database, { entryId: first[0]!.id, kindOverride: 'adjustment', chfValueOverride: 5, ignored: true });
    setTransferLink(database, { outEntryId: first[0]!.id, inEntryId: first[1]!.id, state: 'rejected' });
    expect(upsertEntries(database, account.id, [{ ...raws[0]!, amount: '2' }, raws[1]!])).toBe(0);
    const second = listEntries(database).rows;
    expect(second.map((entry) => entry.id)).toEqual(first.map((entry) => entry.id));
    expect(second.find((entry) => entry.externalId === 'a')).toMatchObject({ amount: '2', groupId: `${account.id}:a` });
    expect(listOverrides(database)).toEqual([{ entryId: first[0]!.id, kindOverride: 'adjustment', chfValueOverride: 5, ignored: true }]);
    expect(listTransferLinks(database)).toHaveLength(1);
    expect(isKnownEntry(database, account.id, 'a')).toBe(true);
    expect(isKnownEntry(database, account.id, 'zzz')).toBe(false);
    expect(countEntriesBySource(database)).toEqual(new Map([['s1', 2]]));
    deleteOverride(database, first[0]!.id);
    deleteTransferLink(database, first[0]!.id, first[1]!.id);
    expect(listOverrides(database)).toEqual([]);
    expect(listTransferLinks(database)).toEqual([]);
    expect(getEntry(database, first[0]!.id)?.externalId).toBe('b');
  });

  it('filters by source, account, asset, kind, days and escaped text, and pages newest first', () => {
    const { database, account } = withAccount();
    upsertEntries(database, account.id, [
      rawEntry('spot', 'x_1', '2026-01-02T10:00:00.000Z', 'deposit', 'BTC', '1'),
      rawEntry('spot', 'x%2', '2026-01-03T10:00:00.000Z', 'withdrawal', 'BTC', '-1'),
      rawEntry('spot', 'y3', '2026-01-04T10:00:00.000Z', 'deposit', 'CHF', '5'),
    ]);
    const ids = (filter: Parameters<typeof listEntries>[1]) => listEntries(database, filter).rows.map((entry) => entry.externalId);
    expect(ids({})).toEqual(['y3', 'x%2', 'x_1']);
    expect(ids({ assetId: 'BTC', kind: 'deposit' })).toEqual(['x_1']);
    expect(ids({ from: '2026-01-03', to: '2026-01-03' })).toEqual(['x%2']);
    expect(ids({ text: '%' })).toEqual(['x%2']);
    expect(ids({ text: '_' })).toEqual(['x_1']);
    expect(ids({ sourceId: 'nope' })).toEqual([]);
    expect(listEntries(database, { limit: 1, offset: 1 })).toMatchObject({ total: 3, rows: [{ externalId: 'x%2' }] });
  });
});

describe('snapshots repo', () => {
  it('returns the newest snapshot per account and asset', () => {
    const { database, account } = withAccount();
    insertSnapshots(database, [
      { accountId: account.id, assetId: 'BTC', time: '2026-01-01T00:00:00.000Z', amount: '1', aligned: true },
      { accountId: account.id, assetId: 'BTC', time: '2026-01-02T00:00:00.000Z', amount: '2', aligned: false },
      { accountId: account.id, assetId: 'CHF', time: '2026-01-01T00:00:00.000Z', amount: '3', aligned: true },
    ]);
    expect(latestSnapshots(database)).toEqual([
      { accountId: account.id, assetId: 'BTC', time: '2026-01-02T00:00:00.000Z', amount: '2', aligned: false },
      { accountId: account.id, assetId: 'CHF', time: '2026-01-01T00:00:00.000Z', amount: '3', aligned: true },
    ]);
  });
});

describe('storing the same balance again', () => {
  const at = (hour: number) => new Date(Date.UTC(2026, 0, 1, hour)).toISOString();

  function store() {
    const { database, account } = withAccount();
    const rows = () =>
      (database.prepare('SELECT time, amount, aligned FROM balance_snapshot ORDER BY asset_id, time').raw().all() as [string, string, number][])
        .map(([time, amount, aligned]) => [(Date.parse(time) - Date.UTC(2026, 0, 1)) / 3_600_000, amount, aligned]);
    const report = (hour: number, amount: string, aligned = true) => insertSnapshots(database, [{ accountId: account.id, assetId: 'BTC', time: at(hour), amount, aligned }]);
    return { database, account, rows, report };
  }

  it('keeps its first and its last sighting', () => {
    const { rows, report } = store();
    for (let hour = 0; hour < 50; hour++) report(hour, '1');
    expect(rows()).toEqual([[0, '1', 1], [49, '1', 1]]);
    for (let hour = 50; hour < 60; hour++) report(hour, '0');
    for (let hour = 60; hour < 70; hour++) report(hour, '0', false);
    // Back to an earlier amount: a sighting of its own.
    for (let hour = 70; hour < 80; hour++) report(hour, '1');
    expect(rows()).toEqual([[0, '1', 1], [49, '1', 1], [50, '0', 1], [59, '0', 1], [60, '0', 0], [69, '0', 0], [70, '1', 1], [79, '1', 1]]);
  });

  it('stores the same number written differently, an older time and an equal time as before', () => {
    const { rows, report } = store();
    for (const hour of [1, 5]) report(hour, '1');
    report(3, '1');
    expect(rows()).toEqual([[1, '1', 1], [3, '1', 1], [5, '1', 1]]);
    report(5, '1');
    expect(rows()).toHaveLength(3);
    report(5, '2', false);
    expect(rows()).toEqual([[1, '1', 1], [3, '1', 1], [5, '2', 0]]);
    report(6, '2.0', false);
    report(7, '2', false);
    expect(rows().slice(2)).toEqual([[5, '2', 0], [6, '2.0', 0], [7, '2', 0]]);
  });

  it('leaves other accounts and assets alone, and rows of an older version as they are', () => {
    const { database, account, rows, report } = store();
    const old = database.prepare('INSERT INTO balance_snapshot (account_id, asset_id, time, amount) VALUES (?, ?, ?, ?)');
    for (let hour = 0; hour < 5; hour++) for (const [accountId, assetId] of [[account.id, 'BTC'], [account.id, 'CHF'], ['transit', 'BTC']]) old.run(accountId, assetId, at(hour), '1');
    report(9, '1');
    expect(database.prepare('SELECT account_id = ? AS own, asset_id AS asset, COUNT(*) AS count, MAX(time) AS last FROM balance_snapshot GROUP BY account_id, asset_id ORDER BY own DESC, asset').all(account.id)).toEqual([
      { own: 1, asset: 'BTC', count: 5, last: at(9) },
      { own: 1, asset: 'CHF', count: 5, last: at(4) },
      { own: 0, asset: 'BTC', count: 5, last: at(4) },
    ]);
    expect(rows().slice(0, 1)).toEqual([[0, '1', 1]]);
  });

  it('is taken back with the transaction around it, and a report that fails halfway leaves whole rows', () => {
    const { database, account, rows, report } = store();
    for (const hour of [1, 2]) report(hour, '1');
    const failing = () => insertSnapshots(database, [
      { accountId: account.id, assetId: 'BTC', time: at(3), amount: '1', aligned: true },
      { accountId: account.id, assetId: 'unknown', time: at(3), amount: '1', aligned: true },
    ]);
    expect(() => database.transaction(failing)()).toThrow('FOREIGN KEY');
    expect(rows()).toEqual([[1, '1', 1], [2, '1', 1]]);
    expect(failing).toThrow('FOREIGN KEY');
    expect(rows()).toEqual([[1, '1', 1], [3, '1', 1]]);
  });

  it('gives the same newest balances as a row for every report, whatever comes in', () => {
    const { database, account } = withAccount();
    const everyRow = withAccount();
    let state = 11;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const insert = everyRow.database.prepare('INSERT OR REPLACE INTO balance_snapshot (account_id, asset_id, time, amount, aligned) VALUES (?, ?, ?, ?, ?)');
    for (let step = 0; step < 1000; step++) {
      const item = { assetId: random() < 0.5 ? 'BTC' : 'CHF', time: at(step + Math.floor(random() * 4) - 2), amount: random() < 0.85 ? '0' : '1', aligned: random() < 0.9 };
      insertSnapshots(database, [{ accountId: account.id, ...item }]);
      insert.run(everyRow.account.id, item.assetId, item.time, item.amount, item.aligned ? 1 : 0);
      expect(latestSnapshots(database).map((row) => ({ ...row, accountId: '' }))).toEqual(latestSnapshots(everyRow.database).map((row) => ({ ...row, accountId: '' })));
    }
    const count = (db: typeof database) => db.prepare('SELECT COUNT(*) FROM balance_snapshot').pluck().get() as number;
    expect(count(database)).toBeLessThan(count(everyRow.database));
  });
});

describe('newest snapshots among many', () => {
  it('are the ones a search through every row finds', () => {
    const { database } = withAccount();
    let state = 5;
    const random = () => (state = (state * 48271) % 2147483647) / 2147483647;
    const assets = ['BTC', 'CHF', 'USD', 'EVM:1:0xaa', 'EVM:1:0xab', 'btc', 'Ω', '币安人生'];
    insertMissingAssets(database, assets.map((id) => ({ id, symbol: id, name: id, kind: 'crypto', decimals: 8 })));
    const accounts = ['a', 'b', 'c', 'without'].map((externalId) => upsertAccount(database, 's1', { externalId, name: externalId, type: 'wallet', chain: null, historyComplete: true }).id);
    for (let index = 0; index < 400; index++) {
      const time = new Date(Date.UTC(2026, 0, 1) + Math.floor(random() * 1e10)).toISOString();
      insertSnapshots(database, [{ accountId: accounts[Math.floor(random() * 3)]!, assetId: assets[Math.floor(random() * assets.length)]!, time, amount: String(index), aligned: random() < 0.5 }]);
    }
    const all = database
      .prepare(`SELECT account_id AS accountId, asset_id AS assetId, time, amount, aligned FROM balance_snapshot AS outer_row
        WHERE time = (SELECT MAX(time) FROM balance_snapshot WHERE account_id = outer_row.account_id AND asset_id = outer_row.asset_id) ORDER BY account_id, asset_id`)
      .all() as { aligned: number }[];
    expect(all).toHaveLength(3 * assets.length);
    expect(latestSnapshots(database)).toEqual(all.map((row) => ({ ...row, aligned: row.aligned === 1 })));
  });

  it('and the entries tell where an asset is held', () => {
    const { database, account } = withAccount();
    insertSource(database, { id: 's2', kind: 'onekey', name: 'O', config: {}, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
    const wallet = upsertAccount(database, 's2', { externalId: 'w', name: 'w', type: 'wallet', chain: 'btc', historyComplete: true });
    upsertEntries(database, account.id, [rawEntry('spot', 'a', '2026-01-02T10:00:00.000Z', 'deposit', 'BTC', '1'), rawEntry('spot', 'b', '2026-01-02T10:00:00.000Z', 'deposit', 'CHF', '1')]);
    insertSnapshots(database, [{ accountId: wallet.id, assetId: 'BTC', time: '2026-01-01T00:00:00.000Z', amount: '0', aligned: true }, { accountId: wallet.id, assetId: 'USD', time: '2026-01-01T00:00:00.000Z', amount: '0', aligned: true }]);
    expect(sourceKindsByAsset(database)).toEqual(new Map([['BTC', ['kraken', 'onekey']], ['CHF', ['kraken']], ['USD', ['onekey']]]));
  });
});

describe('derived repo', () => {
  function result(currency: 'CHF' | 'USD', accountId: string, entryId: string, value: number): EngineResult {
    return {
      currency,
      positions: [{ currency, day: '2026-01-02', accountId, assetId: 'BTC', quantity: '1', value, cost: 1 }],
      realized: [{ currency, entryGroup: 'g', time: '2026-01-02T10:00:00.000Z', accountId, assetId: 'BTC', quantity: '1', proceeds: 2, cost: 1, pnl: 1, fee: false }],
      flows: [{ currency, day: '2026-01-02', accountId, assetId: 'BTC', entryId, kind: 'deposit', quantity: '1', value }],
      meta: { ...EMPTY_META, incompleteAssets: ['BTC'] },
    };
  }

  it('writes only what changed and ends with the same rows as a full rewrite', () => {
    const { database, account } = withAccount();
    upsertEntries(database, account.id, [
      rawEntry('spot', 'a', '2026-01-02T10:00:00.000Z', 'deposit', 'BTC', '1'),
      rawEntry('spot', 'b', '2026-01-03T10:00:00.000Z', 'deposit', 'BTC', '1'),
    ]);
    const [first, second] = listEntries(database).rows.map((row) => row.id);
    const position = (day: string, value: number | null) => ({ currency: 'CHF' as const, day, accountId: account.id, assetId: 'BTC', quantity: '1', value, cost: 1 });
    const flow = (entryId: string, day: string, value: number | null) => ({ currency: 'CHF' as const, day, accountId: account.id, assetId: 'BTC', entryId, kind: 'deposit' as const, quantity: '1', value });
    const write = (positions: ReturnType<typeof position>[], flows: ReturnType<typeof flow>[]) =>
      writeEngineResults(database, [{ currency: 'CHF', positions, realized: [], flows, meta: EMPTY_META }]);
    const rows = () => [database.prepare('SELECT * FROM daily_position ORDER BY day').all(), database.prepare('SELECT * FROM daily_flow ORDER BY entry_id').all()];

    write([position('2026-01-02', 10), position('2026-01-03', 11), position('2026-01-04', 12)], [flow(first!, '2026-01-02', 10), flow(second!, '2026-01-03', 11)]);
    // One value changes (also to and from null), one day goes, one comes; one flow goes.
    const next = { positions: [position('2026-01-02', null), position('2026-01-03', 11), position('2026-01-05', 13)], flows: [flow(first!, '2026-01-02', 9)] };
    write(next.positions, next.flows);
    const written = rows();
    database.prepare('DELETE FROM daily_position').run();
    database.prepare('DELETE FROM daily_flow').run();
    write(next.positions, next.flows);
    expect(written).toEqual(rows());
    expect(readPositions(database, 'CHF').map((row) => [row.day, row.value])).toEqual([['2026-01-02', null], ['2026-01-03', 11], ['2026-01-05', 13]]);
    // Few changes among many rows: written row by row, same end result.
    const days = Array.from({ length: 10 }, (_, index) => `2026-02-${String(index + 10)}`);
    write(days.map((day, index) => position(day, index)), next.flows);
    const few = [...days.slice(1).map((day, index) => position(day, index === 0 ? 99 : index + 1)), position('2026-03-01', 5)];
    write(few, next.flows);
    const fewWritten = rows();
    database.prepare('DELETE FROM daily_position').run();
    write(few, next.flows);
    expect(fewWritten).toEqual(rows());
    // Two rows with one key fail like the plain insert did, and leave the published rows as they were.
    expect(() => write([position('2026-01-02', 1), position('2026-01-02', 2)], [])).toThrow();
    expect(rows()).toEqual(fewWritten);
  });

  it('replaces both currencies in one transaction and reads them back', () => {
    const { database, account } = withAccount();
    upsertEntries(database, account.id, [rawEntry('spot', 'a', '2026-01-02T10:00:00.000Z', 'deposit', 'BTC', '1')]);
    const entryId = listEntries(database).rows[0]!.id;
    expect(readEngineMeta(database, 'CHF')).toBeNull();
    writeEngineResults(database, [result('CHF', account.id, entryId, 10), result('USD', account.id, entryId, 12)]);
    expect(readPositions(database, 'USD')[0]!.value).toBe(12);
    expect(readPositions(database, 'CHF')).toHaveLength(1);
    expect(readRealized(database, 'CHF')).toHaveLength(1);
    expect(readFlows(database, 'CHF')).toHaveLength(1);
    expect(readEngineMeta(database, 'CHF')!.incompleteAssets).toEqual(['BTC']);

    // A failing write (unknown account) keeps the published results of both currencies.
    expect(() => writeEngineResults(database, [result('CHF', account.id, entryId, 99), result('USD', 'missing', entryId, 99)])).toThrow();
    expect(readPositions(database, 'CHF')[0]!.value).toBe(10);
    expect(readPositions(database, 'USD')[0]!.value).toBe(12);
  });
});

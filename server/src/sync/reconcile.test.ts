// Reconciliation: seeded drift flagged, ok rows, "not available" cases, assets missing from the newest report.
import { describe, expect, it } from 'vitest';
import { setBackfillComplete, upsertAccount } from '../db/repo/accounts';
import { insertMissingAssets } from '../db/repo/assets';
import { listEntries, setOverride, upsertEntries } from '../db/repo/entries';
import { insertSnapshots } from '../db/repo/snapshots';
import { seedDemo } from '../demo/seed';
import { demoSources } from '../demo/story';
import { reconcile } from './reconcile';
import { getSource } from '../db/repo/sources';
import { runSourceSync } from './runner';
import { addSource, fakeConnector, rawEntry, setup } from './testing';

describe('reconciliation', () => {
  it('flags the seeded Kraken DOT drift and nothing else in the demo', async () => {
    const { db } = setup();
    await seedDemo(db);
    const rows = reconcile(db);
    const drift = rows.filter((row) => row.status === 'drift');
    expect(drift.map((row) => [row.sourceName, row.symbol])).toEqual([[demoSources.kraken.name, 'DOT']]);
    expect(Number(drift[0]!.difference) / Number(drift[0]!.computed)).toBeCloseTo(0.012, 4);
    expect(rows.filter((row) => row.status === 'ok').length).toBeGreaterThan(5);
    expect(rows.every((row) => row.accountId !== 'transit')).toBe(true);
  });

  it('notices that the same balance was reported again later', () => {
    const context = setup();
    const { db } = context;
    addSource(context, 'kraken');
    const account = upsertAccount(db, 'src-kraken', { externalId: 'spot', name: 'Spot', type: 'exchange', chain: null, historyComplete: true });
    setBackfillComplete(db, account.id, true);
    upsertEntries(db, account.id, [rawEntry('spot', 'a', '2026-03-01T00:00:00.000Z', 'deposit', 'CHF', '10'), rawEntry('spot', 'b', '2026-03-04T00:00:00.000Z', 'deposit', 'CHF', '5')]);
    const report = (day: string) => insertSnapshots(db, [{ accountId: account.id, assetId: 'CHF', time: `${day}T00:00:00.000Z`, amount: '10', aligned: true }]);
    report('2026-03-01');
    report('2026-03-03');
    expect(reconcile(db)).toMatchObject([{ status: 'ok', snapshotTime: '2026-03-03T00:00:00.000Z' }]);
    report('2026-03-05');
    expect(db.prepare('SELECT COUNT(*) FROM balance_snapshot').pluck().get()).toBe(2);
    expect(reconcile(db)).toMatchObject([{ computed: '15', reported: '10', status: 'drift', snapshotTime: '2026-03-05T00:00:00.000Z' }]);
  });

  it('compares each asset at its snapshot time and marks unaligned or incomplete accounts', () => {
    const context = setup();
    const { db } = context;
    addSource(context, 'kraken');
    insertMissingAssets(db, [{ id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 }]);
    const account = upsertAccount(db, 'src-kraken', { externalId: 'spot', name: 'Spot', type: 'exchange', chain: null, historyComplete: true });
    const wallet = upsertAccount(db, 'src-kraken', { externalId: 'w', name: 'Wallet', type: 'wallet', chain: 'btc', historyComplete: true });
    setBackfillComplete(db, account.id, true);
    upsertEntries(db, account.id, [
      rawEntry('spot', 'a', '2026-03-01T00:00:00.000Z', 'deposit', 'BTC', '1'),
      rawEntry('spot', 'b', '2026-03-01T00:00:00.000Z', 'deposit', 'CHF', '10'),
      // After the snapshot: not part of the comparison.
      rawEntry('spot', 'c', '2026-03-05T00:00:00.000Z', 'deposit', 'BTC', '5'),
      rawEntry('spot', 'dup', '2026-03-01T00:00:00.000Z', 'deposit', 'BTC', '7'),
    ]);
    upsertEntries(db, wallet.id, [rawEntry('w', 'x', '2026-03-01T00:00:00.000Z', 'deposit', 'BTC', '2')]);
    // An ignored entry (e.g. a duplicate) does not count.
    setOverride(db, { entryId: listEntries(db, { text: 'dup' }).rows[0]!.id, kindOverride: null, chfValueOverride: null, ignored: true });
    insertSnapshots(db, [
      { accountId: account.id, assetId: 'CHF', time: '2026-03-01T12:00:00.000Z', amount: '10', aligned: true },
      { accountId: account.id, assetId: 'BTC', time: '2026-03-02T00:00:00.000Z', amount: '1.0005', aligned: true },
      { accountId: wallet.id, assetId: 'BTC', time: '2026-03-02T00:00:00.000Z', amount: '2', aligned: true },
    ]);
    const byKey = () => new Map(reconcile(db).map((row) => [`${row.accountName}|${row.symbol}`, row]));

    // BTC within 0.1 %; each asset is compared at its own snapshot time.
    expect(byKey().get('Spot|BTC')).toMatchObject({ computed: '1', reported: '1.0005', difference: '0.0005', status: 'ok', snapshotTime: '2026-03-02T00:00:00.000Z' });
    expect(byKey().get('Spot|CHF')).toMatchObject({ computed: '10', reported: '10', difference: '0', status: 'ok', snapshotTime: '2026-03-01T12:00:00.000Z' });
    // The wallet's backfill is not complete: not available.
    expect(byKey().get('Wallet|BTC')).toMatchObject({ reported: '2', difference: null, status: 'unavailable' });

    insertSnapshots(db, [{ accountId: account.id, assetId: 'BTC', time: '2026-03-06T00:00:00.000Z', amount: '6.1', aligned: false }]);
    expect(byKey().get('Spot|BTC')).toMatchObject({ computed: '6', status: 'unavailable', difference: null });
    expect(byKey().get('Spot|CHF')).toMatchObject({ status: 'ok', snapshotTime: '2026-03-01T12:00:00.000Z' });
  });

  it('compares a first empty report with the ledger (drift when the ledger holds something)', async () => {
    const data = { accounts: [{ externalId: 'spot', name: 'Spot', type: 'exchange' as const, chain: null, historyComplete: true }], balances: [], entries: [rawEntry('spot', 'a', '2026-03-01T00:00:00.000Z', 'deposit', 'CHF', '100')] };
    const context = setup({ connectors: { kraken: fakeConnector('kraken', data) } });
    const id = addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, id)!, new AbortController().signal);
    expect(reconcile(context.db)).toMatchObject([{ symbol: 'CHF', computed: '100', reported: '0', status: 'drift', snapshotTime: '2026-03-10T12:00:00.000Z' }]);
  });

  it('leaves out hidden assets (a scam token whose Transfer events are fake)', () => {
    const context = setup();
    addSource(context, 'kraken');
    insertMissingAssets(context.db, [{ id: 'EVM:43114:0xfake', symbol: 'АVAX', name: 'АVAX', kind: 'crypto', decimals: 18, hidden: true }]);
    const account = upsertAccount(context.db, 'src-kraken', { externalId: 'w', name: 'Wallet', type: 'wallet', chain: 'evm:43114', historyComplete: true });
    setBackfillComplete(context.db, account.id, true);
    upsertEntries(context.db, account.id, [rawEntry('w', 'a', '2026-03-01T00:00:00.000Z', 'deposit', 'EVM:43114:0xfake', '370.7')]);
    insertSnapshots(context.db, [{ accountId: account.id, assetId: 'EVM:43114:0xfake', time: '2026-03-02T00:00:00.000Z', amount: '0', aligned: true }]);
    expect(reconcile(context.db)).toEqual([]);
  });

  it('shows accounts without any report as not available', () => {
    const context = setup();
    addSource(context, 'kraken');
    const account = upsertAccount(context.db, 'src-kraken', { externalId: 'spot', name: 'Spot', type: 'exchange', chain: null, historyComplete: true });
    upsertEntries(context.db, account.id, [rawEntry('spot', 'a', '2026-03-01T00:00:00.000Z', 'deposit', 'CHF', '3')]);
    expect(reconcile(context.db)).toMatchObject([{ computed: '3', reported: null, difference: null, status: 'unavailable', snapshotTime: null }]);
  });
});

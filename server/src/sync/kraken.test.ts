// A Kraken account through the real sync and the real engine: stopped in the middle, twice at once, removed and added
// again. Invented ledger.
import { describe, expect, it } from 'vitest';
import type { LedgerRow } from '../connectors/kraken/ledger';
import { createKrakenConnector } from '../connectors/kraken/index';
import { fakeKraken, TEST_SECRETS } from '../connectors/kraken/testing';
import { listEntries } from '../db/repo/entries';
import { getSyncState } from '../db/repo/sources';
import { reconcile } from './reconcile';
import { addSource, setup, silentLog } from './testing';
import { createSyncService } from './index';

const KEY = { error: [], result: { permissions: ['query-funds', 'query-ledger', 'query-closed-trades'], ip_allowlist: ['203.0.113.10'], valid_until: '0', query_from: '0', query_to: '0' } };
/** 300 deposits of 1 CHF, half of them spent on a coin that is gone, a fee, a reward and a drop of an unknown coin. */
function ledger(): Record<string, LedgerRow> {
  const rows: Record<string, LedgerRow> = {};
  const add = (row: Partial<LedgerRow> & Pick<LedgerRow, 'refid' | 'type' | 'asset' | 'amount'>) => {
    const index = Object.keys(rows).length;
    rows[`L${String(index).padStart(5, '0')}`] = { time: 1_700_000_000 + index, fee: '0', ...row };
  };
  for (let index = 0; index < 300; index++) add({ refid: `D${index}`, type: 'deposit', asset: 'ZCHF', amount: '1' });
  for (let index = 0; index < 100; index++) {
    add({ refid: `T${index}`, type: 'spend', asset: 'ZCHF', amount: '-1.5', fee: '0.01' });
    add({ refid: `T${index}`, type: 'receive', asset: 'XICN', amount: '2' });
  }
  add({ refid: 'S', type: 'staking', asset: 'DOT28.S', amount: '0.5' });
  add({ refid: 'A', type: 'transfer', subtype: 'airdrop', asset: 'NEWCOIN', amount: '7' });
  return rows;
}
const TOTALS = { CHF: '149', ICN: '200', DOT: '0.5', NEWCOIN: '7' };

function account(rows = ledger(), empty = false) {
  const balances = empty ? {} : { ZCHF: { balance: '149' }, XICN: { balance: '200' }, 'DOT28.S': { balance: '0.5' }, NEWCOIN: { balance: '7' } };
  // The answers take a moment, so a test can come in between.
  const kraken = fakeKraken({ latencyMs: () => 5, ledger: rows, methods: { GetApiKeyInfo: KEY, BalanceEx: { error: [], result: balances } } });
  const context = setup({ now: '2026-11-21T06:00:00.000Z', connectors: { kraken: createKrakenConnector(kraken.clientOptions) } });
  const service = () => createSyncService({ ...context, http: kraken.http, log: silentLog });
  return { ...context, kraken, service, add: () => addSource(context, 'kraken', 'src-kraken', TEST_SECRETS) };
}
type Account = ReturnType<typeof account>;
const totals = ({ db }: Account) =>
  Object.fromEntries((db.prepare('SELECT asset_id AS asset, SUM(CAST(amount AS REAL)) AS sum FROM entry GROUP BY asset_id').all() as { asset: string; sum: number }[]).map(({ asset, sum }) => [asset, String(Math.round(sum * 1e6) / 1e6)]));

describe('a Kraken account', () => {
  it('is read whole, with coins nobody knows, and fits its balance', async () => {
    const own = account();
    const sync = own.service();
    await sync.syncNow(own.add());
    await sync.idle();
    expect(getSyncState(own.db, 'src-kraken')!.lastError).toBeNull();
    expect(totals(own)).toEqual(TOTALS);
    expect(reconcile(own.db).map((row) => [row.assetId, row.status])).toEqual([['CHF', 'ok'], ['DOT', 'ok'], ['ICN', 'ok'], ['NEWCOIN', 'ok']]);
    expect(listEntries(own.db).total).toBe(300 + 300 + 2);
  });

  it('stopped in the middle of its first import goes on, and nothing is there twice or missing', async () => {
    const own = account();
    const first = own.service();
    const id = own.add();
    await first.syncNow(id);
    while (own.kraken.ledgerPages.length < 4) await new Promise((resolve) => setImmediate(resolve));
    await first.stop();
    const before = own.kraken.ledgerPages.length;
    expect(getSyncState(own.db, id)).toMatchObject({ lastError: null, lastOkAt: null, checkpoint: null, window: { to: '2026-11-21T06:00:00.000Z' } });
    const second = own.service();
    await second.syncNow(id);
    await second.idle();
    expect(totals(own)).toEqual(TOTALS);
    expect(own.kraken.ledgerPages.length - before).toBeLessThan(Math.ceil(502 / 50) + 1);
  });

  it('synced twice at once, removed and added again counts once', async () => {
    const own = account();
    const sync = own.service();
    const id = own.add();
    const answers = await Promise.all([sync.syncNow(id), sync.syncNow(id)]);
    expect(answers.map((answer) => answer.started).sort()).toEqual([false, true]);
    await sync.idle();
    await sync.syncNow(id);
    await sync.idle();
    expect(totals(own)).toEqual(TOTALS);
    await sync.removeSource(id);
    expect(totals(own)).toEqual({});
    await sync.syncNow(own.add());
    await sync.idle();
    expect(totals(own)).toEqual(TOTALS);
  });

  it('gets a booking that arrives while it is read with the next sync at the latest', async () => {
    const rows = ledger();
    const own = account(rows);
    const sync = own.service();
    const id = own.add();
    await sync.syncNow(id);
    while (own.kraken.ledgerPages.length < 3) await new Promise((resolve) => setImmediate(resolve));
    rows.LATE = { refid: 'LATE', time: Date.parse('2026-11-21T06:00:30Z') / 1000, type: 'deposit', asset: 'ZCHF', amount: '10', fee: '0' };
    await sync.idle();
    expect(totals(own)).toEqual(TOTALS);
    own.clock.now = '2026-11-21T07:00:00.000Z';
    await sync.syncNow(id);
    await sync.idle();
    expect(totals(own)).toEqual({ ...TOTALS, CHF: '159' });
  });

  it('that is empty is no failure', async () => {
    const own = account({}, true);
    const sync = own.service();
    await sync.syncNow(own.add());
    await sync.idle();
    expect(getSyncState(own.db, 'src-kraken')).toMatchObject({ lastError: null, lastOkAt: '2026-11-21T06:00:00.000Z' });
    expect([totals(own), reconcile(own.db)]).toEqual([{}, []]);
  });
});

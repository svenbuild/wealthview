// Manual entries, through the API, the real engine, reconciliation and the tax export.
import { describe, expect, it } from 'vitest';
import type { ManualEntryResponse, TransactionsResponse } from '@wealthview/shared';
import { loadConfig } from '../config';
import { insertMissingAssets } from '../db/repo/assets';
import { listEntries, listTransferLinks } from '../db/repo/entries';
import { upsertDailyPrices } from '../db/repo/prices';
import { buildTaxReport } from '../tax/report';
import { createTestServer, TEST_DATA_DIR } from '../testServer';

async function server() {
  const clock = { now: new Date('2026-11-21T12:00:00.000Z') };
  const config = { ...loadConfig({ WV_DATA_DIR: TEST_DATA_DIR, WV_DEMO: '1' }), now: () => clock.now };
  const test = await createTestServer({ config });
  const days = ['2021-09-01', '2022-06-01', '2025-01-01', '2025-06-01', '2026-01-01', '2026-11-01'];
  insertMissingAssets(test.db, [
    { id: 'DOT', symbol: 'DOT', name: 'Polkadot', kind: 'crypto', decimals: 10 },
    { id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 },
  ]);
  upsertDailyPrices(test.db, [
    ...days.map((day) => ({ assetId: 'DOT', day, chf: 5, provider: 'test' })),
    ...days.map((day) => ({ assetId: 'BTC', day, chf: 50_000, provider: 'test' })),
    ...days.map((day) => ({ assetId: 'USD', day, chf: 0.9, provider: 'test' })),
  ]);
  const json = async <T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
    const response = await test.inject({ method, url, ...(payload ? { payload } : {}) });
    return { status: response.statusCode, body: response.json() as T & { message?: string } };
  };
  const position = (accountId: string, assetId: string) =>
    (test.db.prepare("SELECT quantity FROM daily_position WHERE currency = 'CHF' AND account_id = ? AND asset_id = ? ORDER BY day DESC LIMIT 1").get(accountId, assetId) as { quantity: string } | undefined)?.quantity ?? null;
  return { ...test, clock, json, position };
}

const income = { localTime: '2025-03-01T10:00', kind: 'income', account: { newName: 'Paper wallet' }, asset: { id: 'DOT' }, quantity: '10', chfValue: 55, note: 'Airdrop' };

describe('manual entries', () => {
  it('filters the list and CSV by the displayed Swiss day when requested, keeping UTC for portfolio links', async () => {
    const s = await server();
    for (const [day, next] of [['2025-01-01', '2025-01-02'], ['2025-03-30', '2025-03-31']] as const) {
      for (const localTime of [day + 'T00:30', day + 'T23:59', next + 'T00:00']) {
        const created = await s.json<ManualEntryResponse>('POST', '/api/manual', { ...income, localTime, account: { newName: localTime } });
        expect(created.status, created.body.message).toBe(200);
      }
      const range = '?from=' + day + '&to=' + day;
      const local = range + '&swissDays=1';
      const list = await s.json<TransactionsResponse>('GET', '/api/transactions' + local);
      expect(list.body.rows.map((row) => row.accountName)).toEqual([day + 'T23:59', day + 'T00:30']);
      const csv = await s.inject({ method: 'GET', url: '/api/transactions/export.csv' + local });
      expect(csv.body).toContain(day + 'T00:30');
      expect(csv.body).not.toContain(next + 'T00:00');
      const utc = await s.json<TransactionsResponse>('GET', '/api/transactions' + range);
      expect(utc.body.rows.map((row) => row.accountName)).toEqual([next + 'T00:00', day + 'T23:59']);
    }
  });

  it('are created, changed and deleted, and reach the engine and the tax export', async () => {
    const s = await server();
    const created = await s.json<ManualEntryResponse>('POST', '/api/manual', income);
    expect(created.status, created.body.message).toBe(200);
    const id = created.body.id;
    const [entry] = listEntries(s.db).rows;
    // Swiss time (CET) to UTC; a new manual account of the built-in source.
    expect(entry).toMatchObject({ time: '2025-03-01T09:00:00.000Z', kind: 'income', assetId: 'DOT', amount: '10', quoteChf: 55, note: 'Airdrop', groupId: `manual:${id}` });
    const account = s.db.prepare('SELECT source_id AS sourceId, name FROM account WHERE id = ?').get(entry!.accountId);
    expect(account).toEqual({ sourceId: 'manual', name: 'Paper wallet' });
    expect(created.body.request.account).toEqual({ id: entry!.accountId });

    // Marked in the list, counted by the engine (position and income at the value given), in the tax report.
    const list = await s.json<TransactionsResponse>('GET', '/api/transactions');
    expect(list.body.rows[0]).toMatchObject({ origin: 'manual', sourceName: 'Manual', accountName: 'Paper wallet', sourceKind: null });
    expect(s.position(entry!.accountId, 'DOT')).toBe('10');
    const flow = s.db.prepare("SELECT kind, value FROM daily_flow WHERE currency = 'CHF' AND entry_id = ?").get(entry!.id);
    expect(flow).toEqual({ kind: 'income', value: 55 });
    const report = buildTaxReport(s.db, 2025, s.clock.now, null);
    const manual = report.providers.find((provider) => provider.id === 'manual')!;
    expect(manual.income.map((line) => [line.quantity, line.valueChf])).toEqual([['10', 55]]);
    expect(manual.holdings.map((line) => [line.symbol, line.quantity])).toEqual([['DOT', '10']]);
    const csv = await s.inject({ method: 'GET', url: '/api/tax/2025/transactions.csv' });
    expect(csv.body).toContain('Manuell erfasst: Airdrop');

    // Changed: a deposit of 12 instead. No income any more.
    const changed = await s.json<ManualEntryResponse>('PUT', `/api/manual/${id}`, { ...income, kind: 'deposit', quantity: '12', account: { id: entry!.accountId } });
    expect(changed.status, changed.body.message).toBe(200);
    expect(listEntries(s.db).rows.map((row) => [row.kind, row.amount])).toEqual([['deposit', '12']]);
    expect(s.position(entry!.accountId, 'DOT')).toBe('12');
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM daily_flow WHERE kind = 'income'").get()).toEqual({ n: 0 });

    // Deleted: no entries, and the manual account without entries is gone.
    expect((await s.json('DELETE', `/api/manual/${id}`, {})).status).toBe(200);
    expect(listEntries(s.db).total).toBe(0);
    expect(s.db.prepare("SELECT COUNT(*) AS n FROM account WHERE source_id = 'manual'").get()).toEqual({ n: 0 });
    expect((await s.json('GET', `/api/manual/${id}`)).status).toBe(404);
  });

  it('books a buy and a sell against CHF, a transfer as a confirmed pair, and a new coin', async () => {
    const s = await server();
    const wallet = { newName: 'Cold' };
    const buy = await s.json<ManualEntryResponse>('POST', '/api/manual', { ...income, kind: 'buy', account: wallet, asset: { id: 'BTC' }, quantity: '0.1', chfValue: 5000, note: null });
    expect(buy.status, buy.body.message).toBe(200);
    const cold = (buy.body.request.account as { id: string }).id;
    const sell = await s.json('POST', '/api/manual', { ...income, localTime: '2025-06-01T12:00', kind: 'sell', account: { id: cold }, asset: { id: 'BTC' }, quantity: '0.04', chfValue: 2400, note: null });
    expect(sell.status).toBe(200);
    expect(s.position(cold, 'BTC')).toBe('0.06');
    // The CHF paid in and out leave nothing (a zero position is not stored).
    expect(s.position(cold, 'CHF') ?? '0').toBe('0');
    // Cost 5000 for 0.1: 0.04 cost 2000, sold for 2400.
    const realized = s.db.prepare("SELECT quantity, proceeds, cost, pnl FROM realized_event WHERE currency = 'CHF' AND asset_id = 'BTC'").get();
    expect(realized).toEqual({ quantity: '0.04', proceeds: 2400, cost: 2000, pnl: 400 });

    const transfer = await s.json<ManualEntryResponse>('POST', '/api/manual', {
      ...income,
      localTime: '2025-07-01T12:00',
      kind: 'transfer',
      account: { id: cold },
      toAccount: { newName: 'Hot' },
      asset: { id: 'BTC' },
      quantity: '0.01',
      chfValue: null,
      note: null,
    });
    expect(transfer.status, transfer.body.message).toBe(200);
    const hot = (transfer.body.request.toAccount as { id: string }).id;
    expect(listTransferLinks(s.db)).toHaveLength(1);
    expect(s.position(cold, 'BTC')).toBe('0.05');
    expect(s.position(hot, 'BTC')).toBe('0.01');
    // A transfer between own accounts is no withdrawal or deposit.
    const legs = listEntries(s.db).rows.filter((row) => row.groupId === `manual:${transfer.body.id}`).map((row) => row.id);
    expect(s.db.prepare(`SELECT COUNT(*) AS n FROM daily_flow WHERE entry_id IN (${legs.map(() => '?').join(',')})`).get(...legs)).toEqual({ n: 0 });

    const coin = await s.json<ManualEntryResponse>('POST', '/api/manual', { ...income, asset: { newSymbol: 'pepe' }, quantity: '1000000', chfValue: null });
    expect(coin.status, coin.body.message).toBe(200);
    expect(s.db.prepare("SELECT symbol, kind FROM asset WHERE id = 'PEPE'").get()).toEqual({ symbol: 'PEPE', kind: 'crypto' });
  });

  it('refuses what cannot be booked', async () => {
    const s = await server();
    const refused = async (body: object) => (await s.json('POST', '/api/manual', { ...income, ...body })).body.message;
    expect(await refused({ localTime: '2027-01-01T10:00' })).toMatch(/future/);
    expect(await refused({ localTime: '2025-02-30T10:00' })).toMatch(/localTime/);
    expect(await refused({ kind: 'buy', chfValue: null })).toMatch(/CHF amount paid/);
    expect(await refused({ quantity: '0' })).toMatch(/more than 0/);
    expect(await refused({ quantity: '-1' })).toMatch(/positive number/);
    expect(await refused({ asset: { newSymbol: 'x' } })).toMatch(/coin symbol/);
    expect(await refused({ account: { id: 'transit' } })).toMatch(/unknown account/);
    expect(await refused({ kind: 'transfer', toAccount: { newName: 'paper WALLET' } })).toMatch(/two different accounts/);
    expect(listEntries(s.db).total).toBe(0);
  });
});

// A fund at a bank: its dividend belongs to it, in every view; a price that is not of today names its day. Invented data.
import { beforeAll, describe, expect, it } from 'vitest';
import { HELD_BEFORE_NOTE, type AccountDetailResponse, type AssetDetailResponse, type AssetsResponse, type InvestmentsResponse, type OverviewResponse, type TransactionsResponse } from '@wealthview/shared';
import { upsertAccount } from '../../db/repo/accounts';
import { insertMissingAssets } from '../../db/repo/assets';
import { upsertEntries } from '../../db/repo/entries';
import { upsertDailyPrices } from '../../db/repo/prices';
import { addSource, rawEntry, setup } from '../../sync/testing';
import { createTestServer } from '../../testServer';

const FUND = 'ISIN:CH0012345672';
const NOW = '2026-08-16T12:00:00.000Z';

async function fundServer(priced = true) {
  const parts = setup({ now: NOW });
  const server = await createTestServer(parts);
  addSource(parts, 'raiffeisen');
  insertMissingAssets(parts.db, [{ id: FUND, symbol: 'Muster Fonds', name: 'Muster Fonds', kind: 'fund', decimals: 3 }, { id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 }]);
  const { id } = upsertAccount(parts.db, 'src-raiffeisen', { externalId: 'a', name: 'Fonds', type: 'bank', chain: null, historyComplete: true });
  upsertEntries(parts.db, id, [
    { ...rawEntry('a', 'start', '2026-05-01T00:00:00Z', 'deposit', FUND, '100'), quoteChf: 800, note: HELD_BEFORE_NOTE },
    rawEntry('a', 'in', '2026-05-02T00:00:00Z', 'deposit', 'CHF', '500'),
    { ...rawEntry('a', 'dividend', '2026-06-01T00:00:00Z', 'income', 'CHF', '40'), ofAsset: FUND },
    rawEntry('a', 'interest', '2026-06-02T00:00:00Z', 'income', 'CHF', '3'),
    rawEntry('a', 'fee', '2026-06-03T00:00:00Z', 'fee', 'CHF', '-7'),
  ]);
  addSource(parts, 'kraken');
  const coins = upsertAccount(parts.db, 'src-kraken', { externalId: 'spot', name: 'Kraken', type: 'exchange', chain: null, historyComplete: true });
  upsertEntries(parts.db, coins.id, [rawEntry('spot', 'c', '2026-06-04T00:00:00Z', 'deposit', 'BTC', '1')]);
  upsertDailyPrices(parts.db, [
    ...(priced ? [['2026-05-01', 8], ['2026-08-12', 10], ['2026-08-14', 11]] : []).map(([day, chf]) => ({ assetId: FUND, day: day as string, chf: chf as number, provider: 'test' })),
    ...[['2026-05-01', 400], ['2026-08-15', 100]].map(([day, chf]) => ({ assetId: 'BTC', day: day as string, chf: chf as number, provider: 'test' })),
    { assetId: 'USD', day: '2026-01-01', chf: 0.8, provider: 'test' },
    // Only the rate moved after the last price of the fund.
    { assetId: 'USD', day: '2026-08-15', chf: 0.88, provider: 'test' },
  ]);
  await parts.sync.recompute();
  return { server, get: async <T>(url: string) => (await server.inject({ url })).json() as T };
}

describe('a fund at a bank', () => {
  it('shows a corrected cost for an existing fund holding in both currencies until undone', async () => {
    const { server, get } = await fundServer();
    const [entry] = (await get<TransactionsResponse>(`/api/transactions?asset=${FUND}&kind=deposit`)).rows;
    const url = `/api/entries/${entry!.entryId}/override`;
    const paid = async (currency: string) => (await get<AssetDetailResponse>(`/api/assets/${FUND}?currency=${currency}`)).fund!.purchases[0]!.paid;
    expect(await paid('CHF')).toBe(800);
    expect((await server.inject({ method: 'PUT', url, payload: { kindOverride: null, chfValueOverride: 720, ignored: false } })).statusCode).toBe(200);
    expect((await get<OverviewResponse>('/api/overview?currency=CHF')).tiles.netInvested).toBe(720 + 500 + 400);
    expect(await paid('CHF')).toBe(720);
    expect(await paid('USD')).toBe(900);
    await server.inject({ method: 'DELETE', url, payload: {} });
    expect(await paid('CHF')).toBe(800);
    await server.app.close();
  });

  let get: Awaited<ReturnType<typeof fundServer>>['get'];
  beforeAll(async () => {
    ({ get } = await fundServer());
  });
  const overview = (view = '') => get<OverviewResponse>(`/api/overview?currency=CHF${view}`);

  it('has its dividend as income, in every view, and the views add up', async () => {
    const [all, bank, funds, crypto] = await Promise.all(['', '&group=bank', '&group=funds', '&group=crypto'].map(overview));
    expect(funds!.tiles).toMatchObject({ netWorth: 1100, income: 40, totalPnl: { value: 340 } });
    expect(bank!.tiles).toMatchObject({ income: 3, totalPnl: { value: -4 } });
    expect(all!.tiles).toMatchObject({ income: 43, totalPnl: { value: 340 - 4 - 300 } });
    expect(funds!.tiles.netWorth + bank!.tiles.netWorth + crypto!.tiles.netWorth).toBeCloseTo(all!.tiles.netWorth, 6);
    expect((await get<AssetDetailResponse>(`/api/assets/${FUND}?currency=CHF`)).asset.income).toBe(40);
    expect((await get<AssetDetailResponse>('/api/assets/CHF?currency=CHF')).asset.income).toBe(3);
    const listed = async (group: string) => (await get<TransactionsResponse>(`/api/transactions?group=${group}`)).rows.some((row) => row.amount === '40');
    expect([await listed('funds'), await listed('bank'), await listed('crypto')]).toEqual([true, true, false]);
    expect((await get<TransactionsResponse>(`/api/transactions?asset=${FUND}`)).rows.map((row) => row.amount)).toEqual(['40', '100']);
  });

  it('keeps its dividend when the filter in Settings hides the money', async () => {
    const other = await fundServer();
    const hide = (hidden: boolean) => other.server.inject({ method: 'PUT', url: '/api/settings/assets/CHF', payload: { hidden } });
    expect((await hide(true)).statusCode).toBe(200);
    expect((await other.get<OverviewResponse>('/api/overview?currency=CHF')).tiles).toMatchObject({ netWorth: 1200, income: 40 });
  });

  it.each([true, false])('shows a total gain that is the sum of its parts, with a price for all: %s', async (priced) => {
    const other = await fundServer(priced);
    const { tiles } = await other.get<OverviewResponse>('/api/overview?currency=CHF');
    expect(tiles.feesPaid).toBe(7);
    expect(tiles.priceGain + tiles.income - tiles.feesPaid).toBeCloseTo(tiles.totalPnl.value!, 6);
  });

  it('splits the gain over what made it, a loss too', async () => {
    const { allocationByAsset } = await overview();
    expect(Object.fromEntries(allocationByAsset.map((row) => [row.label, row.gain]))).toEqual({ 'Muster Fonds': 340, BTC: -300, Fonds: -4 });
  });

  it('shows its ISIN, what was held before and its dividends per year', async () => {
    const { fund, incomePerYear } = await get<AssetDetailResponse>(`/api/assets/${FUND}?currency=CHF`);
    expect(fund).toMatchObject({ isin: 'CH0012345672', savingsPlan: null, purchases: [{ quantity: '100', paid: 800, heldBefore: true }] });
    expect(incomePerYear).toEqual([{ year: '2026', value: 40 }]);
  });

  it('lies on an account whose page adds up: what came in less what went out is its balance', async () => {
    const all = (await get<OverviewResponse>('/api/overview?currency=CHF')).allocationByAsset;
    const { id } = all.find((row) => row.account?.name === 'Fonds')!.account!;
    const account = await get<AccountDetailResponse>(`/api/accounts/${id}/CHF?currency=CHF`);
    // The dividend came in, but is no interest.
    expect(account).toMatchObject({ value: 536, inflow: 543, outflow: 7, interest: 3, fees: 7, symbol: 'CHF', account: { name: 'Fonds' } });
    expect(account.chart.series[0]!.values.at(-1)).toBe(536);
    expect(account.monthly.map((row) => [row.month, row.inflow, row.outflow])).toEqual([['2026-05', 500, 0], ['2026-06', 43, 7], ['2026-07', 0, 0], ['2026-08', 0, 0]]);
    // The same in a view it is not in, and only what the range has.
    expect(await get(`/api/accounts/${id}/CHF?currency=CHF&group=crypto`)).toEqual(account);
    expect(await get(`/api/accounts/${id}/CHF?currency=CHF&range=custom&from=2026-06-02&to=2026-06-30`)).toMatchObject({ inflow: 3, outflow: 7 });
    expect(await get(`/api/accounts/${id}/EUR`)).toMatchObject({ error: 'not_found' });
    expect(await get(`/api/accounts/${id}/${FUND}`)).toMatchObject({ error: 'not_found' });
  });

  it('counts what was held before as paid in, at its value then', async () => {
    expect((await overview()).tiles.netInvested).toBe(800 + 500 + 400);
    const { rows, sum } = await get<InvestmentsResponse>('/api/investments?currency=CHF');
    expect(Object.fromEntries(rows.map((row) => [row.symbol, row.paidIn]))).toEqual({ 'Muster Fonds': 800, BTC: 400 });
    expect(sum.paidIn).toBe(1200);
  });

  it('names the day of its price and what it changed that day', async () => {
    const [all, funds] = await Promise.all([overview(), overview('&group=funds')]);
    const row = async (key: string, currency = 'CHF') => (await get<AssetsResponse>(`/api/assets?currency=${currency}`)).rows.find((item) => item.assetId === key)!;
    expect((await row(FUND)).changeDay).toBe('2026-08-14');
    expect((await row(FUND)).change24h).toBeCloseTo(0.1, 9);
    expect((await row('BTC')).changeDay).toBeNull();
    expect((await row(FUND, 'USD')).change24h).toBeCloseTo(0.1, 9);
    expect(funds!.tiles.changeToday).toMatchObject({ day: '2026-08-14', value: 100 });
    expect(funds!.allocationByAsset.map((item) => item.gainToday)).toEqual([100]);
    expect(all!.tiles.changeToday.day).toBeNull();
  });
});

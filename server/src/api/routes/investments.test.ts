// The sum of the page Investments adds up, in every range and view, and with Money it is the net worth. Invented data.
import { beforeAll, describe, expect, it } from 'vitest';
import type { AssetDetailResponse, InvestmentsResponse, OverviewResponse } from '@wealthview/shared';
import { upsertAccount } from '../../db/repo/accounts';
import { insertMissingAssets } from '../../db/repo/assets';
import { upsertEntries } from '../../db/repo/entries';
import { upsertDailyPrices } from '../../db/repo/prices';
import { addSource, rawEntry, setup } from '../../sync/testing';
import { createTestServer } from '../../testServer';

const FUND = 'ISIN:CH0012345672';

describe('/api/investments', () => {
  let get: <T>(url: string) => Promise<T>;
  beforeAll(async () => {
    const parts = setup({ now: '2026-03-31T12:00:00.000Z' });
    const server = await createTestServer(parts);
    insertMissingAssets(parts.db, [
      { id: FUND, symbol: 'Muster Fonds', name: 'Muster Fonds', kind: 'fund', decimals: 3 },
      { id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 },
      { id: 'SOL', symbol: 'SOL', name: 'Solana', kind: 'crypto', decimals: 8 },
    ]);
    addSource(parts, 'raiffeisen');
    addSource(parts, 'kraken');
    const bank = upsertAccount(parts.db, 'src-raiffeisen', { externalId: 'a', name: 'Bank', type: 'bank', chain: null, historyComplete: true }).id;
    const spot = upsertAccount(parts.db, 'src-kraken', { externalId: 'spot', name: 'Kraken', type: 'exchange', chain: null, historyComplete: true }).id;
    const group = (account: string, id: string, day: string, legs: [Parameters<typeof rawEntry>[3], string, string][]) => legs.map(([kind, asset, amount], index) => ({ ...rawEntry(account, `${id}${index}`, `${day}T10:00:00Z`, kind, asset, amount), groupId: id }));
    upsertEntries(parts.db, bank, [
      ...group('a', 'start', '2025-11-01', [['deposit', 'CHF', '5000']]),
      ...group('a', 'fund', '2025-12-01', [['trade', 'CHF', '-990'], ['trade', FUND, '10'], ['fee', 'CHF', '-10']]),
      { ...rawEntry('a', 'dividend', '2026-02-01T10:00:00Z', 'income', 'CHF', '40'), ofAsset: FUND },
      rawEntry('a', 'interest', '2026-02-02T10:00:00Z', 'income', 'CHF', '3'),
    ]);
    upsertEntries(parts.db, spot, [
      ...group('spot', 'in', '2026-01-05', [['deposit', 'CHF', '1000'], ['fee', 'CHF', '-20']]),
      ...group('spot', 'btc', '2026-01-05', [['trade', 'CHF', '-500'], ['trade', 'BTC', '5']]),
      ...group('spot', 'sol', '2026-01-05', [['trade', 'CHF', '-400'], ['trade', 'SOL', '4']]),
      ...group('spot', 'sold', '2026-02-05', [['trade', 'SOL', '-4'], ['trade', 'CHF', '300']]),
      rawEntry('spot', 'reward', '2026-02-10T10:00:00Z', 'income', 'BTC', '0.5'),
    ]);
    const price = (assetId: string, days: Record<string, number>) => Object.entries(days).map(([day, chf]) => ({ assetId, day, chf, provider: 'test' }));
    upsertDailyPrices(parts.db, [...price(FUND, { '2025-12-01': 95, '2026-03-30': 120 }), ...price('BTC', { '2026-01-05': 100, '2026-03-30': 90 }), ...price('SOL', { '2026-01-05': 100, '2026-02-05': 75 }), ...price('USD', { '2025-11-01': 0.8 })]);
    await parts.sync.recompute();
    get = async <T>(url: string) => (await server.inject({ url })).json() as T;
  });
  const page = (query = '') => get<InvestmentsResponse>(`/api/investments?currency=CHF${query}`);
  const added = ({ sum }: InvestmentsResponse) => sum.value - sum.before + sum.dividends + sum.fees - sum.paidIn;

  it('counts the value, the dividend that went to the bank and what was paid in, and nothing of the bank', async () => {
    const data = await page();
    // 10 fund units, 5.5 BTC, and what is left of the cash at the exchange.
    expect(data.sum.value).toBeCloseTo(1200 + 495 + 380, 6);
    expect(data.sum.dividends).toBeCloseTo(40, 6);
    expect(data.sum.paidIn).toBeCloseTo(1000 + 1000, 6);
    expect(data.gain.value).toBeCloseTo(115, 6);
    expect(data.chart.series.map((item) => item.values.at(-1))).toEqual([data.sum.value, data.sum.paidIn]);
  });

  it.each(['', '&fees=before', '&range=YTD', '&range=1M', '&range=custom&from=2026-01-10&to=2026-02-20', '&range=YTD&fees=before', '&group=crypto', '&group=funds', '&group=funds&range=YTD', `&without=${encodeURIComponent('["asset:BTC"]')}`])('adds up: %s', async (query) => {
    const data = await page(query);
    expect(added(data)).toBeCloseTo(data.gain.value, 6);
  });

  it('has rows that add up to the gain, with what was sold in the rest', async () => {
    for (const fees of ['', '&fees=before']) {
      const data = await page(fees);
      const rows = data.rows.filter((row) => row.gain !== null);
      expect(rows.map((row) => row.symbol)).toEqual(['Muster Fonds', 'BTC']);
      expect(rows.reduce((sum, row) => sum + row.gain!, 0) + data.rest).toBeCloseTo(data.gain.value, 6);
      expect(data.years.reduce((sum, row) => sum + row.gain, 0)).toBeCloseTo(data.gain.value, 6);
    }
    const [fund] = (await page()).rows;
    expect([fund!.value, fund!.paidIn, fund!.gain]).toEqual([1200, 1000, 240]);
  });

  it('shows what was paid for a fund in every view, also without the bank it was paid from', async () => {
    const paid = async (query = '') => (await get<AssetDetailResponse>(`/api/assets/${FUND}?currency=CHF${query}`)).fund!.purchases.map((row) => row.paid);
    expect(await paid()).toEqual([990]);
    expect(await paid('&group=funds')).toEqual([990]);
  });

  it('has the percent of every asset and kind on the overview for the picked range, as on this page', async () => {
    const rows = async (query = '') => {
      const data = await get<OverviewResponse>(`/api/overview?currency=CHF${query}`);
      return { of: (key: string) => data.allocationByAsset.find((row) => row.key === key)!, groups: Object.fromEntries(data.groups.map((item) => [item.group, item.pct])), money: data.allocationByAsset.filter((row) => row.account) };
    };
    for (const fees of ['', '&fees=before']) {
      const all = await rows(fees);
      for (const row of (await page(fees)).rows.filter((item) => item.gain !== null)) {
        expect(all.of(row.assetId).gain, row.symbol).toBeCloseTo(row.gain!, 6);
        expect(all.of(row.assetId).pct, row.symbol).toBeCloseTo(row.pct!, 9);
      }
    }
    // The kinds too, all time in every range of this page.
    const { groups: kinds } = await rows();
    for (const range of ['', '&range=1M']) expect(Object.fromEntries((await page(range)).groups.map((item) => [item.group, item.pct]))).toEqual(kinds);
    // Since March: 10 units went from 95 to 120, whatever was paid for them in December.
    const march = await rows('&range=custom&from=2026-03-01&to=2026-03-31');
    expect([march.of(FUND).gain, march.of(FUND).pct]).toEqual([expect.closeTo(250, 6), expect.closeTo(250 / 950, 9)]);
    // Bought within the range: its price then counts, not the one at the start.
    const year = await rows('&range=custom&from=2026-01-01&to=2026-03-31');
    expect(year.of('BTC').pct).toBeCloseTo((await rows()).of('BTC').pct!, 9);
    expect(march.money.every((row) => row.pct === null)).toBe(true);
    for (const range of ['', '&range=custom&from=2026-03-01&to=2026-03-31']) {
      const { groups } = await rows(range);
      for (const group of ['crypto', 'funds']) expect(groups[group], group).toBeCloseTo((await page(`&group=${group}${range}`)).gain.pct!, 9);
      expect(groups.bank).toBeUndefined();
    }
  });

  it('is the net worth together with the banks, and the same in "Bank" as in "All"', async () => {
    const worth = async (query = '') => (await get<OverviewResponse>(`/api/overview?currency=CHF${query}`)).tiles;
    expect((await page()).sum.value + (await worth('&group=bank')).netWorth).toBeCloseTo((await worth()).netWorth, 6);
    expect((await page('&group=bank')).gain).toEqual((await page()).gain);
    expect((await page()).gain.value + (await worth('&group=bank')).totalPnl.value!).toBeCloseTo((await worth()).totalPnl.value!, 6);
  });
});

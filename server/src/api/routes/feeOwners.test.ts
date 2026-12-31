// Fees in the numbers: whatever is hidden or left out, a fee goes with what it was paid for. Invented data.
import { describe, expect, it } from 'vitest';
import { pairHint, type AssetsResponse, type OverviewResponse } from '@wealthview/shared';
import { upsertAccount } from '../../db/repo/accounts';
import { insertMissingAssets } from '../../db/repo/assets';
import { upsertEntries } from '../../db/repo/entries';
import { upsertDailyPrices } from '../../db/repo/prices';
import { addSource, rawEntry, setup } from '../../sync/testing';
import { createTestServer } from '../../testServer';

const FUND = 'ISIN:IE00AAAAAAA1';

async function feeServer(topUp = false) {
  const parts = setup({ now: '2026-08-16T12:00:00.000Z' });
  const server = await createTestServer(parts);
  insertMissingAssets(parts.db, [{ id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 }, { id: FUND, symbol: 'World', name: 'World', kind: 'fund', decimals: 3 }]);
  const account = (kind: 'kraken' | 'raiffeisen' | 'finanzeninvest', type: 'exchange' | 'bank' | 'depot', entries: ReturnType<typeof rawEntry>[]) => {
    addSource(parts, kind);
    const { id } = upsertAccount(parts.db, `src-${kind}`, { externalId: 'a', name: kind, type, chain: null, historyComplete: true });
    upsertEntries(parts.db, id, entries);
  };
  // 102 by card, 2 of it a fee; 100 buy a coin worth 120 now.
  account('kraken', 'exchange', [
    ...(topUp
      ? [{ ...rawEntry('a', 'd', '2026-08-01T10:00:00Z', 'deposit', 'CHF', '100', 'd'), pair: pairHint(null, '5555') }]
      : [rawEntry('a', 'd', '2026-08-01T10:00:00Z', 'deposit', 'CHF', '102', 'd'), rawEntry('a', 'df', '2026-08-01T10:00:00Z', 'fee', 'CHF', '-2', 'd')]),
    ...[rawEntry('a', 't1', '2026-08-02T10:00:00Z', 'trade', 'CHF', '-100', 't'), rawEntry('a', 't2', '2026-08-02T10:00:00Z', 'trade', 'BTC', '1', 't')],
  ]);
  // The bank charges 3 for a payment to the broker, which buys the fund it names.
  account('raiffeisen', 'bank', [
    rawEntry('a', 'in', '2026-08-01T00:00:00Z', 'deposit', 'CHF', '500'),
    // Paid by card: the bank takes 102, 100 arrive.
    ...(topUp ? [{ ...rawEntry('a', 'card', '2026-08-01T09:59:00Z', 'withdrawal', 'CHF', '-102'), pair: pairHint('kraken', '5555') }] : []),
    rawEntry('a', 'out', '2026-08-03T10:00:00Z', 'withdrawal', 'CHF', '-90', 'out'),
    { ...rawEntry('a', 'of', '2026-08-03T10:00:00Z', 'fee', 'CHF', '-3', 'out'), ofAsset: FUND },
  ]);
  account('finanzeninvest', 'depot', [
    rawEntry('a', 'got', '2026-08-03T10:00:00Z', 'deposit', 'CHF', '90'),
    ...[rawEntry('a', 'p1', '2026-08-03T11:00:00Z', 'trade', 'CHF', '-90', 'p'), rawEntry('a', 'p2', '2026-08-03T11:00:00Z', 'trade', FUND, '1', 'p')],
  ]);
  upsertDailyPrices(parts.db, [
    ...(['2026-08-01', '2026-08-10'] as const).map((day, index) => ({ assetId: 'BTC', day, chf: 100 + 20 * index, provider: 'test' })),
    { assetId: FUND, day: '2026-08-01', chf: 90, provider: 'test' },
    { assetId: 'USD', day: '2026-01-01', chf: 0.8, provider: 'test' },
  ]);
  await parts.sync.recompute();
  const get = async <T>(url: string) => (await server.inject({ url })).json() as T;
  const gain = async (query = '') => (await get<OverviewResponse>(`/api/overview?currency=CHF${query}`)).tiles.totalPnl.value!;
  const hide = async (kind: 'assets' | 'sources', id: string, hidden: boolean) => server.inject({ method: 'PUT', url: `/api/settings/${kind}/${id}`, payload: { hidden } });
  return { ...parts, server, get, gain, hide };
}

describe('fees and what is hidden', () => {
  it.each([false, true])('go with their asset, in views and with the filter in Settings (lost on the way: %s)', async (topUp) => {
    const { db, gain, hide, get } = await feeServer(topUp);
    expect(await gain()).toBeCloseTo(20 - 2 - 3, 6);
    const without = (item: string) => `&without=${encodeURIComponent(JSON.stringify([item]))}`;
    const cases: [string, 'assets' | 'sources', string, number][] = [
      ['asset:BTC', 'assets', 'BTC', -3],
      ['asset:CHF', 'assets', 'CHF', 20 - 2 - 3],
      [`asset:${FUND}`, 'assets', FUND, 20 - 2],
      ['source:src-raiffeisen', 'sources', 'src-raiffeisen', 20 - 2 - 3],
      ['source:src-finanzeninvest', 'sources', 'src-finanzeninvest', 20 - 2],
      ['source:src-kraken', 'sources', 'src-kraken', -3],
    ];
    for (const [item, kind, id, expected] of cases) {
      expect(await gain(without(item)), item).toBeCloseTo(expected, 6);
      expect((await hide(kind, id, true)).statusCode, item).toBe(200);
      expect(await gain(), `hidden ${item}`).toBeCloseTo(expected, 6);
      await hide(kind, id, false);
    }
    // Only the money between the bank and the coin is taken out: the coin still pays its fee.
    const { id: exchange } = db.prepare("SELECT id FROM account WHERE type = 'exchange'").get() as { id: string };
    expect(await gain(without(`cash:${exchange}:CHF`))).toBeCloseTo(20 - 2 - 3, 6);
    const rows = (await get<AssetsResponse>('/api/assets?currency=CHF')).rows;
    expect(rows.filter((row) => !row.account).map((row) => [row.symbol, row.gain.value, row.fees])).toEqual([['BTC', 18, 2], ['World', -3, 3]]);
  });

  it('leave the percents of what was put in, for fees in the coin itself and of a sale', async () => {
    const { db, sync, get } = await feeServer();
    const { id } = db.prepare("SELECT id FROM account WHERE type = 'exchange'").get() as { id: string };
    // 0.1 of the coin goes as a fee, half of it is sold for 60 with a fee of 6.
    upsertEntries(db, id, [
      rawEntry('a', 'n', '2026-08-11T10:00:00Z', 'fee', 'BTC', '-0.1'),
      ...[rawEntry('a', 'v1', '2026-08-12T10:00:00Z', 'trade', 'BTC', '-0.5', 'v'), rawEntry('a', 'v2', '2026-08-12T10:00:00Z', 'trade', 'CHF', '60', 'v'), rawEntry('a', 'vf', '2026-08-12T10:00:00Z', 'fee', 'CHF', '-6', 'v')],
    ]);
    await sync.recompute();
    const coin = async (query: string) => (await get<AssetsResponse>(`/api/assets?currency=CHF${query}`)).rows.find((row) => row.assetId === 'BTC')!;
    const [after, before] = [await coin(''), await coin('&fees=before')];
    // 100 went into it, and 2 for the card. It made 20; fees of 2 + 12 + 6.
    expect(before.gain.value).toBeCloseTo(20, 6);
    expect(before.gain.pct).toBeCloseTo(0.2, 6);
    expect(after.gain.value).toBeCloseTo(0, 6);
    expect(after.fees).toBeCloseTo(20, 6);
    const view = await coin(`&fees=before&without=${encodeURIComponent('["asset:CHF"]')}`);
    expect(view.gain.pct).toBeCloseTo(before.gain.pct!, 6);
  });

  it('stay with their asset after midnight', async () => {
    const { db, clock, sync, gain, get } = await feeServer();
    await gain();
    clock.now = '2026-08-18T12:00:00.000Z';
    const { id } = db.prepare("SELECT id FROM account WHERE type = 'exchange'").get() as { id: string };
    upsertEntries(db, id, [
      ...[rawEntry('a', 'e', '2026-08-18T10:00:00Z', 'deposit', 'CHF', '121', 'e'), rawEntry('a', 'ef', '2026-08-18T10:00:00Z', 'fee', 'CHF', '-1', 'e')],
      ...[rawEntry('a', 'u1', '2026-08-18T10:01:00Z', 'trade', 'CHF', '-120', 'u'), rawEntry('a', 'u2', '2026-08-18T10:01:00Z', 'trade', 'BTC', '1', 'u')],
    ]);
    await gain();
    await sync.recompute();
    expect((await get<AssetsResponse>('/api/assets?currency=CHF')).rows.find((row) => row.assetId === 'BTC')!.fees).toBeCloseTo(3, 6);
  });
});

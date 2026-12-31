// Cross-check the displayed totals against a cash book kept in cents, without using the portfolio engine for expectations.
import { describe, expect, it } from 'vitest';
import type { OverviewResponse, RawEntry } from '@wealthview/shared';
import { upsertAccount } from '../../db/repo/accounts';
import { insertMissingAssets } from '../../db/repo/assets';
import { upsertEntries } from '../../db/repo/entries';
import { upsertDailyPrices } from '../../db/repo/prices';
import { addSource, rawEntry, setup } from '../../sync/testing';
import { buildBankList } from '../../tax/bankList';
import { buildTaxReport } from '../../tax/report';
import { createTestServer } from '../../testServer';

const FUND = 'ISIN:XX0000000003';
const now = new Date('2026-01-02T12:00:00Z');
const prices = { CHF: 100, BTC: 12500, [FUND]: 7500, USD: 80 };
type Asset = keyof typeof prices;
type Leg = [RawEntry['kind'], Asset, number];
type Booking = [string, ...Leg[]];

const bank: Booking[] = [['pay', ['deposit', 'CHF', 500]], ['bill', ['withdrawal', 'CHF', -620]], ['interest', ['income', 'CHF', 2.45]], ['card', ['fee', 'CHF', -1.35]]];
const funds: Booking[] = [['cash', ['deposit', 'CHF', 2000]], ['buy', ['trade', 'CHF', -800], ['trade', FUND, 10], ['fee', 'CHF', -4]], ['sale', ['trade', FUND, -2], ['trade', 'CHF', 160], ['fee', 'CHF', -2]]];
const coins: Booking[] = [
  ['start', ['deposit', 'CHF', 1000]], ['adjust', ['adjustment', 'CHF', 4]],
  ['buy', ['trade', 'CHF', -500], ['trade', 'BTC', 5], ['fee', 'BTC', -0.02]],
  ['earn', ['income', 'BTC', 0.1]], ['stake', ['internal', 'BTC', -1], ['internal', 'BTC', 1]],
  ['sale', ['trade', 'BTC', -2], ['trade', 'CHF', 235], ['fee', 'CHF', -1.5]],
  ['send', ['withdrawal', 'BTC', -1]], ['receive', ['deposit', 'BTC', 1]],
];

describe('cash book and year-end values', () => {
  it.each(['bank', 'funds', 'coins', 'all'])('checks %s in CHF and USD', async (selection) => {
    const parts = setup({ now: now.toISOString() });
    const { db, app, inject } = await createTestServer(parts);
    insertMissingAssets(db, [
      { id: 'BTC', name: 'Bitcoin', symbol: 'BTC', kind: 'crypto', decimals: 8 },
      { id: FUND, name: 'Test Fund', symbol: 'Fund', kind: 'fund', decimals: 3 },
    ]);
    upsertDailyPrices(db, Object.entries(prices).filter(([id]) => id !== 'CHF').flatMap(([assetId, cents]) =>
      ['2025-12-01', '2025-12-31'].map((day) => ({ assetId, day, chf: cents / 100, provider: 'test' }))));
    let worth = 0;
    let outside = 0;
    let fees = 0;
    let income = 0;
    let crypto = 0;
    let rewards = 0;
    for (const [name, source, type, bookings] of [['bank', 'raiffeisen', 'bank', bank], ['funds', 'finanzeninvest', 'depot', funds], ['coins', 'kraken', 'exchange', coins]] as const) {
      if (selection !== 'all' && selection !== name) continue;
      const sourceId = addSource(parts, source);
      for (const [index, [group, ...legs]] of bookings.entries()) {
        const account = group === 'receive' ? 'second' : 'first';
        const { id } = upsertAccount(db, sourceId, { name: account, externalId: account, type, chain: null, historyComplete: true });
        const time = `2025-12-${10 + index}T12:00:00.000Z`;
        upsertEntries(db, id, legs.map(([kind, asset, amount], leg) => {
          const cents = Math.round(amount * prices[asset]);
          worth += cents;
          if (name === 'coins') crypto += cents;
          if (kind === 'deposit' || kind === 'withdrawal' || kind === 'adjustment') outside += cents;
          if (kind === 'fee') fees -= cents;
          if (kind === 'income') {
            income += cents;
            if (name === 'coins') rewards += cents;
          }
          return rawEntry(account, group + leg, time, kind, asset, String(amount), group);
        }));
      }
    }
    await parts.sync.recompute();
    for (const currency of ['CHF', 'USD'] as const) {
      const { tiles } = (await inject({ url: `/api/overview?currency=${currency}` })).json<OverviewResponse>();
      expect(tiles.netWorth).toBeCloseTo(worth / prices[currency], 6);
      expect(tiles.netInvested).toBeCloseTo(outside / prices[currency], 6);
      expect(tiles.feesPaid).toBeCloseTo(fees / prices[currency], 6);
      expect(tiles.income).toBeCloseTo(income / prices[currency], 6);
      expect(tiles.totalPnl.value).toBeCloseTo((worth - outside) / prices[currency], 6);
    }
    const { totals, providers } = buildTaxReport(db, 2025, now, null);
    const list = buildBankList(db, 2025, now, null);
    if (crypto > 0) expect(providers.flatMap((provider) => provider.entries.map((entry) => entry.kind))).toEqual(expect.arrayContaining(['transfer_in', 'transfer_out']));
    expect(totals.wealthChf).toBeCloseTo(crypto / 100, 6);
    expect(totals.incomeChf).toBeCloseTo(rewards / 100, 6);
    expect([...list.accounts, ...list.securities].reduce((sum, row) => sum + row.value!, totals.wealthChf)).toBeCloseTo(worth / 100, 6);
    await app.close();
  });
});

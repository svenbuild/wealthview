// The engine on the demo story (DESIGN.md 7.1): the P/L identity on every fully valued day in both display currencies,
// and the transfer pairs the story intends.
import { describe, expect, it } from 'vitest';
import { DISPLAY_CURRENCIES, type DisplayCurrency } from '@wealthview/shared';
import { latestInCurrency, pricesInCurrency } from '../prices/index';
import {
  DEMO_END_DAY,
  DEMO_UNPRICED_ASSET,
  demoAccounts,
  demoAssets,
  demoEntries,
  demoLatest,
  demoLinks,
  demoPrices,
  demoTransfers,
} from '../demo/story';
import { recompute, type EngineResult } from './index';

function demoRun(currency: DisplayCurrency): EngineResult {
  return recompute({
    currency,
    today: DEMO_END_DAY,
    assets: demoAssets,
    accounts: demoAccounts,
    entries: demoEntries.map((entry) => ({ ...entry, chfValueOverride: null })),
    userLinks: demoLinks,
    prices: pricesInCurrency(demoPrices, currency, DEMO_END_DAY),
    latest: latestInCurrency(demoLatest, demoPrices, currency),
  });
}

const results = Object.fromEntries(DISPLAY_CURRENCIES.map((currency) => [currency, demoRun(currency)])) as Record<DisplayCurrency, EngineResult>;

/** Per day: value, cost, and the running totals of net invested, realized P/L and income, as the API sums them. */
function dailyBooks(result: EngineResult) {
  const byDay = new Map<string, { value: number; cost: number; invested: number; realized: number; income: number }>();
  const book = (day: string) => {
    if (!byDay.has(day)) byDay.set(day, { value: 0, cost: 0, invested: 0, realized: 0, income: 0 });
    return byDay.get(day)!;
  };
  for (const position of result.positions) {
    const row = book(position.day);
    row.value += position.value ?? 0;
    row.cost += position.cost;
  }
  for (const flow of result.flows) {
    if (flow.kind === 'deposit' || flow.kind === 'withdrawal') book(flow.day).invested += flow.value ?? 0;
    if (flow.kind === 'income') book(flow.day).income += flow.value ?? 0;
  }
  for (const event of result.realized) book(event.time.slice(0, 10)).realized += event.pnl;
  const days = [...byDay.keys()].sort();
  let invested = 0;
  let realized = 0;
  let income = 0;
  return days.map((day) => {
    const row = byDay.get(day)!;
    invested += row.invested;
    realized += row.realized;
    income += row.income;
    return { day, value: row.value, cost: row.cost, invested, realized, income };
  });
}

describe.each(DISPLAY_CURRENCIES)('engine on the demo story (%s)', (currency) => {
  const result = results[currency];

  it('keeps value - invested = unrealized + realized + income on at least 900 fully valued days', () => {
    const incomplete = new Set(result.meta.incompleteDays);
    const complete = dailyBooks(result).filter((row) => !incomplete.has(row.day));
    expect(complete.length).toBeGreaterThanOrEqual(900);
    for (const row of complete) {
      const totalPnl = row.value - row.invested;
      const parts = row.value - row.cost + row.realized + row.income;
      const scale = Math.abs(row.value) + Math.abs(row.invested) + Math.abs(row.realized) + Math.abs(row.income);
      expect(Math.abs(totalPnl - parts), row.day).toBeLessThanOrEqual(1e-9 * Math.max(1, scale));
    }
  });

  it('marks only the unpriced token and its days incomplete', () => {
    expect(result.meta.incompleteAssets).toEqual([DEMO_UNPRICED_ASSET]);
    // MOON is held from 2026-03-01 to 2026-03-20 (swapped that evening): 19 days.
    expect(result.meta.incompleteDays).toHaveLength(19);
    expect(result.meta.incompleteDays[0]).toBe('2026-03-01');
    expect(result.meta.incompleteDays.at(-1)).toBe('2026-03-19');
  });

  it('finds the transfers the story intends', () => {
    for (const transfer of demoTransfers) {
      const auto = result.meta.autoLinks.find((link) => link.outEntryId === transfer.outEntryId);
      const review = result.meta.reviewCandidates.find((candidate) => candidate.outEntryId === transfer.outEntryId);
      if (transfer.expected === 'auto') {
        expect(auto?.inEntryIds).toEqual(transfer.inEntryIds);
        expect(review).toBeUndefined();
      } else if (transfer.expected === 'ambiguous') {
        expect(auto).toBeUndefined();
        expect(review?.inEntryIds).toEqual([...transfer.inEntryIds].sort());
      } else {
        // The confirmed bridge: a user link, so no auto link and no review entry.
        expect(auto).toBeUndefined();
        expect(review).toBeUndefined();
      }
    }
    expect(result.meta.autoLinks).toHaveLength(demoTransfers.filter((transfer) => transfer.expected === 'auto').length);
    expect(result.meta.reviewCandidates).toHaveLength(1);
  });

  it('reports no oversold account and no unbalanced internal group', () => {
    expect(result.meta.oversold).toEqual([]);
    expect(result.meta.unbalancedInternalGroups).toEqual([]);
  });

  it('ends with the quantities the story holds', () => {
    // Quantity per asset over all accounts on the last day equals the sum of all entry amounts minus nothing:
    // transfers only move coins, and every booked leftover fee is part of a withdrawal that left anyway.
    const held = new Map<string, number>();
    for (const position of result.positions.filter((row) => row.day === DEMO_END_DAY)) {
      held.set(position.assetId, (held.get(position.assetId) ?? 0) + Number(position.quantity));
    }
    const expected = new Map<string, number>();
    for (const entry of demoEntries) expected.set(entry.assetId, (expected.get(entry.assetId) ?? 0) + Number(entry.amount));
    for (const [assetId, quantity] of expected) {
      expect(held.get(assetId) ?? 0, assetId).toBeCloseTo(quantity, 8);
    }
  });
});

describe('engine on the demo story in both currencies', () => {
  it('books the same quantities in CHF and USD, only the money differs', () => {
    const quantities = (result: EngineResult) => result.positions.map((row) => `${row.day}|${row.accountId}|${row.assetId}|${row.quantity}`);
    expect(quantities(results.USD)).toEqual(quantities(results.CHF));
    const lastValue = (result: EngineResult) =>
      result.positions.filter((row) => row.day === DEMO_END_DAY).reduce((sum, row) => sum + (row.value ?? 0), 0);
    // USD value = CHF value / USD-in-CHF of the last day (latest rate).
    const usdRate = demoLatest.find((price) => price.assetId === 'USD')!.chf;
    expect(lastValue(results.USD)).toBeCloseTo(lastValue(results.CHF) / usdRate, 6);
  });
});

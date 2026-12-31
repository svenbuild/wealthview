// Range statistics against hand-computed (spreadsheet) reference values.
import { describe, expect, it } from 'vitest';
import { entry, positionsOn, prices, realizedPnl, run, sum } from './__fixtures__/builder';
import { dailyReturns, rangeReturn, type DayTotal } from './index';

// Six days: empty, deposit 1000, +10 %, deposit 550 with a loss of 50, everything withdrawn after a loss of 100, empty.
const DAYS: DayTotal[] = [
  { day: '2025-01-01', value: 0, flow: 0 },
  { day: '2025-01-02', value: 1000, flow: 1000 },
  { day: '2025-01-03', value: 1100, flow: 0 },
  { day: '2025-01-04', value: 1600, flow: 550 },
  { day: '2025-01-05', value: 0, flow: -1500 },
  { day: '2025-01-06', value: 0, flow: 0 },
];

describe('dailyReturns (Modified Dietz, flows at mid-day)', () => {
  it('matches the hand-computed values', () => {
    const returns = dailyReturns(DAYS).map((item) => item.r);
    // d1: empty day -> 0. d2: (1000 - 0 - 1000) / (0 + 500) = 0. d3: 100 / 1000 = 0.1.
    // d4: (1600 - 1100 - 550) / (1100 + 275) = -50 / 1375. d5: (0 - 1600 + 1500) / (1600 - 750) = -100 / 850. d6: empty -> 0.
    const expected = [0, 0, 0.1, -50 / 1375, -100 / 850, 0];
    returns.forEach((r, index) => expect(r).toBeCloseTo(expected[index]!, 12));
  });

  it('sorts by day and starts from an empty portfolio', () => {
    expect(dailyReturns([...DAYS].reverse()).map((item) => item.day)).toEqual(DAYS.map((item) => item.day));
  });

  it('counts a value arriving without a flow on an empty portfolio as a 0 % day', () => {
    // First entry is income, then everything is withdrawn and a reward arrives: V(d-1) = 0, F = 0, V > 0 -> r = 0.
    const returns = dailyReturns([
      { day: '2025-01-01', value: 10, flow: 0 },
      { day: '2025-01-02', value: 11, flow: 0 },
      { day: '2025-01-03', value: 0, flow: -11 },
      { day: '2025-01-04', value: 2, flow: 0 },
    ]);
    expect(returns.map((item) => item.r)).toEqual([0, 0.1, 0, 0]);
  });

  it('marks a denominator <= 0, a return below -100 % and a missing value as invalid', () => {
    const returns = dailyReturns([
      { day: '2025-01-01', value: 10, flow: 10 },
      // Deposit and a larger withdrawal: F = -30, denominator 10 - 15 = -5.
      { day: '2025-01-02', value: 0, flow: -30 },
      { day: '2025-01-03', value: 100, flow: 100 },
      // (0 - 100 - 100) / (100 + 50) = -133 %.
      { day: '2025-01-04', value: 0, flow: 100 },
      { day: '2025-01-05', value: null, flow: 0 },
      // The day after a missing value has no start value either.
      { day: '2025-01-06', value: 50, flow: 0 },
    ]);
    expect(returns.map((item) => item.r)).toEqual([0, null, 0, null, null, null]);
  });

  it('gives a full withdrawal at an unchanged price r = 0 (valid)', () => {
    // (0 - 100 + 100) / (100 - 50) = 0.
    expect(dailyReturns([
      { day: '2025-01-01', value: 100, flow: 100 },
      { day: '2025-01-02', value: 0, flow: -100 },
    ]).map((item) => item.r)).toEqual([0, 0]);
  });
});

describe('rangeReturn', () => {
  it('chains the daily returns', () => {
    // 1.1 x (1325 / 1375) x (750 / 850) - 1 = 1.06 x 15/17 - 1 = -0.0647058823529...
    expect(rangeReturn(dailyReturns(DAYS), '2025-01-01', '2025-01-06')).toBeCloseTo(-0.06470588235294117, 12);
    expect(rangeReturn(dailyReturns(DAYS), '2025-01-03', '2025-01-03')).toBeCloseTo(0.1, 12);
  });

  it('leaves an invalid day out, and is not available without a valid day', () => {
    const returns = [
      { day: '2025-01-01', r: 0.1 },
      { day: '2025-01-02', r: null },
      { day: '2025-01-03', r: 0.2 },
    ];
    expect(rangeReturn(returns, '2025-01-01', '2025-01-03')).toBeCloseTo(1.1 * 1.2 - 1, 12);
    expect(rangeReturn(returns, '2025-01-03', '2025-01-03')).toBeCloseTo(0.2, 12);
    expect(rangeReturn(returns, '2025-01-02', '2025-01-02')).toBeNull();
    expect(rangeReturn(returns, '2026-01-01', '2026-01-31')).toBeNull();
  });
});

describe('invalid return days from the engine', () => {
  it('a deposit and a larger withdrawal on one day mark that day invalid; the range leaves it out', () => {
    // d1: deposit 0.001 BTC at 10'000 -> V = 10, F = 10.
    // d2: price 30'000; deposit 0.01 BTC (+300) and withdraw 0.011 BTC (-330): F = -30, V = 0, denominator 10 - 15 < 0.
    // d3: deposit 0.01 BTC, valued at the day-end price 27'000: V = 270, F = 270, r = 0.
    // d4: price 24'000: V = 240, loss of 30 -> r = -30 / 270.
    const result = run(
      [
        entry({ id: 'e1', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'BTC', amount: '0.001' }),
        entry({ id: 'e2', account: 'A', time: '2025-01-02T08:00:00Z', kind: 'deposit', asset: 'BTC', amount: '0.01' }),
        entry({ id: 'e3', account: 'A', time: '2025-01-02T16:00:00Z', kind: 'withdrawal', asset: 'BTC', amount: '-0.011' }),
        entry({ id: 'e4', account: 'A', time: '2025-01-03', kind: 'deposit', asset: 'BTC', amount: '0.01' }),
      ],
      { today: '2025-01-04', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 30_000, '2025-01-03': 27_000, '2025-01-04': 24_000 } }) },
    );
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-02']);
    const totals = ['2025-01-01', '2025-01-02', '2025-01-03', '2025-01-04'].map((day) => ({
      day,
      value: result.positions.filter((row) => row.day === day).reduce((sum, row) => sum + row.value!, 0),
      flow: result.flows.filter((row) => row.day === day).reduce((sum, row) => sum + row.value!, 0),
    }));
    const returns = dailyReturns(totals);
    expect(returns.map((item) => item.r)).toEqual([0, null, 0, expect.closeTo(-30 / 270, 12)]);
    expect(rangeReturn(returns, '2025-01-01', '2025-01-04')).toBeCloseTo(-30 / 270, 12);
    expect(rangeReturn(returns, '2025-01-03', '2025-01-04')).toBeCloseTo(-30 / 270, 12);
  });

  it('a full withdrawal at an unchanged price is a valid 0 % day', () => {
    const result = run(
      [
        entry({ id: 'e1', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'BTC', amount: '1' }),
        entry({ id: 'e2', account: 'A', time: '2025-01-02', kind: 'withdrawal', asset: 'BTC', amount: '-1' }),
      ],
      { today: '2025-01-03', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 10_000 } }) },
    );
    expect(result.meta.invalidReturnDays).toEqual([]);
    // Day 2 has no position rows any more (zero quantity) and a flow of -10'000.
    expect(result.positions.map((row) => row.day)).toEqual(['2025-01-01']);
    expect(result.flows.map((row) => row.value)).toEqual([10_000, -10_000]);
  });
});

it('takes a split for what it is: more shares, the same cost, no gain and no money in', () => {
  const result = run(
    [entry({ id: 'in', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'TOKEN', amount: '2', quoteChf: 200 }), entry({ id: 'split', account: 'A', time: '2025-01-03T00:00:00.000Z', kind: 'adjustment', asset: 'TOKEN', amount: '18', quoteChf: 0 })],
    { today: '2025-01-04', prices: prices({ TOKEN: { '2025-01-01': 100, '2025-01-02': 110, '2025-01-03': 11, '2025-01-04': 11 } }) },
  );
  expect(['2025-01-02', '2025-01-03'].map((day) => positionsOn(result, day)['A|TOKEN'])).toMatchObject([{ value: 220, cost: 200 }, { quantity: '20', value: 220, cost: 200 }]);
  expect(realizedPnl(result)).toBe(0);
  expect(sum(result.flows.map((flow) => Number(flow.value ?? 0)))).toBe(200);
});

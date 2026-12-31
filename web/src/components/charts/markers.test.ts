import { afterEach, describe, expect, it } from 'vitest';
import { setAmountsHidden } from '../privacy';
import { BUCKET_WIDTH, groupTrades, markSize, type Trade } from './markers';
import { tradeText } from './TimeChart';
import { logSplits, logTop } from './uplot';

const DAY = 86400;
/** Position of a day on a time axis of `width` pixels that holds `days` days from day 0. */
const axis = (width: number, days: number) => (x: number) => (x / DAY / (days - 1)) * width;
const buy = (day: number, quantity: number, price: number): Trade => ({ x: day * DAY, side: 'buy', quantity, price });

afterEach(() => setAmountsHidden(false));

describe('trade marks', () => {
  it('groups 1500 daily buys into one mark per slice of the axis and keeps every trade', () => {
    const trades = Array.from({ length: 1500 }, (_, day) => buy(day, 0.001, 50_000));
    const groups = groupTrades(trades, axis(300, 1500));
    expect(groups.length).toBeLessThanOrEqual(Math.ceil(300 / BUCKET_WIDTH) + 1);
    expect(groups.reduce((sum, group) => sum + group.count, 0)).toBe(1500);
    expect(groups.every((group) => group.side === 'buy')).toBe(true);
    // Only the last day, right on the plot's edge, starts a slice of its own.
    expect(groups.filter((group) => group.count === 1)).toHaveLength(1);
  });

  it('keeps a lone sell among many buys as its own mark, drawn after the buys', () => {
    const trades: Trade[] = [...Array.from({ length: 400 }, (_, day) => buy(day, 0.01, 100)), { x: 200 * DAY, side: 'sell', quantity: 0.5, price: 120 }];
    const groups = groupTrades(trades, axis(300, 400));
    const sells = groups.filter((group) => group.side === 'sell');
    expect(sells).toEqual([expect.objectContaining({ count: 1, quantity: 0.5, price: 120, x: 200 * DAY })]);
    expect(groups.at(-1)!.side).toBe('sell');
  });

  it('places a group at the quantity-weighted price and day', () => {
    const [group] = groupTrades([buy(10, 1, 100), buy(11, 3, 200)], axis(300, 1000));
    expect(group).toMatchObject({ count: 2, quantity: 4, price: 175 });
    expect(group!.x).toBeCloseTo(10.75 * DAY);
    // Without quantities every trade weighs the same.
    expect(groupTrades([buy(10, 0, 100), buy(11, 0, 200)], axis(300, 1000))[0]!.price).toBe(150);
  });

  it('groups again for another width: a wider chart has more, smaller groups', () => {
    const trades = Array.from({ length: 365 }, (_, day) => buy(day, 0.001, 100));
    const narrow = groupTrades(trades, axis(300, 365));
    const wide = groupTrades(trades, axis(1200, 365));
    expect(wide.length).toBeGreaterThan(narrow.length * 3);
  });

  it('leaves few trades far apart each on their own', () => {
    const groups = groupTrades([buy(0, 1, 100), buy(100, 1, 110), buy(200, 1, 120)], axis(300, 365));
    expect(groups.map((group) => group.count)).toEqual([1, 1, 1]);
  });

  it('draws a group a little larger than one trade, within a small range', () => {
    const single = { side: 'buy' as const, bucket: 0, count: 1, quantity: 5, price: 1, x: 0 };
    expect(markSize(single, 2, 4)).toBe(4);
    expect(markSize({ ...single, count: 3, quantity: 0 }, 2, 4)).toBeCloseTo(5.32);
    expect(markSize({ ...single, count: 3, quantity: 2 }, 2, 4)).toBeCloseTo(6.68);
  });

  it('describes a trade and a group, with the quantity hidden in privacy mode', () => {
    const one = { side: 'sell' as const, bucket: 0, count: 1, quantity: 0.5, price: 61420, x: 0 };
    expect(tradeText(one, 'BTC', 'CHF')).toBe("Sell 0.5 BTC, about 61'420.00");
    const group = { ...one, side: 'buy' as const, count: 12, quantity: 0.0214 };
    expect(tradeText(group, 'BTC', 'CHF')).toBe("12 buys, 0.0214 BTC, about 61'420.00");
    // A dust trade does not read 0.
    expect(tradeText({ ...one, quantity: 0.000000001 }, 'ETH', 'CHF')).toBe("Sell 0.000000001 ETH, about 61'420.00");
    setAmountsHidden(true);
    expect(tradeText(group, 'BTC', 'CHF')).toBe('12 buys, •••••• BTC, about ••••••');
    expect(tradeText({ ...one, quantity: 0.000000001 }, 'ETH', 'CHF')).toBe('Sell •••••• ETH, about ••••••');
  });
});

describe('log axis top', () => {
  it('rises to the next label when it is close, so the highest line runs under a label', () => {
    expect(logTop(8040, 18700, 4)).toBe(20000);
  });

  it('rises only to a value the axis then labels', () => {
    for (const [bottom, top] of [[10000, 14500], [8040, 18700], [100, 260], [52000, 58000]] as const) {
      const raised = logTop(bottom, top, 4);
      expect(raised === top || logSplits(bottom, raised, 4).at(-1) === raised).toBe(true);
    }
  });

  it('stays when the next label is far away', () => {
    expect(logTop(8040, 15900, 4)).toBe(15900);
    expect(logTop(1000, 300_000, 4)).toBe(300_000);
  });
});

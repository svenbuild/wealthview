import { describe, expect, it } from 'vitest';
import { dailyReturns, rangeReturn } from '../../engine/returns';
import type { Asset, DailyFlow, DailyPosition } from '@wealthview/shared';
import { memoryDb } from '../../db/testing';
import { insertMissingAssets } from '../../db/repo/assets';
import { EMPTY_META, writeEngineResults } from '../../db/repo/derived';
import { upsertDailyPrices, upsertLatestPrices } from '../../db/repo/prices';
import { gainInRange, loadPortfolio, MONEY_DECIMALS, pctOfMoneyIn, series, unpricedText, type Portfolio } from './portfolio';

/** The parts of a portfolio the range figures read: values and external flows per day. */
function portfolio(days: { day: string; value: number; flow: number }[], flows: Partial<DailyFlow>[] = []): Portfolio {
  const values = new Map(days.map((total) => [total.day, total.value]));
  return { totals: days, flows, valueOn: (day: string) => values.get(day) ?? 0 } as unknown as Portfolio;
}

describe('positions of one asset', () => {
  const position = (day: string, accountId: string, assetId: string, quantity: string, value: number | null, cost: number): DailyPosition => ({ currency: 'CHF', day, accountId, assetId, quantity, value, cost });
  /** Computed up to 5 January; nothing held on the 3rd, BTC in both accounts, MOON without a price, ETH sold on the 2nd. */
  const rows = [
    position('2026-01-01', 'a', 'BTC', '0.1', 10, 0.1),
    position('2026-01-01', 'a', 'ETH', '3', 30, 25),
    position('2026-01-01', 'b', 'BTC', '0.2', 20, 0.2),
    position('2026-01-02', 'b', 'BTC', '0.2', 21, 0.2),
    position('2026-01-04', 'a', 'BTC', '0.7', 77, 0.3),
    position('2026-01-04', 'b', 'MOON', '5', null, 0),
    position('2026-01-05', 'a', 'BTC', '0.7', 78, 0.3),
    position('2026-01-05', 'b', 'BTC', '0.1', 11, 0.6),
    position('2026-01-05', 'b', 'MOON', '5', null, 0),
  ];
  const days = ['2025-12-31', '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08'];
  const assets = ['BTC', 'ETH', 'MOON', 'NOPE'];

  function stored(positions: DailyPosition[]) {
    const db = memoryDb();
    insertMissingAssets(db, assets.slice(0, 3).map((id) => ({ id, symbol: id, name: id, kind: 'crypto', decimals: 8 })));
    db.exec(`INSERT INTO source (id, kind, name, config_json, enabled, sync_interval_min, created_at) VALUES ('s', 'kraken', 'S', '{}', 1, 60, '2026-01-01T00:00:00.000Z');
      INSERT INTO account (id, source_id, external_id, name, type) VALUES ('a', 's', 'a', 'A', 'exchange'), ('b', 's', 'b', 'B', 'exchange')`);
    upsertDailyPrices(db, [{ assetId: 'BTC', day: '2026-01-05', chf: 110, provider: 'test' }]);
    upsertLatestPrices(db, [{ assetId: 'BTC', chf: 130, time: '2026-01-07T09:00:00.000Z', provider: 'test' }]);
    if (positions.length > 0) writeEngineResults(db, [{ currency: 'CHF', positions, realized: [], flows: [], meta: EMPTY_META }], '2026-01-05');
    return db;
  }

  it('are the rows of all positions, in the same order: on stored, empty, carried and future days and today', () => {
    // Today after the last recompute, the day of the recompute, and a day the results already reach beyond.
    for (const today of ['2026-01-07', '2026-01-05', '2026-01-04']) {
      const db = stored(rows);
      const load = () => loadPortfolio(db, 'CHF', new Date(`${today}T10:00:00Z`));
      const all = load();
      const single = load();
      for (const day of days) {
        for (const assetId of assets) {
          const expected = all.positionsOn(day).filter((row) => row.assetId === assetId);
          expect(JSON.stringify(single.positionsOf(assetId, day)), `${today} ${day} ${assetId}`).toBe(JSON.stringify(expected));
          // Also when all rows of the day are there already.
          expect(all.positionsOf(assetId, day)).toEqual(expected);
        }
      }
      // Asking for one asset leaves nothing half made behind.
      for (const day of days) expect(single.positionsOn(day)).toEqual(all.positionsOn(day));
      db.close();
    }
  });

  it('take the last price on days after the recompute and the latest one today', () => {
    const p = loadPortfolio(stored(rows), 'CHF', new Date('2026-01-07T10:00:00Z'));
    expect(p.positionsOf('BTC', '2026-01-05').map((row) => row.value)).toEqual([78, 11]);
    expect(p.positionsOf('BTC', '2026-01-06').map((row) => row.value)).toEqual([0.7 * 110, 0.1 * 110]);
    expect(p.positionsOf('BTC', '2026-01-07').map((row) => row.value)).toEqual([0.7 * 130, 0.1 * 130]);
    expect(p.positionsOf('MOON', '2026-01-07')).toMatchObject([{ day: '2026-01-07', quantity: '5', value: null }]);
  });

  it('are empty before the first recompute', () => {
    const p = loadPortfolio(stored([]), 'CHF', new Date('2026-01-07T10:00:00Z'));
    for (const day of days) expect(p.positionsOf('BTC', day)).toEqual([]);
  });
});

describe('unpriced warning', () => {
  const asset = (autoPrice: Asset['autoPrice'], priceRef: Asset['priceRef'] = null): Asset => ({ id: 'ABC', symbol: 'ABC', name: 'Abc', kind: 'crypto', decimals: 8, priceRef, autoPrice, hidden: false });
  const nothing = { ref: null, note: 'No exchange lists ABC. Map it in Settings.', resolvedAt: '2026-11-22T00:00:00.000Z', withCoingecko: false, heldOn: [], settled: true };

  it('says why the server found no source, or that a found source has not delivered yet', () => {
    expect(unpricedText('ABC', asset(nothing), false)).toBe('ABC (Abc) has no price source: No exchange lists ABC. Map it in Settings.');
    expect(unpricedText('ABC', asset(null), false)).toBe('ABC (Abc) has no price source. Map it in Settings.');
    const found = { ...nothing, ref: { markets: [{ venue: 'kraken' as const, symbol: 'ABCUSD', quote: 'USD' }] }, note: null };
    expect(unpricedText('ABC', asset(found), false)).toBe('ABC (Abc) has no price yet; the next price refresh asks its source again.');
  });

  it('says that a CoinGecko mapping needs a key, and only while there is none', () => {
    const mapped = asset(null, { coingeckoId: 'abc-coin' });
    expect(unpricedText('ABC', mapped, false)).toBe(
      'ABC (Abc) has no price. It is mapped to CoinGecko abc-coin, but no CoinGecko key is set, so nothing prices it. Enter a free key in Settings, or remove the mapping.',
    );
    expect(unpricedText('ABC', mapped, true)).toBe('ABC (Abc) has no price yet; the next price refresh asks its source again.');
  });
});

describe('percent of the money put in over a range', () => {
  // 100 in, halved, then 1000 more in, which gains 10 %: the time-weighted return is negative, the money gained positive.
  const p = portfolio([
    { day: '2026-01-01', value: 100, flow: 100 },
    { day: '2026-01-02', value: 50, flow: 0 },
    { day: '2026-01-03', value: 1050, flow: 1000 },
    { day: '2026-01-04', value: 1155, flow: 0 },
  ]);
  const all = { from: '2026-01-01', to: '2026-01-04' };
  /** Days from 1 January 2026 with value and flow. */
  const daily = (rows: [value: number, flow: number][]) => portfolio(rows.map(([value, flow], index) => ({ day: `2026-01-${String(index + 1).padStart(2, '0')}`, value, flow })));
  const whole = (days: number) => ({ from: '2026-01-01', to: `2026-01-${String(days).padStart(2, '0')}` });

  it('has the sign of the gain where the time-weighted return has not', () => {
    expect(gainInRange(p, all)).toBeCloseTo(55);
    expect(rangeReturn(dailyReturns(p.totals), all.from, all.to)).toBeLessThan(0);
    expect(pctOfMoneyIn(p, all)).toBeCloseTo(55 / 1100);
  });

  it('starts with the value before the range', () => {
    // 100 at the start, then 1000 in.
    expect(pctOfMoneyIn(p, { from: '2026-01-02', to: '2026-01-04' })).toBeCloseTo(55 / (100 + 1000));
  });

  it('counts money paid in on the first day and on the last day in full', () => {
    expect(pctOfMoneyIn(daily([[1000, 1000], [1100, 0], [1150, 0], [1200, 0]]), whole(4))).toBeCloseTo(0.2);
    // A Modified Dietz capital would weight the late 1000 by 0.5 / 4: -800 % instead of -100 %.
    expect(pctOfMoneyIn(daily([[0, 0], [0, 0], [0, 0], [900, 1000]]), whole(4))).toBeCloseTo(-0.1);
    expect(pctOfMoneyIn(daily([[0, 0], [0, 0], [0, 0], [0, 1000]]), whole(4))).toBeCloseTo(-1);
  });

  it('counts money paid in and taken out again once', () => {
    // 1000 in, 1200 out, then empty days: +20 %, whatever comes after.
    expect(pctOfMoneyIn(daily([[1000, 1000], [1200, 0], [0, -1200], [0, 0]]), whole(4))).toBeCloseTo(0.2);
    // 1000 in, grown to 3000, 2000 taken out: the net inflow is negative, the gain 2000 on 1000.
    expect(pctOfMoneyIn(daily([[1000, 1000], [3000, 0], [1000, -2000]]), whole(3))).toBeCloseTo(2);
  });

  it('counts the deposits of a day before its withdrawals', () => {
    // 1000 in and 1200 out on the same day: the day nets to -200, but 1000 was in it.
    const flows = [
      { day: '2026-01-01', kind: 'deposit' as const, value: 1000 },
      { day: '2026-01-01', kind: 'withdrawal' as const, value: -1200 },
    ];
    expect(pctOfMoneyIn(portfolio([{ day: '2026-01-01', value: 0, flow: -200 }], flows), whole(1))).toBeCloseTo(0.2);
  });

  it('keeps the start value when the range only takes money out', () => {
    // 1000 at the start, 500 out, 600 at the end: 100 gained on 1000.
    expect(pctOfMoneyIn(daily([[1000, 1000], [500, -500], [600, 0]]), { from: '2026-01-02', to: '2026-01-03' })).toBeCloseTo(0.1);
  });

  it('is null when no money was in it', () => {
    expect(pctOfMoneyIn(daily([[0, -500], [0, 0]]), whole(2))).toBeNull();
    // A reward on an empty portfolio is gained without money put in.
    expect(pctOfMoneyIn(daily([[0, 0], [50, 0]]), whole(2))).toBeNull();
    expect(pctOfMoneyIn(portfolio([]), whole(2))).toBeNull();
  });

  it('never shows a loss above 100 % for a portfolio without debt', () => {
    let seed = 7;
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    for (let run = 0; run < 500; run++) {
      let value = 0;
      const rows: [number, number][] = [];
      for (let day = 0; day < 20; day++) {
        const deposit = random() < 0.3 ? Math.round(random() * 1000) : 0;
        const withdrawal = random() < 0.2 ? -Math.round(random() * value) : 0;
        value = Math.max(0, (value + deposit + withdrawal) * (0.5 + random()));
        rows.push([value, deposit + withdrawal]);
      }
      const from = `2026-01-${String(1 + Math.floor(random() * 20)).padStart(2, '0')}`;
      const pct = pctOfMoneyIn(daily(rows), { from, to: '2026-01-20' });
      if (pct !== null) expect(pct).toBeGreaterThanOrEqual(-1 - 1e-12);
    }
  });
});

describe('chart series', () => {
  const values = (input: (number | null)[], shown?: number) => series(['a'], [{ key: 'k', label: 'K', values: input }], shown).series[0]!.values;

  it('cuts money to eight decimals and returns to ten, and leaves prices and quantities alone', () => {
    expect(values([49971.3153238111, 0.1 + 0.2, null, 0, -12.5], MONEY_DECIMALS)).toEqual([49971.31532381, 0.3, null, 0, -12.5]);
    expect(values([0.123456789012345, -0.004037705759415], 4)).toEqual([0.123456789, -0.0040377058]);
    expect(values([0.0000123456789012, 1234.56789012345])).toEqual([0.0000123456789012, 1234.56789012345]);
  });

  it('keeps every digit of a value in the middle between two shown figures, so it shows the same figure however the page rounds', () => {
    // 10.004999996 shows as 10.00; cut to eight decimals it would be 10.005 and show as 10.01.
    expect(values([10.004999996], MONEY_DECIMALS)).toEqual([10.004999996]);
    expect(values([0.12344999999], 4)).toEqual([0.12344999999]);
    // The page formats with toFixed, which reads the exact binary value: 45678.905 is stored a little below.
    expect(values([45678.90500000058, -1.995], MONEY_DECIMALS)).toEqual([45678.90500000058, -1.995]);
    // Hundreds of billions: a double has no eight decimals left there, the value stays what it is.
    expect(values([100000000000.10501], MONEY_DECIMALS)[0]!.toFixed(2)).toBe((100000000000.10501).toFixed(2));
    // Around every kind of edge, money as the page shows it (two decimals) and returns (percent with two decimals).
    for (const base of [0.005, 1.995, 10.005, 123.455, 45678.905, 99.995, 1234567.125]) {
      for (const sign of [1, -1]) {
        for (const off of [0, 1e-12, 4e-9, 6e-9, 1e-8, 5e-7, 2e-6]) {
          for (const value of [sign * (base + off), sign * (base - off)]) {
            expect(values([value], MONEY_DECIMALS)[0]!.toFixed(2), String(value)).toBe(value.toFixed(2));
            const ratio = value / 100;
            expect((values([ratio], 4)[0]! * 100).toFixed(2), String(ratio)).toBe((ratio * 100).toFixed(2));
          }
        }
      }
    }
  });
});

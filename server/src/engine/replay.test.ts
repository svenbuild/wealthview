// Hand-computed fixtures for the cost basis and the bookings of DESIGN.md 2.5 (moving average, pooled per asset).
// All money in CHF unless the test runs in USD. Entries without a time of day are at 12:00 UTC.
import Big from 'big.js';
import { describe, expect, it } from 'vitest';
import { TRANSIT_ACCOUNT_ID, type PriceDaily } from '@wealthview/shared';
import { pricesInCurrency } from '../prices/index';
import { ACCOUNTS, entry, positionsOn, prices, realizedPnl, run, sum, type EntrySpec } from './__fixtures__/builder';
import type { Ledger } from './costBasis';

/** A trade group: legs share the group id; ids are `<group>-<n>`. */
function trade(group: string, account: string, time: string, legs: [EntrySpec['kind'], string, string][], extra: Partial<EntrySpec> = {}) {
  return legs.map(([kind, asset, amount], index) => entry({ id: `${group}-${index}`, group, account, time, kind, asset, amount, ...extra }));
}

const deposit = (id: string, account: string, time: string, asset: string, amount: string) =>
  entry({ id, account, time, kind: 'deposit', asset, amount });

describe('moving average cost', () => {
  // Day 1: deposit 30'000 CHF, buy 1 BTC for 10'000. Day 2: buy 1 BTC for 20'000.
  // Day 3: sell 0.5 BTC at 30'000 for 15'000 CHF with a 30 CHF fee.
  const entries = [
    deposit('d1', 'A', '2025-01-01T08:00:00Z', 'CHF', '30000'),
    ...trade('b1', 'A', '2025-01-01', [['trade', 'CHF', '-10000'], ['trade', 'BTC', '1']]),
    ...trade('b2', 'A', '2025-01-02', [['trade', 'CHF', '-20000'], ['trade', 'BTC', '1']]),
    ...trade('s1', 'A', '2025-01-03', [['trade', 'BTC', '-0.5'], ['trade', 'CHF', '15000'], ['fee', 'CHF', '-30']]),
  ];
  const result = run(entries, {
    today: '2025-01-03',
    prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 20_000, '2025-01-03': 30_000 } }),
  });

  it('buy 1 BTC at 10k and 1 at 20k gives an average of 15k', () => {
    // Pool: 2 BTC, cost 10'000 + 20'000 = 30'000, average 15'000. The CHF pool is empty after the second buy.
    expect(positionsOn(result, '2025-01-02')).toEqual({ 'A|BTC': { quantity: '2', value: 40_000, cost: 30_000 } });
  });

  it('sell 0.5 at 30k with a 30 CHF fee realizes 7,470', () => {
    // Received CHF first (X = 15'000, the fiat leg). Given BTC: proceeds X - F = 14'970, cost 0.5 x 15'000 = 7'500.
    // Fee leg: 30 CHF disposed with proceeds 30 at cost 30 -> 0.
    expect(result.realized.map(({ assetId, quantity, proceeds, cost, pnl }) => ({ assetId, quantity, proceeds, cost, pnl }))).toEqual([
      { assetId: 'CHF', quantity: '10000', proceeds: 10_000, cost: 10_000, pnl: 0 },
      { assetId: 'CHF', quantity: '20000', proceeds: 20_000, cost: 20_000, pnl: 0 },
      { assetId: 'BTC', quantity: '0.5', proceeds: 14_970, cost: 7_500, pnl: 7_470 },
      { assetId: 'CHF', quantity: '30', proceeds: 30, cost: 30, pnl: 0 },
    ]);
    expect(realizedPnl(result)).toBe(7_470);
    // Left: 1.5 BTC at 15'000 average, 14'970 CHF.
    expect(positionsOn(result, '2025-01-03')).toEqual({
      'A|BTC': { quantity: '1.5', value: 45_000, cost: 22_500 },
      'A|CHF': { quantity: '14970', value: 14_970, cost: 14_970 },
    });
    expect(result.flows.filter((flow) => flow.kind === 'fee_trade').map((flow) => flow.value)).toEqual([30]);
  });

  it('the same sell into an empty CHF pool does not flag oversold (received legs first)', () => {
    expect(result.meta.oversold).toEqual([]);
  });

  it('two accounts buying at 10k and 20k each hold cost = quantity x pooled average', () => {
    const twoAccounts = run(
      [
        deposit('d1', 'A', '2025-01-01T08:00:00Z', 'CHF', '10000'),
        deposit('d2', 'B', '2025-01-02T08:00:00Z', 'CHF', '20000'),
        ...trade('b1', 'A', '2025-01-01', [['trade', 'CHF', '-10000'], ['trade', 'BTC', '1']]),
        ...trade('b2', 'B', '2025-01-02', [['trade', 'CHF', '-20000'], ['trade', 'BTC', '1']]),
      ],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 20_000 } }) },
    );
    // Pool 2 BTC at 30'000: each account's 1 BTC carries 15'000, not its own purchase price.
    expect(positionsOn(twoAccounts, '2025-01-02')).toEqual({
      'A|BTC': { quantity: '1', value: 20_000, cost: 15_000 },
      'B|BTC': { quantity: '1', value: 20_000, cost: 15_000 },
    });
  });
});

describe('fees in trade groups', () => {
  it('a buy with a CHF fee capitalizes the fee once', () => {
    // Buy 1 BTC for 10'000 CHF plus a 25 CHF fee. X = 10'000 (fiat leg), F = 25, received crypto: cost X + F = 10'025.
    // The CHF legs leave at their cost (pnl 0); fees paid = 25 once, never subtracted again.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01T08:00:00Z', 'CHF', '10025'),
        ...trade('b1', 'A', '2025-01-01', [['trade', 'CHF', '-10000'], ['trade', 'BTC', '1'], ['fee', 'CHF', '-25']]),
      ],
      { today: '2025-01-01', prices: prices({ BTC: { '2025-01-01': 10_000 } }) },
    );
    expect(positionsOn(result, '2025-01-01')).toEqual({ 'A|BTC': { quantity: '1', value: 10_000, cost: 10_025 } });
    expect(realizedPnl(result)).toBe(0);
    expect(result.flows.filter((flow) => flow.kind.startsWith('fee'))).toMatchObject([{ kind: 'fee_trade', quantity: '25', value: 25 }]);
  });

  it('a swap BTC -> ETH with the fee in ETH realizes on BTC and on the fee', () => {
    // Day 1: deposit 1 BTC at 10'000 and 1 ETH at 1'000. Day 2 (BTC 20'000, ETH 2'000): give 0.1 BTC, get 1 ETH,
    // fee 0.01 ETH. X = given side 0.1 x 20'000 = 2'000 (no fiat leg); F = 0.01 x 2'000 = 20.
    // Received ETH first: cost X + F = 2'020 -> ETH pool 2 ETH at 3'020 (average 1'510).
    // Given BTC: proceeds 2'000, cost 0.1 x 10'000 = 1'000 -> +1'000. Fee: proceeds 20, cost 0.01 x 1'510 = 15.10 -> +4.90.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01', 'BTC', '1'),
        deposit('d2', 'A', '2025-01-01', 'ETH', '1'),
        ...trade('x1', 'A', '2025-01-02', [['trade', 'BTC', '-0.1'], ['trade', 'ETH', '1'], ['fee', 'ETH', '-0.01']]),
      ],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 20_000 }, ETH: { '2025-01-01': 1_000, '2025-01-02': 2_000 } }) },
    );
    const rows = result.realized.map(({ assetId, proceeds, cost, pnl }) => ({ assetId, proceeds, cost, pnl }));
    expect(rows).toEqual([
      { assetId: 'BTC', proceeds: 2_000, cost: 1_000, pnl: 1_000 },
      { assetId: 'ETH', proceeds: 20, cost: expect.closeTo(15.1, 9), pnl: expect.closeTo(4.9, 9) },
    ]);
    const end = positionsOn(result, '2025-01-02');
    expect(end['A|ETH']).toEqual({ quantity: '1.99', value: 3_980, cost: expect.closeTo(3_004.9, 9) });
    expect(end['A|BTC']).toEqual({ quantity: '0.9', value: 18_000, cost: 9_000 });
  });

  it('a trade with two received legs splits the cost by value share', () => {
    // Pay 3'300 CHF for 1 ETH (worth 2'000) and 0.1 BTC (worth 1'000): X = 3'300 (fiat side), shares 2/3 and 1/3.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01T08:00:00Z', 'CHF', '3300'),
        ...trade('b1', 'A', '2025-01-01', [['trade', 'CHF', '-3300'], ['trade', 'ETH', '1'], ['trade', 'BTC', '0.1']]),
      ],
      { today: '2025-01-01', prices: prices({ BTC: { '2025-01-01': 10_000 }, ETH: { '2025-01-01': 2_000 } }) },
    );
    expect(positionsOn(result, '2025-01-01')).toEqual({
      'A|ETH': { quantity: '1', value: 2_000, cost: 2_200 },
      'A|BTC': { quantity: '0.1', value: 1_000, cost: 1_100 },
    });
  });

  it('uses the override, then quoteChf, before any leg value', () => {
    // Market says 10'000 per BTC; the source quoted 9'000 CHF, the user overrode with 9'500: cost 9'500, CHF leg pnl 0.
    const legs = (extra: Partial<EntrySpec>) =>
      run([deposit('d1', 'A', '2025-01-01T08:00:00Z', 'EUR', '10000'), ...trade('b1', 'A', '2025-01-01', [['trade', 'EUR', '-10000'], ['trade', 'BTC', '1']], extra)], {
        today: '2025-01-01',
        prices: prices({ BTC: { '2025-01-01': 10_000 }, EUR: { '2025-01-01': 0.95 } }),
      });
    // EUR leg: 10'000 x 0.95 = 9'500.
    expect(positionsOn(legs({}), '2025-01-01')['A|BTC']!.cost).toBe(9_500);
    expect(positionsOn(legs({ quoteChf: 9_000 }), '2025-01-01')['A|BTC']!.cost).toBe(9_000);
    expect(positionsOn(legs({ quoteChf: 9_000, override: 9_200 }), '2025-01-01')['A|BTC']!.cost).toBe(9_200);
  });
});

describe('unpriced and unvalued trades', () => {
  it('a trade from an unpriced token into ETH is valued from the ETH side', () => {
    // Airdrop of 100 TOKEN (no price): income value unknown, cost 0, day incomplete.
    // Day 2: swap 100 TOKEN for 1 ETH at 2'000: given side unpriced -> X = received side 2'000.
    // ETH cost 2'000; TOKEN proceeds 2'000 at cost 0 -> realized 2'000.
    const result = run(
      [
        entry({ id: 'i1', account: 'W', time: '2025-01-01', kind: 'income', asset: 'TOKEN', amount: '100' }),
        ...trade('x1', 'W', '2025-01-02', [['trade', 'TOKEN', '-100'], ['trade', 'ETH', '1']]),
      ],
      { today: '2025-01-02', prices: prices({ ETH: { '2025-01-01': 2_000, '2025-01-02': 2_000 } }) },
    );
    expect(positionsOn(result, '2025-01-01')).toEqual({ 'W|TOKEN': { quantity: '100', value: null, cost: 0 } });
    expect(positionsOn(result, '2025-01-02')).toEqual({ 'W|ETH': { quantity: '1', value: 2_000, cost: 2_000 } });
    expect(result.realized).toMatchObject([{ assetId: 'TOKEN', proceeds: 2_000, cost: 0, pnl: 2_000 }]);
    expect(result.flows).toMatchObject([{ kind: 'income', assetId: 'TOKEN', value: null }]);
    expect(result.meta.incompleteDays).toEqual(['2025-01-01']);
    expect(result.meta.incompleteAssets).toEqual(['TOKEN']);
  });

  it('a trade no side of which can be valued books the quantities, carries the cost and is marked incomplete', () => {
    // Buy 100 TOKEN for 500 CHF (fiat side), then swap them for 10 SOL; neither TOKEN nor SOL has a price.
    // SOL takes over TOKEN's cost 500, no realized P/L; both assets and the swap day are incomplete.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01T08:00:00Z', 'CHF', '500'),
        ...trade('b1', 'A', '2025-01-01', [['trade', 'CHF', '-500'], ['trade', 'TOKEN', '100']]),
        ...trade('x1', 'A', '2025-01-02', [['trade', 'TOKEN', '-100'], ['trade', 'SOL', '10']]),
      ],
      { today: '2025-01-03' },
    );
    expect(positionsOn(result, '2025-01-03')).toEqual({ 'A|SOL': { quantity: '10', value: null, cost: 500 } });
    expect(realizedPnl(result)).toBe(0);
    expect(result.meta.incompleteAssets).toEqual(['SOL', 'TOKEN']);
    expect(result.meta.incompleteDays).toEqual(['2025-01-01', '2025-01-02', '2025-01-03']);
  });
});

describe('oversold accounts', () => {
  it('A holds 1 BTC, B holds 2, A sells 2: only 1 BTC of pool cost is used, A is flagged, B untouched', () => {
    // Pool: 3 BTC at 10'000 = 30'000. A sells 2 BTC for 24'000 CHF: only A's 1 BTC leaves the pool (cost 10'000),
    // the excess 1 BTC has cost 0, so realized = 24'000 - 10'000 = 14'000.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01', 'BTC', '1'),
        deposit('d2', 'B', '2025-01-01', 'BTC', '2'),
        ...trade('s1', 'A', '2025-01-02', [['trade', 'BTC', '-2'], ['trade', 'CHF', '24000']]),
      ],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 12_000 } }) },
    );
    expect(result.realized.find((row) => row.assetId === 'BTC')).toMatchObject({ quantity: '2', proceeds: 24_000, cost: 10_000, pnl: 14_000 });
    expect(positionsOn(result, '2025-01-02')).toEqual({
      'B|BTC': { quantity: '2', value: 24_000, cost: 20_000 },
      'A|CHF': { quantity: '24000', value: 24_000, cost: 24_000 },
    });
    expect(result.meta.oversold).toEqual([
      { accountId: 'A', assetId: 'BTC', quantity: '1', firstTime: '2025-01-02T12:00:00.000Z', firstEntryId: 's1-0' },
    ]);
  });
});

describe('external flows, income, fees and internal moves', () => {
  it('deposit then withdrawal after a price rise realizes the gain (PLAN worked check)', () => {
    // Deposit 1 BTC at 10'000, withdraw it at 20'000: realized +10'000, invested 10'000 - 20'000 = -10'000,
    // value 0, total P/L = 0 - (-10'000) = +10'000 = realized.
    const result = run(
      [deposit('d1', 'A', '2025-01-01', 'BTC', '1'), entry({ id: 'w1', account: 'A', time: '2025-01-02', kind: 'withdrawal', asset: 'BTC', amount: '-1' })],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 20_000 } }) },
    );
    expect(result.realized).toMatchObject([{ proceeds: 20_000, cost: 10_000, pnl: 10_000 }]);
    expect(result.flows.map((flow) => [flow.kind, flow.value])).toEqual([
      ['deposit', 10_000],
      ['withdrawal', -20_000],
    ]);
  });

  it('a network fee realizes its cost as a loss and appears once in fees', () => {
    // Wallet holds 1 BTC bought at 10'000. Day 2 (20'000): network fee 0.001 BTC -> proceeds 0, cost 10 -> -10;
    // fees paid = 0.001 x 20'000 = 20, one flow of kind fee_network.
    const result = run(
      [deposit('d1', 'W', '2025-01-01', 'BTC', '1'), entry({ id: 'f1', account: 'W', time: '2025-01-02', kind: 'fee', asset: 'BTC', amount: '-0.001' })],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 20_000 } }) },
    );
    expect(result.realized).toMatchObject([{ proceeds: 0, cost: 10, pnl: -10 }]);
    expect(result.flows.filter((flow) => flow.kind.startsWith('fee'))).toMatchObject([{ kind: 'fee_network', quantity: '0.001', value: 20 }]);
    expect(positionsOn(result, '2025-01-02')).toEqual({ 'W|BTC': { quantity: '0.999', value: 19_980, cost: 9_990 } });
  });

  it.each([
    ['deposit', '1', 'A', 'fee_deposit'],
    ['withdrawal', '-0.1', 'A', 'fee_withdrawal'],
    ['income', '0.1', 'A', 'fee_staking'],
    ['adjustment', '0.1', 'A', 'fee_trade'],
    ['withdrawal', '-0.1', 'W', 'fee_network'],
    ['withdrawal', '-0.1', 'BANK', 'fee_bank'],
  ] as const)('names the fee booked with a %s of %s at %s %s, and marks its loss', (kind, amount, account, expected) => {
    const time = '2025-01-01';
    const result = run(
      [deposit('d1', account, time, 'BTC', '1'), entry({ id: 'e1', account, time, kind, asset: 'BTC', amount, group: 'g' }), entry({ id: 'f1', account, time, kind: 'fee', asset: 'BTC', amount: '-0.0005', group: 'g' })],
      { today: time, prices: prices({ BTC: { [time]: 10_000 } }), accounts: [...ACCOUNTS, { ...ACCOUNTS[0]!, id: 'BANK', type: 'bank' }] },
    );
    expect(result.flows.filter((flow) => flow.entryId === 'f1').map((flow) => [flow.kind, flow.value])).toEqual([[expected, 5]]);
    expect(result.realized.filter((event) => event.fee).map((event) => event.quantity)).toEqual(['0.0005']);
  });

  it('books a reward as income at market value', () => {
    // 0.01 ETH at 2'000 -> income 20, cost 20.
    const result = run([entry({ id: 'i1', account: 'A', time: '2025-01-01', kind: 'income', asset: 'ETH', amount: '0.01' })], {
      today: '2025-01-01',
      prices: prices({ ETH: { '2025-01-01': 2_000 } }),
    });
    expect(result.flows).toMatchObject([{ kind: 'income', quantity: '0.01', value: 20 }]);
    expect(positionsOn(result, '2025-01-01')).toEqual({ 'A|ETH': { quantity: '0.01', value: 20, cost: 20 } });
  });

  it('applies a balanced internal group without any change, and books an unbalanced residual as adjustment', () => {
    // Spot -> Earn: -1 / +1 ETH (nothing changes). A second group -1 / +0.99 leaves a residual of -0.01 ETH,
    // booked like a withdrawal at 0.01 x 2'000 = 20 (cost 0.01 x 1'000 = 10, realized +10) and flagged.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01', 'ETH', '2'),
        entry({ id: 'n1', group: 'g1', account: 'A', time: '2025-01-02', kind: 'internal', asset: 'ETH', amount: '-1' }),
        entry({ id: 'n2', group: 'g1', account: 'A', time: '2025-01-02', kind: 'internal', asset: 'ETH', amount: '1' }),
        entry({ id: 'n3', group: 'g2', account: 'A', time: '2025-01-03', kind: 'internal', asset: 'ETH', amount: '-1' }),
        entry({ id: 'n4', group: 'g2', account: 'A', time: '2025-01-03', kind: 'internal', asset: 'ETH', amount: '0.99' }),
      ],
      { today: '2025-01-03', prices: prices({ ETH: { '2025-01-01': 1_000, '2025-01-02': 1_500, '2025-01-03': 2_000 } }) },
    );
    expect(positionsOn(result, '2025-01-02')).toEqual({ 'A|ETH': { quantity: '2', value: 3_000, cost: 2_000 } });
    expect(positionsOn(result, '2025-01-03')).toEqual({ 'A|ETH': { quantity: '1.99', value: 3_980, cost: 1_990 } });
    expect(result.meta.unbalancedInternalGroups).toEqual([{ groupId: 'g2', assetId: 'ETH', residual: '-0.01' }]);
    expect(result.flows.slice(1)).toMatchObject([{ kind: 'withdrawal', entryId: 'n3', quantity: '0.01', value: -20 }]);
    expect(result.realized).toMatchObject([{ proceeds: 20, cost: 10, pnl: 10 }]);
  });

  it('books an adjustment like a deposit or withdrawal at market value', () => {
    // +2 SOL at 100 -> invested +200, cost 200. Day 2 at 150: -1 SOL -> invested -150, realized 150 - 100 = +50.
    const result = run(
      [
        entry({ id: 'a1', account: 'A', time: '2025-01-01', kind: 'adjustment', asset: 'SOL', amount: '2' }),
        entry({ id: 'a2', account: 'A', time: '2025-01-02', kind: 'adjustment', asset: 'SOL', amount: '-1' }),
      ],
      { today: '2025-01-02', prices: prices({ SOL: { '2025-01-01': 100, '2025-01-02': 150 } }) },
    );
    expect(result.flows.map((flow) => [flow.kind, flow.value])).toEqual([
      ['deposit', 200],
      ['withdrawal', -150],
    ]);
    expect(result.realized).toMatchObject([{ proceeds: 150, cost: 100, pnl: 50 }]);
  });
});

describe('replay order', () => {
  it('sorts equal-time entries deterministically: inflows, then trade groups, then outflows, then by id', () => {
    // All at the same instant on an empty account: deposit 1 BTC, sell it for 10'000 CHF, withdraw the CHF.
    // Only the order deposit -> trade -> withdrawal avoids oversold; every input order gives the same result.
    const time = '2025-01-01T10:00:00Z';
    const entries = [
      entry({ id: 'z-dep', account: 'A', time, kind: 'deposit', asset: 'BTC', amount: '1' }),
      ...trade('m-sell', 'A', time, [['trade', 'BTC', '-1'], ['trade', 'CHF', '10000']]),
      entry({ id: 'a-wd', account: 'A', time, kind: 'withdrawal', asset: 'CHF', amount: '-10000' }),
    ];
    const options = { today: '2025-01-01', prices: prices({ BTC: { '2025-01-01': 10_000 } }) };
    const reference = run(entries, options);
    expect(reference.meta.oversold).toEqual([]);
    expect(reference.flows.map((flow) => flow.entryId)).toEqual(['z-dep', 'a-wd']);
    for (const order of [[3, 2, 1, 0], [1, 3, 0, 2], [2, 0, 3, 1]]) {
      expect(run(order.map((index) => entries[index]!), options)).toEqual(reference);
    }
  });

  it('keeps pool quantity = sum of account quantities (incl. transit) after every step', () => {
    let steps = 0;
    const check = (ledger: Ledger) => {
      steps++;
      for (const assetId of ['BTC', 'CHF']) {
        let held = new Big(0);
        for (const position of ledger.positions()) if (position.assetId === assetId) held = held.plus(position.quantity);
        expect(ledger.poolQuantity(assetId).eq(held), assetId).toBe(true);
      }
    };
    run(
      [
        deposit('d1', 'A', '2025-01-01', 'BTC', '1'),
        deposit('d2', 'B', '2025-01-01', 'BTC', '2'),
        // Transfer A -> W across midnight (amount match), with a leftover booked as network fee.
        entry({ id: 'w1', account: 'A', time: '2025-01-01T23:00:00Z', kind: 'withdrawal', asset: 'BTC', amount: '-0.5' }),
        entry({ id: 'r1', account: 'W', time: '2025-01-02T01:00:00Z', kind: 'deposit', asset: 'BTC', amount: '0.499' }),
        // Oversold sale, network fee, income, internal residual.
        ...trade('s1', 'A', '2025-01-02', [['trade', 'BTC', '-2'], ['trade', 'CHF', '20000'], ['fee', 'CHF', '-20']]),
        entry({ id: 'f1', account: 'W', time: '2025-01-03', kind: 'fee', asset: 'BTC', amount: '-0.001' }),
        entry({ id: 'i1', account: 'B', time: '2025-01-03', kind: 'income', asset: 'BTC', amount: '0.01' }),
        entry({ id: 'n1', group: 'g1', account: 'B', time: '2025-01-03', kind: 'internal', asset: 'BTC', amount: '-1' }),
        entry({ id: 'n2', group: 'g1', account: 'B', time: '2025-01-03', kind: 'internal', asset: 'BTC', amount: '0.9' }),
      ],
      {
        today: '2025-01-03',
        prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 10_000, '2025-01-03': 11_000 } }),
        observer: { afterStep: check },
      },
    );
    // d1, d2, transfer out, transfer in (next day), sale, fee, income, internal group.
    expect(steps).toBe(8);
  });
});

describe('days and prices', () => {
  it('writes one position row per day while the quantity is not zero, gaps filled with the last price', () => {
    const result = run(
      [deposit('d1', 'A', '2025-01-01', 'BTC', '1'), entry({ id: 'w1', account: 'A', time: '2025-01-04', kind: 'withdrawal', asset: 'BTC', amount: '-1' })],
      { today: '2025-01-06', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-03': 12_000 } }) },
    );
    expect(result.positions.map((row) => [row.day, row.value])).toEqual([
      ['2025-01-01', 10_000],
      ['2025-01-02', 10_000],
      ['2025-01-03', 12_000],
    ]);
    // The withdrawal on day 4 is valued at the carried price of day 3.
    expect(result.flows.at(-1)!.value).toBe(-12_000);
  });

  it('values entries and positions of today with the latest price', () => {
    const result = run([deposit('d1', 'A', '2025-01-02', 'BTC', '1')], {
      today: '2025-01-02',
      prices: prices({ BTC: { '2025-01-01': 10_000 } }),
      latest: [{ assetId: 'BTC', price: 11_000, time: '2025-01-02T10:00:00Z' }],
    });
    expect(result.flows[0]!.value).toBe(11_000);
    expect(positionsOn(result, '2025-01-02')['A|BTC']).toEqual({ quantity: '1', value: 11_000, cost: 11_000 });
  });

  it('ignores entries after today and returns nothing without entries', () => {
    expect(run([deposit('d1', 'A', '2025-02-01', 'BTC', '1')], { today: '2025-01-31' }).positions).toEqual([]);
    const empty = run([], { today: '2025-01-31' });
    expect([empty.positions, empty.flows, empty.realized, empty.meta.incompleteDays]).toEqual([[], [], [], []]);
  });
});

describe('display currency USD', () => {
  // Stored CHF prices: USD in CHF 0.80 on day 1 and 0.90 on day 2; BTC 10'000 CHF on day 1.
  const chfPrices: PriceDaily[] = [
    { assetId: 'USD', day: '2025-01-01', chf: 0.8, provider: 'test' },
    { assetId: 'USD', day: '2025-01-02', chf: 0.9, provider: 'test' },
    { assetId: 'BTC', day: '2025-01-01', chf: 10_000, provider: 'test' },
  ];
  const usd = pricesInCurrency(chfPrices, 'USD', '2025-01-02');

  it('values a CHF-paid trade at that day\'s rate', () => {
    // 1 CHF = 1 / 0.8 = 1.25 USD on day 1: the 10'000 CHF leg is worth 12'500 USD, so is the BTC cost.
    const entries = [
      deposit('d1', 'A', '2025-01-01T08:00:00Z', 'CHF', '10000'),
      ...trade('b1', 'A', '2025-01-01', [['trade', 'CHF', '-10000'], ['trade', 'BTC', '1']]),
    ];
    const result = run(entries, { today: '2025-01-02', currency: 'USD', prices: usd });
    expect(result.currency).toBe('USD');
    expect(positionsOn(result, '2025-01-01')['A|BTC']).toEqual({ quantity: '1', value: 12_500, cost: 12_500 });
    // quoteChf is converted the same way: a 9'600 CHF quote costs 12'000 USD.
    const quoted = run(
      [deposit('d1', 'A', '2025-01-01T08:00:00Z', 'EUR', '10000'), ...trade('b1', 'A', '2025-01-01', [['trade', 'EUR', '-10000'], ['trade', 'BTC', '1']], { quoteChf: 9_600 })],
      { today: '2025-01-01', currency: 'USD', prices: usd },
    );
    expect(positionsOn(quoted, '2025-01-01')['A|BTC']!.cost).toBeCloseTo(12_000, 9);
  });

  it('realizes an FX loss on a CHF deposit withdrawn after the rate moved', () => {
    // Deposit 1'000 CHF at 1.25 USD = 1'250 USD cost; withdraw it on day 2 at 1 / 0.9 = 1'111.11 USD -> -138.89 USD.
    // In CHF the same story realizes nothing.
    const entries = [deposit('d1', 'A', '2025-01-01', 'CHF', '1000'), entry({ id: 'w1', account: 'A', time: '2025-01-02', kind: 'withdrawal', asset: 'CHF', amount: '-1000' })];
    const inUsd = run(entries, { today: '2025-01-02', currency: 'USD', prices: usd });
    expect(inUsd.realized).toMatchObject([{ proceeds: expect.closeTo(1_000 / 0.9, 9), cost: 1_250, pnl: expect.closeTo(1_000 / 0.9 - 1_250, 9) }]);
    expect(inUsd.realized[0]!.pnl).toBeCloseTo(-138.888889, 6);
    const inChf = run(entries, { today: '2025-01-02', currency: 'CHF', prices: pricesInCurrency(chfPrices, 'CHF', '2025-01-02') });
    expect(sum(inChf.realized.map((row) => row.pnl))).toBe(0);
  });
});

describe('transit', () => {
  it('a transfer Kraken -> OneKey across midnight moves the cost and shows no drop (in transit)', () => {
    // K holds 1 BTC (cost 10'000). Withdrawal at 23:30 on day 2, deposit on the wallet at 00:20 on day 3.
    const result = run(
      [
        deposit('d1', 'K', '2025-01-01', 'BTC', '1'),
        entry({ id: 'w1', account: 'K', time: '2025-01-02T23:30:00Z', kind: 'withdrawal', asset: 'BTC', amount: '-1' }),
        entry({ id: 'r1', account: 'W', time: '2025-01-03T00:20:00Z', kind: 'deposit', asset: 'BTC', amount: '1', txHash: 'btc:abc' }),
      ],
      { today: '2025-01-03', prices: prices({ BTC: { '2025-01-01': 10_000, '2025-01-02': 11_000, '2025-01-03': 12_000 } }) },
    );
    expect(positionsOn(result, '2025-01-02')).toEqual({ [`${TRANSIT_ACCOUNT_ID}|BTC`]: { quantity: '1', value: 11_000, cost: 10_000 } });
    expect(positionsOn(result, '2025-01-03')).toEqual({ 'W|BTC': { quantity: '1', value: 12_000, cost: 10_000 } });
    // No flow and no P/L from the transfer itself.
    expect(result.flows.map((flow) => flow.entryId)).toEqual(['d1']);
    expect(result.realized).toEqual([]);
  });
});

describe('unusual trades: midnight, unpriced and missing legs, ties', () => {
  it('books a trade whose legs straddle midnight on one day, realized event included', () => {
    // Legs at 23:59 and 00:01: the group is one step at its earliest time, so the realized event is on day 1 too.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01T08:00:00Z', 'BTC', '1'),
        entry({ id: 's1-0', group: 's1', account: 'A', time: '2025-01-01T23:59:00Z', kind: 'trade', asset: 'CHF', amount: '150' }),
        entry({ id: 's1-1', group: 's1', account: 'A', time: '2025-01-02T00:01:00Z', kind: 'trade', asset: 'BTC', amount: '-1' }),
      ],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 100, '2025-01-02': 100 } }) },
    );
    expect(result.realized).toMatchObject([{ time: '2025-01-01T23:59:00.000Z', proceeds: 150, cost: 100, pnl: 50 }]);
  });

  it('gives a priced fiat leg its own value when the other received leg is unpriced', () => {
    // Give 1 BTC (worth 1'000, cost 800) for 100 CHF plus 50 TOKEN (no price). X = given side 1'000.
    // CHF gets its market value 100, TOKEN the rest 900. BTC realizes 1'000 - 800 = 200.
    // Priced value went into an unpriced asset, so the day's return is not valid.
    const result = run(
      [deposit('d1', 'A', '2025-01-01', 'BTC', '1'), ...trade('x1', 'A', '2025-01-02', [['trade', 'BTC', '-1'], ['trade', 'CHF', '100'], ['trade', 'TOKEN', '50']])],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 800, '2025-01-02': 1_000 } }) },
    );
    expect(positionsOn(result, '2025-01-02')).toEqual({
      'A|CHF': { quantity: '100', value: 100, cost: 100 },
      'A|TOKEN': { quantity: '50', value: null, cost: 900 },
    });
    expect(realizedPnl(result)).toBe(200);
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-02']);
  });

  it('carries the cost of an unvalued trade, never more than the account holds', () => {
    // A holds 1 TOKEN (cost 100) and 1 SOL (cost 900), none priced. Swap two -1 TOKEN legs and -1 SOL for BTC.
    // The TOKEN legs are netted to -2: they take the 100 the account holds (1 TOKEN oversold); SOL leaves at 900.
    // What leaves goes at the cost it takes, so no P/L is realized; BTC takes over 1'000.
    const result = run(
      [
        entry({ id: 'd1', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'TOKEN', amount: '1', quoteChf: 100 }),
        entry({ id: 'd2', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'SOL', amount: '1', quoteChf: 900 }),
        ...trade('x1', 'A', '2025-01-02', [['trade', 'TOKEN', '-1'], ['trade', 'TOKEN', '-1'], ['trade', 'SOL', '-1'], ['trade', 'BTC', '1']]),
      ],
      { today: '2025-01-02' },
    );
    expect(result.realized.map(({ assetId, proceeds, cost, pnl }) => ({ assetId, proceeds, cost, pnl }))).toEqual([
      { assetId: 'TOKEN', proceeds: 100, cost: 100, pnl: 0 },
      { assetId: 'SOL', proceeds: 900, cost: 900, pnl: 0 },
    ]);
    expect(positionsOn(result, '2025-01-02')['A|BTC']).toEqual({ quantity: '1', value: null, cost: 1_000 });
    expect(result.meta.oversold).toMatchObject([{ assetId: 'TOKEN', quantity: '1', firstEntryId: 'x1-0' }]);
  });

  it('marks a one-sided trade group incomplete and keeps its fee a trade fee', () => {
    // The CHF leg of a sell was ignored: the -1 BTC leg is booked as an adjustment at market value.
    const result = run(
      [deposit('d1', 'A', '2025-01-01', 'BTC', '1.01'), ...trade('s1', 'A', '2025-01-02', [['trade', 'BTC', '-1'], ['fee', 'BTC', '-0.01']])],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 1_000, '2025-01-02': 1_000 } }) },
    );
    expect(result.flows.slice(1).map((flow) => [flow.kind, flow.value])).toEqual([
      ['withdrawal', -1_000],
      ['fee_trade', 10],
    ]);
    expect(result.meta.incompleteAssets).toEqual(['BTC']);
    expect(result.meta.incompleteDays).toEqual(['2025-01-02']);
  });

  it('breaks a tie of the same time and rank by entry id', () => {
    // Two withdrawals of 1 BTC at the same instant from an account holding 1: id "w-a" is booked first and is
    // covered, "w-b" is the one that oversells, whatever the input order.
    const time = '2025-01-02T10:00:00Z';
    const entries = [
      deposit('d1', 'A', '2025-01-01', 'BTC', '1'),
      entry({ id: 'w-b', account: 'A', time, kind: 'withdrawal', asset: 'BTC', amount: '-1' }),
      entry({ id: 'w-a', account: 'A', time, kind: 'withdrawal', asset: 'BTC', amount: '-1' }),
    ];
    const options = { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 1_000 } }) };
    for (const order of [entries, [...entries].reverse()]) {
      const result = run(order, options);
      expect(result.realized.map((row) => [row.cost, row.pnl])).toEqual([
        [1_000, 0],
        [0, 1_000],
      ]);
      expect(result.meta.oversold).toMatchObject([{ firstEntryId: 'w-b', quantity: '1' }]);
    }
  });
});

describe('first prices, exact values and same-asset refunds', () => {
  it('marks the day an unpriced holding gets its first price as an invalid return day', () => {
    // Buy 100 TOKEN for 1'000 CHF on day 2 (V drops: invalid), TOKEN's first price arrives on day 4 (V jumps: invalid).
    const result = run(
      [deposit('d1', 'A', '2025-01-01', 'CHF', '2000'), ...trade('b1', 'A', '2025-01-02', [['trade', 'CHF', '-1000'], ['trade', 'TOKEN', '100']])],
      { today: '2025-01-05', prices: prices({ TOKEN: { '2025-01-04': 10 } }) },
    );
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-02', '2025-01-04']);
  });

  it('marks an exact-valued flow of an unpriced asset as an invalid return day', () => {
    // 100 TOKEN deposited with a quote of 800 CHF: the flow counts 800, but V does not see the coins.
    const result = run(
      [deposit('d1', 'A', '2025-01-01', 'CHF', '1000'), entry({ id: 'd2', account: 'A', time: '2025-01-02', kind: 'deposit', asset: 'TOKEN', amount: '100', quoteChf: 800 })],
      { today: '2025-01-02' },
    );
    expect(result.flows.at(-1)).toMatchObject({ kind: 'deposit', value: 800 });
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-02']);
  });

  it('values a trade from the priced fiat leg when no side is fully priced', () => {
    // 1 BTC (cost 40, no price) sold for 100 CHF plus 5 TOKEN (no price): X = the CHF leg 100.
    // CHF takes 100, TOKEN nothing; BTC realizes 100 - 40 = 60.
    const result = run(
      [
        entry({ id: 'd1', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'BTC', amount: '1', quoteChf: 40 }),
        ...trade('s1', 'A', '2025-01-02', [['trade', 'BTC', '-1'], ['trade', 'CHF', '100'], ['trade', 'TOKEN', '5']]),
      ],
      { today: '2025-01-02' },
    );
    expect(result.realized).toMatchObject([{ assetId: 'BTC', proceeds: 100, cost: 40, pnl: 60 }]);
    expect(positionsOn(result, '2025-01-02')).toEqual({
      'A|CHF': { quantity: '100', value: 100, cost: 100 },
      'A|TOKEN': { quantity: '5', value: null, cost: 0 },
    });
  });

  it('nets a same-asset refund in an unvalued trade, so it realizes nothing', () => {
    // Give 1 TOKEN (cost 100), get back 0.2 TOKEN and 1 SOL, nothing priced. Net 0.8 TOKEN leaves at its cost 80,
    // SOL takes it over; 0.2 TOKEN stay at cost 20. The day is invalid.
    const result = run(
      [
        entry({ id: 'd1', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'TOKEN', amount: '1', quoteChf: 100 }),
        ...trade('x1', 'A', '2025-01-02', [['trade', 'TOKEN', '-1'], ['trade', 'TOKEN', '0.2'], ['trade', 'SOL', '1']]),
      ],
      { today: '2025-01-02' },
    );
    expect(result.realized).toMatchObject([{ assetId: 'TOKEN', quantity: '0.8', proceeds: 80, cost: 80, pnl: 0 }]);
    expect(positionsOn(result, '2025-01-02')).toEqual({
      'A|TOKEN': { quantity: '0.2', value: null, cost: 20 },
      'A|SOL': { quantity: '1', value: null, cost: 80 },
    });
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-01', '2025-01-02']);
  });
});

describe('refunds, late prices and partly priced sides', () => {
  it('a refund that covers the shortfall leaves no phantom holding and no oversold flag', () => {
    // Hold 0.8 BTC (no price); one trade gives 1 BTC, returns 0.2 BTC and gets 1 SOL: net -0.8 BTC, nothing left.
    const result = run(
      [
        entry({ id: 'd1', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'BTC', amount: '0.8', quoteChf: 80 }),
        ...trade('x1', 'A', '2025-01-02', [['trade', 'BTC', '-1'], ['trade', 'BTC', '0.2'], ['trade', 'SOL', '1']]),
      ],
      { today: '2025-01-02' },
    );
    expect(result.meta.oversold).toEqual([]);
    expect(positionsOn(result, '2025-01-02')).toEqual({ 'A|SOL': { quantity: '1', value: null, cost: 80 } });
  });

  it('marks the day an unpriced holding gets its first price even when it is fully withdrawn that day', () => {
    // Day 1: 1'000 CHF and 1 TOKEN (no price, flow value null). Day 2: first TOKEN price 500, the TOKEN is withdrawn:
    // F = -500 but V never held it, so r would be a false +66.7 %.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01', 'CHF', '1000'),
        deposit('d2', 'A', '2025-01-01', 'TOKEN', '1'),
        entry({ id: 'w1', account: 'A', time: '2025-01-02', kind: 'withdrawal', asset: 'TOKEN', amount: '-1' }),
      ],
      { today: '2025-01-02', prices: prices({ TOKEN: { '2025-01-02': 500 } }) },
    );
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-02']);
  });

  it('marks an oversold withdrawal as an invalid return day', () => {
    // Hold 1 BTC, withdraw 2: the flow counts 2 BTC, V only ever held 1.
    const result = run(
      [deposit('d1', 'A', '2025-01-01', 'BTC', '1'), entry({ id: 'w1', account: 'A', time: '2025-01-02', kind: 'withdrawal', asset: 'BTC', amount: '-2' })],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 50_000, '2025-01-02': 50_000 } }) },
    );
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-02']);
  });

  it('carries a partly priced given side at cost instead of realizing the unpriced leg as a loss', () => {
    // Give 100 EUR (cost 95) and 1 TOKEN (cost 500, no price) for 10 SOL (no price): no side is fully priced and
    // the received side has no fiat leg, so everything leaves at cost and SOL takes over 595.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01', 'EUR', '100'),
        entry({ id: 'd2', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'TOKEN', amount: '1', quoteChf: 500 }),
        ...trade('x1', 'A', '2025-01-02', [['trade', 'EUR', '-100'], ['trade', 'TOKEN', '-1'], ['trade', 'SOL', '10']]),
      ],
      { today: '2025-01-02', prices: prices({ EUR: { '2025-01-01': 0.95, '2025-01-02': 0.96 } }) },
    );
    expect(realizedPnl(result)).toBe(0);
    expect(positionsOn(result, '2025-01-02')).toEqual({ 'A|SOL': { quantity: '10', value: null, cost: 595 } });
  });

  it('uses the exact value of a single-leg internal residual', () => {
    // One internal leg of -1 BTC with a 150 CHF override (cost 100, market 100): booked as a withdrawal at 150.
    const result = run(
      [deposit('d1', 'A', '2025-01-01', 'BTC', '1'), entry({ id: 'n1', account: 'A', time: '2025-01-02', kind: 'internal', asset: 'BTC', amount: '-1', override: 150 })],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 100, '2025-01-02': 100 } }) },
    );
    expect(result.flows.at(-1)).toMatchObject({ kind: 'withdrawal', value: -150 });
    expect(result.realized).toMatchObject([{ proceeds: 150, cost: 100, pnl: 50 }]);
  });
});

describe('netting in priced swaps and valid return days', () => {
  it('nets a same-asset refund in a priced swap before valuing it', () => {
    // Hold 1 ETH (cost 1'000). A DEX swap sends 1 ETH, refunds 0.2 ETH and returns 2'000 USDC; ETH is 2'500.
    // Net: 0.8 ETH leaves for X = 0.8 x 2'500 = 2'000 at cost 800 -> +1'200; 0.2 ETH stay at cost 200.
    const result = run(
      [
        entry({ id: 'd1', account: 'W', time: '2025-01-01', kind: 'deposit', asset: 'ETH', amount: '1', quoteChf: 1_000 }),
        ...trade('x1', 'W', '2025-01-02', [['trade', 'ETH', '-1'], ['trade', 'ETH', '0.2'], ['trade', 'USDC', '2000']]),
      ],
      { today: '2025-01-02', prices: prices({ ETH: { '2025-01-01': 1_000, '2025-01-02': 2_500 }, USDC: { '2025-01-02': 1 } }) },
    );
    expect(result.realized).toMatchObject([{ assetId: 'ETH', quantity: '0.8', proceeds: 2_000, cost: 800, pnl: 1_200 }]);
    expect(positionsOn(result, '2025-01-02')).toEqual({
      'W|ETH': { quantity: '0.2', value: 500, cost: 200 },
      'W|USDC': { quantity: '2000', value: 2_000, cost: 2_000 },
    });
  });

  it('realizes what leaves when netting leaves nothing to arrive', () => {
    // 1 TOKEN (cost 1'000, no price); a group of -1 and +0.99 TOKEN: 0.01 TOKEN is lost, realized -10.
    const result = run(
      [
        entry({ id: 'd1', account: 'A', time: '2025-01-01', kind: 'deposit', asset: 'TOKEN', amount: '1', quoteChf: 1_000 }),
        ...trade('x1', 'A', '2025-01-02', [['trade', 'TOKEN', '-1'], ['trade', 'TOKEN', '0.99']]),
      ],
      { today: '2025-01-02' },
    );
    expect(result.realized).toMatchObject([{ quantity: '0.01', proceeds: 0, cost: 10, pnl: -10 }]);
    expect(positionsOn(result, '2025-01-02')['A|TOKEN']).toEqual({ quantity: '0.99', value: null, cost: 990 });
  });

  it('marks the day a bought unpriced token is sold for priced value', () => {
    // Day 1: 1'500 CHF, buy TOKEN for 1'000 (V drops to 500: invalid). Day 2: sell it for 1'000 (V back to 1'500).
    // The TOKEN had a cost, so V lacked real value: day 2 is invalid too. A free airdrop sold stays valid (demo).
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01T08:00:00Z', 'CHF', '1500'),
        ...trade('b1', 'A', '2025-01-01', [['trade', 'CHF', '-1000'], ['trade', 'TOKEN', '100']]),
        ...trade('s1', 'A', '2025-01-02', [['trade', 'TOKEN', '-100'], ['trade', 'CHF', '1000']]),
      ],
      { today: '2025-01-02' },
    );
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-01', '2025-01-02']);
  });

  it('keeps an oversold fee and a sub-cent oversold rounding valid return days', () => {
    // Fee: 0.002 BTC from a wallet holding 0.001 (no flow, V untouched by the excess).
    // Rounding: sell 1.00000001 BTC from 1 BTC at 50'000: the excess is worth 0.0005.
    const result = run(
      [
        deposit('d1', 'W', '2025-01-01', 'BTC', '0.001'),
        entry({ id: 'f1', account: 'W', time: '2025-01-02', kind: 'fee', asset: 'BTC', amount: '-0.002' }),
        deposit('d2', 'A', '2025-01-01', 'BTC', '1'),
        ...trade('s1', 'A', '2025-01-03', [['trade', 'BTC', '-1.00000001'], ['trade', 'CHF', '50000']]),
      ],
      { today: '2025-01-03', prices: prices({ BTC: { '2025-01-01': 50_000 } }) },
    );
    expect(result.meta.oversold).toHaveLength(2);
    expect(result.meta.invalidReturnDays).toEqual([]);
  });
});

describe('sold unpriced tokens and rounding dust', () => {
  it('marks the day a deposited unpriced token is sold, or one sold without any history', () => {
    // A TOKEN deposited without a value (basis unknown, not a free airdrop) sold for 500 CHF: V gains 500 from nothing.
    const deposited = run(
      [deposit('d1', 'A', '2025-01-01', 'CHF', '1000'), deposit('d2', 'A', '2025-01-01', 'TOKEN', '10'), ...trade('s1', 'A', '2025-01-02', [['trade', 'TOKEN', '-10'], ['trade', 'CHF', '500']])],
      { today: '2025-01-02' },
    );
    expect(deposited.meta.invalidReturnDays).toEqual(['2025-01-02']);
    // No TOKEN history at all: the whole sale is oversold, its excess is worth its proceeds 500.
    const missing = run([deposit('d1', 'A', '2025-01-01', 'CHF', '1000'), ...trade('s1', 'A', '2025-01-02', [['trade', 'TOKEN', '-10'], ['trade', 'CHF', '500']])], {
      today: '2025-01-02',
    });
    expect(missing.meta.invalidReturnDays).toEqual(['2025-01-02']);
  });

  it('ignores rounding dust in a transfer shortfall and a first price', () => {
    // A holds 0.12345678 BTC and sends 0.12345679 (1 satoshi short, about 0.0001 CHF): a valid day.
    // A dust TOKEN holding worth 0.005 gets its first price: a valid day too.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01', 'BTC', '0.12345678'),
        deposit('d2', 'W', '2025-01-01', 'TOKEN', '0.5'),
        entry({ id: 'w1', account: 'A', time: '2025-01-02T10:00:00Z', kind: 'withdrawal', asset: 'BTC', amount: '-0.12345679', txHash: 'btc:dust' }),
        entry({ id: 'r1', account: 'V', time: '2025-01-02T10:10:00Z', kind: 'deposit', asset: 'BTC', amount: '0.12345679', txHash: 'btc:dust' }),
      ],
      { today: '2025-01-02', prices: prices({ BTC: { '2025-01-01': 10_000 }, TOKEN: { '2025-01-02': 0.01 } }) },
    );
    expect(result.meta.oversold).toHaveLength(1);
    expect(result.meta.invalidReturnDays).toEqual([]);
  });
});

describe('unknown cost basis', () => {
  const chfAndSale = (day: string) => [deposit('d0', 'A', '2025-01-01', 'CHF', '1000'), ...trade('s1', 'A', day, [['trade', 'TOKEN', '-10'], ['trade', 'CHF', '500']])];

  it('keeps the unknown basis of unpriced coins from an oversold transfer sender', () => {
    // W has no TOKEN history and sends 10 to A (hash match); A sells them the next day for 500 CHF.
    const result = run(
      [
        entry({ id: 'w1', account: 'W', time: '2025-01-02T10:00:00Z', kind: 'withdrawal', asset: 'TOKEN', amount: '-10', txHash: 'evm:1:t' }),
        entry({ id: 'r1', account: 'A', time: '2025-01-02T10:05:00Z', kind: 'deposit', asset: 'TOKEN', amount: '10', txHash: 'evm:1:t' }),
        ...chfAndSale('2025-01-03'),
      ],
      { today: '2025-01-03' },
    );
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-03']);
  });

  it('carries the unknown basis through an unvalued swap', () => {
    // 10 SOL deposited without a value, swapped for 10 TOKEN (nothing priced, day 2 invalid), TOKEN sold on day 3.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01', 'SOL', '10'),
        ...trade('x1', 'A', '2025-01-02', [['trade', 'SOL', '-10'], ['trade', 'TOKEN', '10']]),
        ...chfAndSale('2025-01-03'),
      ],
      { today: '2025-01-03' },
    );
    expect(result.meta.invalidReturnDays).toEqual(['2025-01-02', '2025-01-03']);
  });

  it('forgets the unknown basis once the holding is gone', () => {
    // 10 TOKEN deposited without a value and withdrawn again; later a free airdrop of 10 TOKEN is sold: a real gain.
    const result = run(
      [
        deposit('d1', 'A', '2025-01-01', 'TOKEN', '10'),
        entry({ id: 'w1', account: 'A', time: '2025-01-01T18:00:00Z', kind: 'withdrawal', asset: 'TOKEN', amount: '-10' }),
        entry({ id: 'i1', account: 'A', time: '2025-01-02', kind: 'income', asset: 'TOKEN', amount: '10' }),
        ...chfAndSale('2025-01-03'),
      ],
      { today: '2025-01-03' },
    );
    expect(result.meta.invalidReturnDays).toEqual([]);
  });
});

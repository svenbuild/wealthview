import { describe, expect, it } from 'vitest';
import { entryKind, groupLedger, type LedgerRow } from './ledger';

// Made-up rows in the shape of Kraken's ledger.
const row = (refid: string, time: number, type: string, subtype: string, asset: string, amount: string): LedgerRow => ({
  refid,
  time,
  type,
  subtype,
  aclass: 'currency',
  asset,
  amount,
  fee: '0',
  balance: '0',
});

describe('Kraken ledger types', () => {
  it.each([
    ['transfer', 'autoallocation', 'internal'],
    ['transfer', 'migration', 'internal'],
    ['transfer', 'spottostaking', 'internal'],
    ['transfer', 'stakingfromspot', 'internal'],
    ['transfer', 'stakingtospot', 'internal'],
    ['earn', 'allocation', 'internal'],
    ['earn', 'reward', 'income'],
    ['staking', '', 'income'],
    ['receive', 'dustsweeping', 'trade'],
    ['transfer', '', 'adjustment'],
    ['margin', '', 'adjustment'],
    ['collateralconversion', '', 'trade'],
  ])('maps %s / %s to %s', (type, subtype, kind) => {
    expect(entryKind(type, subtype)).toBe(kind);
  });

  it('refuses an amount or a fee no account can have', () => {
    expect(() => groupLedger(new Map([['L1', row('R1', 1_700_000_000, 'deposit', '', 'XETH', '1e500')]]))).toThrow('unreadable amount');
    expect(() => groupLedger(new Map([['L1', { ...row('R1', 1_700_000_000, 'deposit', '', 'XETH', '1'), fee: '1e500' }]]))).toThrow('unreadable fee');
  });

  it('books an Earn auto allocation (spot to .F under one refid) as a balanced internal move', () => {
    const groups = groupLedger(
      new Map([
        ['L1', row('R1', 1_700_000_000, 'transfer', 'autoallocation', 'XETH', '-0.5')],
        ['L2', row('R1', 1_700_000_000, 'transfer', 'autoallocation', 'XETH.F', '0.5')],
      ]),
    );
    expect(groups).toHaveLength(1);
    expect(groups[0]!.entries.map((entry) => [entry.kind, entry.asset, entry.amount])).toEqual([
      ['internal', 'ETH', '-0.5'],
      ['internal', 'ETH', '0.5'],
    ]);
  });

  it('joins the two halves of a spot to staking move booked under two refids into one group', () => {
    const groups = groupLedger(
      new Map([
        ['L1', row('R1', 1_700_000_000, 'transfer', 'spottostaking', 'XETH.F', '-0.25')],
        ['L2', row('R2', 1_700_000_017, 'transfer', 'stakingfromspot', 'ETH2.S', '0.25')],
        ['L3', row('R3', 1_700_000_100, 'staking', '', 'ETH2.S', '0.001')],
      ]),
    );
    expect(groups.map((group) => group.entries.map((entry) => [entry.groupId, entry.externalId, entry.amount]))).toEqual([
      [
        ['R1', 'L1', '-0.25'],
        ['R1', 'L2', '0.25'],
      ],
      [['R3', 'L3', '0.001']],
    ]);
  });

  it('keeps halves apart that are too far apart, move other assets or do not cancel out', () => {
    const groups = groupLedger(
      new Map([
        ['L1', row('R1', 1_700_000_000, 'transfer', 'spottostaking', 'XETH.F', '-0.25')],
        ['L2', row('R2', 1_700_000_000 + 301, 'transfer', 'stakingfromspot', 'ETH2.S', '0.25')],
        ['L3', row('R3', 1_700_001_000, 'transfer', 'spottostaking', 'DOT', '-1')],
        ['L4', row('R4', 1_700_001_001, 'transfer', 'stakingfromspot', 'SOL.S', '1')],
        ['L5', row('R5', 1_700_002_000, 'transfer', 'spottostaking', 'ADA', '-2')],
        ['L6', row('R6', 1_700_002_001, 'transfer', 'stakingfromspot', 'ADA.S', '1.5')],
        // Not the two sides of one move: two spot-side rows, and an Earn allocation.
        ['L7', row('R7', 1_700_003_000, 'transfer', 'spottostaking', 'SOL', '-1')],
        ['L8', row('R8', 1_700_003_001, 'transfer', 'spottostaking', 'SOL.S', '1')],
        ['L9', row('R9', 1_700_004_000, 'transfer', 'autoallocation', 'DOT', '-1')],
        ['L10', row('R10', 1_700_004_001, 'transfer', 'stakingfromspot', 'DOT.S', '1')],
      ]),
    );
    expect(groups.map((group) => group.refid)).toEqual(['R1', 'R2', 'R3', 'R4', 'R5', 'R6', 'R7', 'R8', 'R9', 'R10']);
  });

  it('keeps the futures account apart: every row on its own, a conversion as a trade, costs and gains by their sign', () => {
    const futures = (time: number, type: string, asset: string, amount: string, fee = '0'): LedgerRow => ({ ...row('Unknown', time, `derivatives${type}`, '', asset, amount), fee });
    const groups = groupLedger(
      new Map([
        ['L1', row('R1', 1_700_000_000, 'transfer', 'spottofutures', 'CHF', '-50')],
        ['L2', futures(1_700_000_000, 'crossexchangetransfer', 'CHF', '50')],
        ['L3', futures(1_700_000_100.5, 'futurestrade', 'ZUSD', '0', '0.05')],
        ['L4', futures(1_700_000_100.5, 'flexconversion', 'CHF', '-0.04')],
        ['L5', futures(1_700_000_100.5, 'flexconversion', 'ZUSD', '0.05')],
        ['L6', futures(1_700_003_600, 'fundingratechange', 'ZUSD', '-0.02')],
        ['L7', futures(1_700_007_200, 'futurestrade', 'ZUSD', '10', '0.05')],
        // The CHF side rounded to nothing.
        ['L8', futures(1_700_007_200, 'flexconversion', 'ZUSD', '-0.0001')],
        ['L9', futures(1_700_007_200, 'flexconversion', 'CHF', '0.0000')],
      ]),
    );
    const rows = groups.flatMap((group) => group.entries).map((entry) => [entry.externalId, entry.accountExternalId, entry.kind, entry.groupId]);
    expect(rows.sort()).toEqual([
      ['L1', 'spot', 'withdrawal', 'R1'],
      ['L2', 'futures', 'deposit', 'L2'],
      ['L3:fee', 'futures', 'fee', 'L3:fee'],
      ['L4', 'futures', 'trade', 'derivatives:1700000100.5'],
      ['L5', 'futures', 'trade', 'derivatives:1700000100.5'],
      ['L6', 'futures', 'fee', 'L6'],
      ['L7', 'futures', 'income', 'L7'],
      // Not with the gain: a fee beside an income would be one of staking.
      ['L7:fee', 'futures', 'fee', 'L7:fee'],
      ['L8', 'futures', 'fee', 'derivatives:1700007200'],
    ]);
  });

  it('joins nothing when two earlier halves would fit', () => {
    const groups = groupLedger(
      new Map([
        ['L1', row('R1', 1_700_000_000, 'transfer', 'spottostaking', 'XETH', '-0.25')],
        ['L2', row('R2', 1_700_000_005, 'transfer', 'spottostaking', 'XETH.F', '-0.25')],
        ['L3', row('R3', 1_700_000_017, 'transfer', 'stakingfromspot', 'ETH2.S', '0.25')],
      ]),
    );
    expect(groups.map((group) => group.refid)).toEqual(['R1', 'R2', 'R3']);
  });
});

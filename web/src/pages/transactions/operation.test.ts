import { describe, expect, it } from 'vitest';
import type { TransactionRow } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { describe as describeOperation } from './operation';

const base = mockResponse('transactions').rows[0]!;
const row = (changes: Partial<TransactionRow>): TransactionRow => ({
  ...base, override: null, transfer: null, txHash: null, note: null, party: null, ofSymbol: null, origin: null, sourceKind: 'kraken', sourceName: 'Kraken', accountName: 'Kraken',
  ...changes, value: changes.value === undefined && changes.symbol === 'CHF' ? Number(changes.amount) : (changes.value ?? null),
});
const bank = (changes: Partial<TransactionRow>) => row({ sourceKind: 'raiffeisen', sourceName: 'Raiffeisen', accountName: 'Privatkonto', symbol: 'CHF', ...changes });
const line = (rows: TransactionRow[]) => {
  const { title, place, fee, amount, signed, second } = describeOperation({ rows }, 'CHF');
  return { title, place, fee, amount: [amount.amount, amount.symbol], signed, second: second && [second.amount, second.symbol] };
};

describe('one operation in one line', () => {
  it('names a purchase with all that was paid for it, its fees included', () => {
    const rows = [
      row({ kind: 'trade', symbol: 'BTC', amount: '0.001', value: 57 }),
      row({ kind: 'trade', symbol: 'CHF', amount: '-57.5' }),
      row({ kind: 'fee', symbol: 'CHF', amount: '-2.5' }),
      row({ kind: 'deposit', symbol: 'CHF', amount: '60' }),
    ];
    const bought = { title: 'Bought BTC', place: 'Kraken', fee: { amount: 2.5, symbol: 'CHF' }, amount: [0.001, 'BTC'], signed: true, second: [60, 'CHF'] };
    expect(line(rows)).toEqual(bought);
    // The same with the payment at the bank.
    expect(line([...rows.slice(0, 3), row({ kind: 'transfer_in', symbol: 'CHF', amount: '60' }), bank({ kind: 'transfer_out', amount: '-60' })])).toEqual({ ...bought, place: 'Privatkonto to Kraken' });
  });

  it('counts what a card payment lost on its way as its fee', () => {
    const paid = bank({ kind: 'transfer_out', amount: '-103.45', transfer: { otherEntryIds: ['x'], state: 'auto', fee: '3.45' } });
    expect(line([paid, row({ kind: 'transfer_in', symbol: 'CHF', amount: '100' })])).toMatchObject({ amount: [103.45, 'CHF'], fee: { amount: expect.closeTo(3.45, 9), symbol: 'CHF' } });
    expect(line([paid, row({ kind: 'transfer_in', symbol: 'CHF', amount: '100' }), row({ kind: 'trade', symbol: 'CHF', amount: '-100' }), row({ kind: 'trade', symbol: 'BTC', amount: '0.002' })])).toMatchObject({
      second: [103.45, 'CHF'],
      fee: { amount: expect.closeTo(3.45, 9), symbol: 'CHF' },
    });
  });

  it('names a sale with what it brought in, a swap and changed money', () => {
    expect(line([row({ kind: 'trade', symbol: 'BTC', amount: '-0.001' }), row({ kind: 'trade', symbol: 'CHF', amount: '60' }), row({ kind: 'fee', symbol: 'CHF', amount: '-1' })])).toMatchObject({ title: 'Sold BTC', amount: [-0.001, 'BTC'], second: [59, 'CHF'] });
    expect(line([row({ kind: 'trade', symbol: 'ETH', amount: '-1' }), row({ kind: 'trade', symbol: 'SOL', amount: '20' })])).toMatchObject({ title: 'Swapped ETH for SOL', amount: [20, 'SOL'], second: [-1, 'ETH'] });
    expect(line([row({ kind: 'trade', symbol: 'CHF', amount: '-94' }), row({ kind: 'trade', symbol: 'EUR', amount: '100' })])).toMatchObject({ title: 'Changed CHF to EUR', amount: [100, 'EUR'], second: [-94, 'CHF'] });
    // The money is not in the view.
    expect(line([bank({ kind: 'trade', symbol: 'Muster Fonds', amount: '0.5', value: 50 })])).toMatchObject({ title: 'Bought Muster Fonds', amount: [0.5, 'Muster Fonds'], second: [50, 'CHF'] });
  });

  it('names a move between own accounts once, without a sign', () => {
    const rows = [bank({ kind: 'transfer_in', accountName: 'Sparkonto', amount: '500' }), bank({ kind: 'transfer_out', amount: '-500' })];
    expect(line(rows)).toMatchObject({ title: 'Privatkonto to Sparkonto', place: 'Own transfer', amount: [500, 'CHF'], signed: false });
  });

  it('names who a bank booking was with, its fee, and only the own half of a shared one', () => {
    const party = { name: 'Musterbar', by: 'card' } as const;
    expect(line([bank({ kind: 'withdrawal', amount: '-20', party })])).toEqual({ title: 'Musterbar', place: 'Privatkonto, card', fee: null, amount: [-20, 'CHF'], signed: true, second: null });
    expect(line([bank({ kind: 'withdrawal', amount: '-20', party }), bank({ kind: 'adjustment', amount: '10', note: 'Half belongs to the other person' })])).toMatchObject({ place: 'Privatkonto, card, your half', amount: [-10, 'CHF'] });
    expect(line([bank({ kind: 'withdrawal', amount: '-20', party }), bank({ kind: 'fee', amount: '-1', party })])).toMatchObject({ title: 'Musterbar', amount: [-21, 'CHF'], fee: { amount: 1, symbol: 'CHF' } });
    expect(line([bank({ kind: 'fee', amount: '-1', party })])).toMatchObject({ title: 'Bank fee', place: 'Privatkonto', amount: [-1, 'CHF'], fee: null });
    expect(line([bank({ kind: 'withdrawal', amount: '-3', note: 'Zahlung an CH00 0000' })])).toMatchObject({ title: 'Out' });
    expect(line([bank({ kind: 'withdrawal', symbol: 'EUR', amount: '-10', value: -9.4, party })])).toMatchObject({ amount: [-10, 'EUR'], second: [-9.4, 'CHF'] });
  });

  it('names rewards, interest and dividends', () => {
    const dot = row({ kind: 'income', symbol: 'DOT', amount: '1', value: 4 });
    expect(line([dot, row({ kind: 'fee', symbol: 'DOT', amount: '-0.1', value: -0.4 })])).toMatchObject({ title: 'Reward DOT', amount: [1, 'DOT'], second: [4, 'CHF'] });
    expect(line([dot, row({ kind: 'income', symbol: 'SOL', amount: '0.1', value: 12 })])).toMatchObject({ title: 'Rewards', place: 'Kraken, DOT, SOL', amount: [16, 'CHF'], second: null });
    expect(line([bank({ kind: 'income', amount: '3' })])).toMatchObject({ title: 'Interest', amount: [3, 'CHF'] });
    expect(line([bank({ kind: 'income', amount: '3', ofSymbol: 'Muster Fonds' })])).toMatchObject({ title: 'Dividend Muster Fonds' });
  });

  it('adds the rewards of one coin up with their value, and hides the size of a position', () => {
    const dot = (amount: string, value: number | null) => row({ kind: 'income', symbol: 'DOT', amount, value });
    expect(line([dot('1', 4), dot('2', 8)])).toMatchObject({ amount: [3, 'DOT'], second: [12, 'CHF'] });
    expect(line([dot('1', null), row({ kind: 'income', symbol: 'SOL', amount: '0.1', value: 12 })])).toMatchObject({ amount: [12, 'CHF'] });
    expect(line([row({ kind: 'adjustment', assetId: 'KRAKEN-FUTURES:PF_XBTUSD', symbol: 'BTC Futures', amount: '0.01', note: 'Futures: position of 0.01' })]).title).toBe('BTC Futures position changed');
  });

  it('opens a shared booking with the booking, not with the half of it', () => {
    const half = bank({ entryId: 'HALF', kind: 'adjustment', amount: '-10' });
    expect(describeOperation({ rows: [half, bank({ entryId: 'IT', kind: 'deposit', amount: '20', party: { name: 'Anna M', by: 'transfer' } })] }, 'CHF').main.entryId).toBe('IT');
  });

  it('adds up what a day of futures brought and cost, and does not count what is ignored', () => {
    const futures = (changes: Partial<TransactionRow>) => row({ accountName: 'Kraken Futures', note: 'Futures: funding', kind: 'adjustment', ...changes });
    expect(line([futures({ symbol: 'USD', amount: '-1', value: -0.8 }), futures({ symbol: 'CHF', amount: '0.5' })])).toMatchObject({ title: 'Futures, costs and gains', amount: [-0.30000000000000004, 'CHF'], fee: null });
    const ignored = { entryId: 'x', kindOverride: null, chfValueOverride: null, ignored: true };
    expect(line([row({ kind: 'deposit', symbol: 'BTC', amount: '1', value: 5 }), row({ kind: 'fee', symbol: 'BTC', amount: '-0.5', value: -2, override: ignored })])).toMatchObject({ title: 'Deposit BTC', fee: null });
  });
});

import type { RawEntry } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import fixtures from './__fixtures__/transactions.json';
import { assetInfo, normalizeTxHash } from '../common';
import { totals } from '../testing';
import { mainExternalId, mapTransaction, type Transaction } from './mapping';

const tx = fixtures as unknown as Record<Exclude<keyof typeof fixtures, '_note'>, Transaction>;

/** Short view of the entries: [externalId, groupId, kind, asset, amount, txHash]. */
function rows(entries: RawEntry[]) {
  return entries.map((entry) => [entry.externalId, entry.groupId, entry.kind, entry.asset, entry.amount, entry.txHash ?? null]);
}

describe('Revolut X mapping', () => {
  it('keeps currencies such as RON (Romanian leu) as fiat', () => {
    expect(assetInfo('RON')).toMatchObject({ id: 'RON', kind: 'fiat', decimals: 2 });
  });

  it('refuses an amount or a fee no account can have', () => {
    const { source } = tx.buyFee;
    expect(() => mapTransaction({ ...tx.buyFee, source: { ...source!, amount: '1e500' } })).toThrow('unreadable amount');
    expect(() => mapTransaction({ ...tx.buyFee, source: { ...source!, fee: '1e500' } })).toThrow('unreadable fee');
  });

  it('maps the official USD 1,001 buy incl. USD 1 fee: fee only on the USD leg, distinct ids', () => {
    const entries = mapTransaction(tx.buyFee);
    const id = tx.buyFee.id;
    expect(rows(entries)).toEqual([
      [`${id}:USD`, id, 'trade', 'USD', '-1000', null],
      [`${id}:USD:fee`, id, 'fee', 'USD', '-1', null],
      [`${id}:BTC`, id, 'trade', 'BTC', '0.01', null],
    ]);
    // Sum of legs = balance change of the Revolut X account.
    expect(totals(entries)).toEqual({ USD: '-1001', BTC: '0.01' });
    expect(entries.every((entry) => entry.time === '2025-01-15T10:00:01.000Z' && entry.accountExternalId === 'main')).toBe(true);
  });

  it('books a buy funded from the regular Revolut account as a funding deposit in its own group, then the trade', () => {
    const entries = mapTransaction(tx.buyFunded);
    const id = tx.buyFunded.id;
    expect(rows(entries)).toEqual([
      [`${id}:EUR:funding`, `${id}:funding`, 'deposit', 'EUR', '500', null],
      [`${id}:EUR`, id, 'trade', 'EUR', '-497.5', null],
      [`${id}:EUR:fee`, id, 'fee', 'EUR', '-2.5', null],
      [`${id}:ETH`, id, 'trade', 'ETH', '0.2', null],
    ]);
    // The EUR never sat in Revolut X: its balance change is zero.
    expect(totals(entries)).toEqual({ EUR: '0', ETH: '0.2' });
    expect(new Set(entries.map((entry) => entry.externalId)).size).toBe(entries.length);
  });

  it('maps a sell with the fee on the received USD leg', () => {
    const id = tx.sell.id;
    expect(rows(mapTransaction(tx.sell))).toEqual([
      [`${id}:BTC`, id, 'trade', 'BTC', '-0.005', null],
      [`${id}:USD`, id, 'trade', 'USD', '500', null],
      [`${id}:USD:fee`, id, 'fee', 'USD', '-1', null],
    ]);
    expect(totals(mapTransaction(tx.sell))).toEqual({ BTC: '-0.005', USD: '499' });
  });

  it('maps a receive from the Revolut app to a deposit without hash', () => {
    expect(rows(mapTransaction(tx.receiveFromApp))).toEqual([[`${tx.receiveFromApp.id}:BTC`, tx.receiveFromApp.id, 'deposit', 'BTC', '0.02', null]]);
  });

  it('maps an external send to a withdrawal with a normalized hash plus a fee leg', () => {
    const id = tx.sendExternal.id;
    const hash = 'btc:f4184fc596403b9d638783cf57adfe4c75c605f6356fbc91338530e9831e9e16';
    expect(rows(mapTransaction(tx.sendExternal))).toEqual([
      [`${id}:BTC`, id, 'withdrawal', 'BTC', '-0.5', hash],
      [`${id}:BTC:fee`, id, 'fee', 'BTC', '-0.0001', null],
    ]);
    expect(totals(mapTransaction(tx.sendExternal))).toEqual({ BTC: '-0.5001' });
  });

  it('emits nothing for stake and un_stake, income for a reward, nothing for a pending transaction', () => {
    expect(mapTransaction(tx.stake)).toEqual([]);
    expect(mapTransaction(tx.unStake)).toEqual([]);
    expect(rows(mapTransaction(tx.reward))).toEqual([[`${tx.reward.id}:ETH`, tx.reward.id, 'income', 'ETH', '0.005', null]]);
    expect(mapTransaction(tx.pendingSend)).toEqual([]);
  });

  it('keeps the raw record on every entry', () => {
    expect(mapTransaction(tx.buyFee).every((entry) => entry.raw === tx.buyFee)).toBe(true);
  });

  it('uses the main leg for isKnown: received asset for buy/sell/receive/reward, moved asset for send', () => {
    expect(mainExternalId(tx.buyFee)).toBe(`${tx.buyFee.id}:BTC`);
    expect(mainExternalId(tx.sell)).toBe(`${tx.sell.id}:USD`);
    expect(mainExternalId(tx.sendExternal)).toBe(`${tx.sendExternal.id}:BTC`);
    expect(mainExternalId(tx.reward)).toBe(`${tx.reward.id}:ETH`);
    // The main leg is always one of the emitted entries.
    for (const record of [tx.buyFee, tx.buyFunded, tx.sell, tx.receiveFromApp, tx.sendExternal, tx.reward]) {
      expect(mapTransaction(record).map((entry) => entry.externalId)).toContain(mainExternalId(record));
    }
  });

  it('normalizes tx hashes like the chain connectors and drops unknown networks', () => {
    expect(normalizeTxHash('BITCOIN', 'ABCDEF')).toBe('btc:abcdef');
    expect(normalizeTxHash('Ethereum', '0xABCDEF')).toBe('evm:1:0xabcdef');
    expect(normalizeTxHash('ERC-20', 'abcdef')).toBe('evm:1:0xabcdef');
    expect(normalizeTxHash('Arbitrum One', 'abc')).toBe('evm:42161:0xabc');
    expect(normalizeTxHash('BASE', 'abc')).toBe('evm:8453:0xabc');
    expect(normalizeTxHash('SOLANA', 'abcdef')).toBeUndefined();
    expect(normalizeTxHash('TRON', 'abcdef')).toBeUndefined();
    expect(normalizeTxHash(undefined, 'abc')).toBeUndefined();
    expect(normalizeTxHash('BITCOIN', ' ')).toBeUndefined();
  });

  it('books a receive fee shown on the source leg on the received leg (gross deposit + fee = net credit)', () => {
    const receive: Transaction = {
      ...tx.receiveFromApp,
      source: { amount: '100', currency: 'USDC', fee: '1', fee_currency: 'USDC', account: { type: 'revolut' } },
      destination: { amount: '99', currency: 'USDC', account: { type: 'revolut_x' } },
    };
    const id = receive.id;
    expect(rows(mapTransaction(receive))).toEqual([
      [`${id}:USDC`, id, 'deposit', 'USDC', '100', null],
      [`${id}:USDC:fee`, id, 'fee', 'USDC', '-1', null],
    ]);
    expect(totals(mapTransaction(receive))).toEqual({ USDC: '99' });
  });

  it('books only one fee and warns when both legs carry one', () => {
    const both: Transaction = { ...tx.sell, source: { ...tx.sell.source!, fee: '0.0001', fee_currency: 'BTC' } };
    const warnings: string[] = [];
    const entries = mapTransaction(both, (warning) => warnings.push(warning.message));
    expect(entries.filter((entry) => entry.kind === 'fee')).toHaveLength(1);
    expect(warnings).toEqual(['Revolut X fee on both legs, only the first is booked']);
  });

  it('refuses half a trade instead of storing one leg', () => {
    const { source: _source, ...withoutSource } = tx.buyFee;
    expect(() => mapTransaction(withoutSource)).toThrow('without both legs');
  });

  it('ignores a fee in another currency than its leg and warns', () => {
    const odd: Transaction = { ...tx.sell, destination: { ...tx.sell.destination!, fee_currency: 'EUR' } };
    const warnings: string[] = [];
    const entries = mapTransaction(odd, (warning) => warnings.push(warning.message));
    expect(entries.map((entry) => entry.kind)).toEqual(['trade', 'trade']);
    expect(warnings).toHaveLength(1);
  });

  it('maps unknown types to adjustment legs of the own side and reads numeric amounts', () => {
    const unknown: Transaction = {
      id: 'x1',
      type: 'airdrop_v2',
      status: 'completed',
      destination: { amount: 3, currency: 'dot', account: { type: 'revolut_x' } },
      created_date: 0,
    };
    expect(rows(mapTransaction(unknown))).toEqual([['x1:DOT', 'x1', 'adjustment', 'DOT', '3', null]]);
  });
});

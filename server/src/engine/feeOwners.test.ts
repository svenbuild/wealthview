import { describe, expect, it } from 'vitest';
import { entry, type EntrySpec } from './__fixtures__/builder';
import { feeOwners } from './feeOwners';

const at = (day: number) => `2026-05-${String(day).padStart(2, '0')}T10:00:00.000Z`;
const leg = (id: string, group: string, day: number, kind: EntrySpec['kind'], asset: string, amount: string, account = 'K') => entry({ id, group, account, time: at(day), kind, asset, amount });
const isMoney = (id: string) => ['CHF', 'USD', 'EUR'].includes(id);
const owners = (entries: ReturnType<typeof leg>[], links: Parameters<typeof feeOwners>[1] = []) =>
  Object.fromEntries([...feeOwners(entries, links, { isMoney })].map(([id, { owners: found, inPriceOf }]) => [id, { of: found.map((owner) => [owner.assetId, Number(owner.part.toFixed(6))]), inPrice: inPriceOf?.assetId ?? null }]));

describe('what a fee was paid for', () => {
  it('a card fee: what the money bought, the rest stays with the money', () => {
    expect(
      owners([
        leg('d', 'd', 1, 'deposit', 'CHF', '102'),
        leg('f', 'd', 1, 'fee', 'CHF', '-2'),
        ...[leg('b1', 'b', 2, 'trade', 'CHF', '-25'), leg('b2', 'b', 2, 'trade', 'BTC', '1')],
        ...[leg('c1', 'c', 3, 'trade', 'CHF', '-49'), leg('cf', 'c', 3, 'fee', 'CHF', '-1'), leg('c2', 'c', 3, 'trade', 'ETH', '1')],
      ]),
    ).toEqual({ f: { of: [['BTC', 0.25], ['ETH', 0.5]], inPrice: null }, cf: { of: [['ETH', 1]], inPrice: 'ETH' } });
  });

  it('the oldest money is spent first', () => {
    const paidIn = (name: string, day: number) => [leg(name, name, day, 'deposit', 'CHF', '51'), leg(`${name}f`, name, day, 'fee', 'CHF', '-1')];
    expect(owners([...paidIn('a', 1), ...paidIn('b', 2), leg('t1', 't', 3, 'trade', 'CHF', '-75'), leg('t2', 't', 3, 'trade', 'BTC', '1')])).toEqual({
      af: { of: [['BTC', 1]], inPrice: null },
      bf: { of: [['BTC', 0.5]], inPrice: null },
    });
  });

  it('a fee of the bank for a payment to the broker: the funds bought there, also after changing the money', () => {
    const entries = [
      leg('in', 'in', 1, 'deposit', 'CHF', '500', 'Bank'),
      leg('out', 'out', 2, 'withdrawal', 'CHF', '-90', 'Bank'),
      leg('fee', 'out', 2, 'fee', 'CHF', '-1', 'Bank'),
      // Booked by the broker before the bank names it.
      { ...leg('got', 'got', 2, 'deposit', 'CHF', '90', 'Depot'), time: '2026-05-02T08:00:00.000Z' },
      { ...leg('e1', 'e', 2, 'trade', 'CHF', '-90', 'Depot'), time: '2026-05-02T08:00:00.000Z' },
      { ...leg('e2', 'e', 2, 'trade', 'EUR', '100', 'Depot'), time: '2026-05-02T08:00:00.000Z' },
      leg('p1', 'p', 7, 'trade', 'EUR', '-70', 'Depot'),
      leg('p2', 'p', 7, 'trade', 'FUND', '1', 'Depot'),
    ];
    expect(owners(entries, [{ outEntryId: 'out', inEntryIds: ['got'], leftoverAs: 'none' }])).toEqual({ fee: { of: [['FUND', 0.7]], inPrice: null } });
  });

  it('what a transfer lost on its way goes on with it', () => {
    const entries = [leg('out', 'out', 1, 'withdrawal', 'CHF', '-101', 'Bank'), leg('in', 'in', 1, 'deposit', 'CHF', '100'), leg('b1', 'b', 2, 'trade', 'CHF', '-100'), leg('b2', 'b', 2, 'trade', 'BTC', '1')];
    expect(owners(entries, [{ outEntryId: 'out', inEntryIds: ['in'], leftoverAs: 'fee' }])).toEqual({ out: { of: [['BTC', 1]], inPrice: null } });
  });

  it('a sale leaves what is left after its fee, and that fee is no cost of what is bought next', () => {
    const entries = [
      ...[leg('s1', 's', 1, 'trade', 'ETH', '-1'), leg('s2', 's', 1, 'trade', 'CHF', '100'), leg('sf', 's', 1, 'fee', 'CHF', '-1')],
      ...[leg('d', 'd', 2, 'deposit', 'CHF', '51'), leg('df', 'd', 2, 'fee', 'CHF', '-1')],
      ...[leg('b1', 'b', 3, 'trade', 'CHF', '-149'), leg('b2', 'b', 3, 'trade', 'BTC', '1')],
    ];
    const found = feeOwners(entries, [], { isMoney });
    expect(found.get('sf')).toMatchObject({ ofSale: true, inPriceOf: { assetId: 'ETH' } });
    // 99 of the sale and all 50 that came in.
    expect(found.get('df')!.owners).toEqual([{ accountId: 'K', assetId: 'BTC', part: 1 }]);
  });

  it('a fee off the money that was changed goes on with all that is left of it', () => {
    const entries = [leg('x1', 'x', 1, 'trade', 'CHF', '-100'), leg('x2', 'x', 1, 'trade', 'USD', '110'), leg('xf', 'x', 1, 'fee', 'USD', '-1'), leg('b1', 'b', 2, 'trade', 'USD', '-109'), leg('b2', 'b', 2, 'trade', 'BTC', '1')];
    expect(owners(entries)).toEqual({ xf: { of: [['BTC', 1]], inPrice: 'CHF' } });
  });

  it('at a bank it ends: the money mixes with everything else there', () => {
    const entries = [
      ...[leg('d', 'd', 1, 'deposit', 'CHF', '102'), leg('f', 'd', 1, 'fee', 'CHF', '-2')],
      ...[leg('out', 'out', 2, 'withdrawal', 'CHF', '-100'), leg('in', 'in', 2, 'deposit', 'CHF', '99', 'Bank')],
      ...[leg('b1', 'b', 3, 'trade', 'CHF', '-99', 'Bank'), leg('b2', 'b', 3, 'trade', 'FUND', '1', 'Bank')],
    ];
    const found = feeOwners(entries, [{ outEntryId: 'out', inEntryIds: ['in'], leftoverAs: 'fee' }], { isMoney, isBank: (id) => id === 'Bank' });
    expect(found.get('f')!.owners).toEqual([]);
    expect(found.get('out')!.owners).toEqual([{ accountId: 'Bank', assetId: 'CHF', part: 1 }]);
  });

  it('belongs to what the bank names, once that is known here', () => {
    const entries = [leg('out', 'out', 1, 'withdrawal', 'CHF', '-90', 'Bank'), { ...leg('fee', 'out', 1, 'fee', 'CHF', '-2', 'Bank'), ofAsset: 'FUND' }];
    expect(feeOwners(entries, [], { isMoney }).get('fee')!.owners).toEqual([{ accountId: 'Bank', assetId: 'FUND', part: 1 }]);
    const held = [...entries, leg('x', 'x', 2, 'deposit', 'FUND', '1', 'Depot')];
    expect(feeOwners(held, [], { isMoney }).get('fee')!.owners).toEqual([{ accountId: 'Depot', assetId: 'FUND', part: 1 }]);
    expect(feeOwners(entries, [], { isMoney, isKnown: () => false }).get('fee')!.owners).toEqual([]);
  });

  it('a fee in a coin belongs to the coin, one of a sale to what was sold, one of an account to nothing', () => {
    expect(
      owners([
        leg('r', 'r', 1, 'income', 'ETH', '1'),
        leg('rf', 'r', 1, 'fee', 'ETH', '-0.1'),
        ...[leg('s1', 's', 2, 'trade', 'ETH', '-0.5'), leg('s2', 's', 2, 'trade', 'CHF', '100'), leg('sf', 's', 2, 'fee', 'CHF', '-1')],
        leg('year', 'year', 3, 'fee', 'CHF', '-5'),
      ]),
    ).toEqual({ rf: { of: [['ETH', 1]], inPrice: null }, sf: { of: [['ETH', 1]], inPrice: 'ETH' }, year: { of: [], inPrice: null } });
  });
});

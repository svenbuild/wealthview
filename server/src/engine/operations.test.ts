import type { Entry } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import { operationsOf } from './operations';

let count = 0;
const entry = (accountId: string, groupId: string, time: string, kind: Entry['kind'], assetId: string, amount: string): Entry => {
  const id = `${groupId}/${kind}/${String(count++).padStart(3, '0')}`;
  return { id, accountId, externalId: id, time: `2026-03-${time}.000Z`, groupId, kind, assetId, amount, txHash: null, quoteChf: null, note: null };
};
const corrected = new Map<string, Entry['kind']>();
const run = (entries: Entry[], links: [Entry, Entry][] = []) =>
  operationsOf(
    [...entries].sort((a, b) => a.time.localeCompare(b.time)),
    {
      kindOf: (item) => corrected.get(item.id) ?? item.kind,
      transferOf: (id) => links.flatMap(([out, into]) => (out.id === id ? [into.id] : into.id === id ? [out.id] : [])),
      isMoney: (asset) => ['CHF', 'EUR'].includes(asset),
      accountKind: (account) => (account === 'bank' || account === 'broker' ? 'bank' : account === 'futures' ? 'futures' : 'other'),
    },
  );
const sizes = (entries: Entry[], links: [Entry, Entry][] = []) => run(entries, links).map((operation) => operation.entries.length);

const deposit = (group: string, time: string, amount = '60', fee = '-2.5') => [entry('exchange', group, time, 'deposit', 'CHF', amount), entry('exchange', group, time, 'fee', 'CHF', fee)];
const buy = (group: string, time: string, paid = '-57.5') => [entry('exchange', group, time, 'trade', 'CHF', paid), entry('exchange', group, time, 'trade', 'BTC', '0.001')];

describe('operations', () => {
  it('makes one of a purchase, the deposit that paid it with its fee, and the payment at the bank', () => {
    const card = entry('bank', 'card', '02T00:00:00', 'withdrawal', 'CHF', '-60');
    const paid = deposit('d1', '01T10:20:32');
    const operations = run([card, ...paid, ...buy('t1', '01T10:20:33')], [[card, paid[0]!]]);
    expect(operations.map((operation) => operation.entries.length)).toEqual([5]);
    // The bank names a day only, and a later one: the trade says when it was.
    expect(operations[0]!.time).toBe('2026-03-01T10:20:33.000Z');
  });

  it('counts a fee in the trade too', () => {
    expect(sizes([...deposit('d1', '01T10:20:32'), ...buy('t1', '01T10:20:33', '-57'), entry('exchange', 't1', '01T10:20:33', 'fee', 'CHF', '-0.5')])).toEqual([5]);
  });

  it('gives every purchase its own deposit, and none to one long after or over another amount', () => {
    expect(sizes([...deposit('d1', '01T10:20:32'), ...buy('t1', '01T10:20:33'), ...deposit('d2', '02T10:20:32'), ...buy('t2', '02T10:20:33')])).toEqual([4, 4]);
    expect(sizes([...deposit('d1', '01T10:20:32'), ...buy('t1', '01T10:20:33'), ...buy('t2', '01T10:20:34')])).toEqual([2, 4]);
    expect(sizes([...deposit('d1', '01T10:20:32'), ...buy('t1', '01T10:24:33')])).toEqual([2, 2]);
    expect(sizes([...deposit('d1', '01T10:20:32'), ...buy('t1', '01T10:20:33', '-57')])).toEqual([2, 2]);
  });

  it('follows changed money into the purchase', () => {
    const change = [entry('broker', 'c', '01T10:00:00', 'trade', 'CHF', '-94'), entry('broker', 'c', '01T10:00:00', 'trade', 'EUR', '100')];
    const fund = [entry('broker', 'f', '01T10:00:30', 'trade', 'EUR', '-100'), entry('broker', 'f', '01T10:00:30', 'trade', 'FUND', '2')];
    expect(sizes([entry('broker', 'd', '01T10:00:00', 'deposit', 'CHF', '94'), ...change, ...fund])).toEqual([5]);
  });

  it('keeps a withdrawal that paid several deposits apart', () => {
    const out = entry('bank', 'o', '01T10:00:00', 'withdrawal', 'CHF', '-10');
    const into = ['a', 'b'].map((group) => entry('exchange', group, '01T11:00:00', 'deposit', 'CHF', '5'));
    expect(sizes([out, ...into], into.map((item) => [out, item]))).toEqual([1, 1, 1]);
  });

  it('adds the rewards of a day up, but no interest of a bank', () => {
    const reward = (account: string, asset: string, day: string) => [entry(account, `${asset}${day}`, `${day}T19:05:00`, 'income', asset, '1'), entry(account, `${asset}${day}`, `${day}T19:05:00`, 'fee', asset, '-0.1')];
    expect(sizes([...reward('exchange', 'DOT', '01'), ...reward('exchange', 'SOL', '01'), ...reward('exchange', 'DOT', '02')])).toEqual([2, 4]);
    expect(sizes([entry('bank', 'i1', '01T00:00:00', 'income', 'CHF', '1'), entry('bank', 'i2', '01T00:00:00', 'income', 'CHF', '2')])).toEqual([1, 1]);
  });

  it('adds the costs of the futures of a day up; collateral and the position stay rows of their own', () => {
    const futures = (group: string, kind: Entry['kind'], asset: string, amount: string) => entry('futures', group, '01T09:00:00', kind, asset, amount);
    expect(
      sizes([futures('a', 'adjustment', 'USD', '-0.01'), futures('b', 'fee', 'CHF', '-0.02'), futures('c', 'trade', 'CHF', '-1'), futures('c', 'trade', 'USD', '1.2'), futures('d', 'deposit', 'CHF', '50'), futures('e', 'adjustment', 'KRAKEN-FUTURES:PF_XBTUSD', '0.01')]).sort(),
    ).toEqual([1, 1, 4]);
  });

  it('gives two savings plans of one day and amount their own payment', () => {
    const plan = (id: string, asset: string) => [entry('broker', `bank:${id}`, '01T00:00:00', 'deposit', 'CHF', '50'), entry('broker', `bank:${id}:buy`, '01T00:00:00', 'trade', 'CHF', '-50'), entry('broker', `bank:${id}:buy`, '01T00:00:00', 'trade', asset, '1')];
    const [a, b] = [plan('A', 'FUND-A'), plan('B', 'FUND-B')];
    const operations = run([b[0]!, a[0]!, ...a.slice(1), ...b.slice(1)]);
    for (const { entries } of operations) expect(new Set(entries.map((item) => item.groupId.split(':')[1])).size).toBe(1);
  });

  it('takes a reward the user calls a deposit out of the day', () => {
    const [first, second] = ['DOT', 'SOL'].map((asset) => entry('exchange', asset, '01T19:05:00', 'income', asset, '1'));
    corrected.set(first!.id, 'deposit');
    expect(sizes([first!, second!])).toEqual([1, 1]);
    corrected.clear();
  });

  it('keeps a sale and the purchase after it apart', () => {
    const sale = [entry('exchange', 's', '01T10:25:00', 'trade', 'DOT', '-10'), entry('exchange', 's', '01T10:25:00', 'trade', 'CHF', '100')];
    expect(sizes([...sale, ...buy('t', '01T10:25:30', '-100')])).toEqual([2, 2]);
  });

  it('leaves out what is over 0.00', () => {
    expect(sizes([entry('bank', 'check', '01T00:00:00', 'withdrawal', 'CHF', '0')])).toEqual([]);
  });
});

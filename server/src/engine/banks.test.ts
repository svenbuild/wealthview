// Transfers a bank names (pairHint), and money at a bank that goes below zero for a while.
import { describe, expect, it } from 'vitest';
import { pairHint, type Account, type SourceKind } from '@wealthview/shared';
import { ASSETS, entry, positionsOn, type EntrySpec } from './__fixtures__/builder';
import type { EngineEntry } from './index';
import { replay } from './replay';

const KINDS: Record<string, SourceKind> = { Privat: 'raiffeisen', Sparen: 'raiffeisen', Fonds: 'raiffeisen', Revolut: 'revolut', Shared: 'revolut', X: 'revolutx', K: 'kraken' };
const accounts = Object.entries(KINDS).map(([id, kind]): Account => ({ id, sourceId: kind, externalId: `iban-${id}`, name: id, type: ['kraken', 'revolutx'].includes(kind) ? 'exchange' : 'bank', chain: null, backfillComplete: true }));
const places = new Map(accounts.map(({ id, externalId }) => [id, { kind: KINDS[id]!, externalId }]));

const move = (id: string, account: string, time: string, amount: string, pair?: string, more: Partial<EntrySpec> = {}): EngineEntry => ({
  ...entry({ id, account, time, kind: amount.startsWith('-') ? 'withdrawal' : 'deposit', asset: 'CHF', amount, ...more }),
  pair: pair ?? null,
});
const start = move('start', 'Privat', '2026-05-01T00:00:00Z', '1000');

function match(entries: EngineEntry[], decided: [string, string][] = [], state: 'rejected' | 'confirmed' = 'rejected') {
  const userLinks = decided.map(([outEntryId, inEntryId]) => ({ outEntryId, inEntryId, state }));
  const result = replay({ currency: 'CHF', today: '2026-05-10', assets: ASSETS, accounts, places, entries: [start, ...entries], userLinks, prices: [{ assetId: 'BTC', day: '2026-05-01', price: 100 }], latest: [] });
  const links = result.meta.autoLinks.map((link) => [link.outEntryId, link.inEntryIds[0], link.leftover]);
  const flows = result.flows.filter((flow) => flow.entryId !== 'start').map((flow) => [flow.entryId, flow.kind, flow.value]);
  return { result, links, flows, on: (day: string) => positionsOn(result, day) };
}
const card = pairHint('revolut', '5555');
const topUp = pairHint(null, '5555');

describe('transfers a bank names', () => {
  it('pairs a card payment with the top-up by the same card; what is missing is a fee', () => {
    const { links, flows, on } = match([move('out', 'Privat', '2026-05-02T10:00:00Z', '-103.45', card), move('in', 'Revolut', '2026-05-02T10:30:00Z', '100', topUp)]);
    expect(links).toEqual([['out', 'in', '3.45']]);
    expect(flows).toEqual([['out', 'fee_bank', 3.45]]);
    expect(on('2026-05-02')).toMatchObject({ 'Privat|CHF': { quantity: '896.55' }, 'Revolut|CHF': { quantity: '100' } });
  });

  it.each([
    ['another card', move('in', 'Revolut', '2026-05-02T10:30:00Z', '100', pairHint(null, '7777'))],
    ['money from somebody else', move('in', 'Revolut', '2026-05-02T10:30:00Z', '100')],
    ['another bank', move('in', 'Sparen', '2026-05-02T10:30:00Z', '100')],
    ['more than two days', move('in', 'Revolut', '2026-05-05T10:30:00Z', '100', topUp)],
    ['more than was sent', move('in', 'Revolut', '2026-05-02T10:30:00Z', '103.3', topUp)],
    ['much less than was sent', move('in', 'Revolut', '2026-05-02T10:30:00Z', '90', topUp)],
  ])('leaves %s alone', (_name, other) => {
    const { links, flows, result } = match([move('out', 'Privat', '2026-05-02T10:00:00Z', '-100', card), other]);
    expect(links).toEqual([]);
    expect(flows).toHaveLength(2);
    expect(result.meta.reviewCandidates).toEqual([]);
  });

  it('takes the account the bank names, whatever the ids', () => {
    // The same amount goes from Privat to Fonds and from Sparen to Privat on one day.
    const entries = (first: string, second: string) => [
      move(first, 'Privat', '2026-05-02T00:00:00Z', '-100', pairHint('raiffeisen', null, 'iban-Fonds')),
      move('to-fonds', 'Fonds', '2026-05-02T00:00:00Z', '100', pairHint('raiffeisen', null, 'iban-Privat')),
      move(second, 'Sparen', '2026-05-02T00:00:00Z', '-100', pairHint('raiffeisen', null, 'iban-Privat')),
      move('to-privat', 'Privat', '2026-05-02T00:00:00Z', '100', pairHint('raiffeisen', null, 'iban-Sparen')),
      move('saved', 'Sparen', '2026-05-01T00:00:00Z', '100'),
    ];
    for (const [first, second] of [['a', 'b'], ['b', 'a']] as const) {
      expect(match(entries(first, second)).links.sort()).toEqual([[first, 'to-fonds', '0'], [second, 'to-privat', '0']].sort());
    }
  });

  it('waits over a weekend for a transfer', () => {
    const entries = (time: string) => [move('friday', 'Privat', '2026-05-01T00:00:00Z', '-500', pairHint('kraken')), move('k', 'K', time, '500')];
    expect(match(entries('2026-05-04T08:00:00Z')).links).toEqual([['friday', 'k', '0']]);
    expect(match(entries('2026-05-07T08:00:00Z')).links).toEqual([]);
  });

  it('prefers the same amount to a closer one with a fee', () => {
    const { links } = match([
      move('a', 'Privat', '2026-05-02T09:30:00Z', '-108.2', card),
      move('b', 'Privat', '2026-05-02T09:30:00Z', '-100', card),
      move('x', 'Revolut', '2026-05-02T10:00:00Z', '100', topUp),
      move('y', 'Revolut', '2026-05-02T10:30:00Z', '108.2', topUp),
    ]);
    expect(links).toEqual([['a', 'y', '0'], ['b', 'x', '0']]);
  });

  it('finds an exchange by the bank\'s text alone, in both directions, and a rejected pair stays apart', () => {
    const entries = [
      move('to-k', 'Privat', '2026-05-02T10:00:00Z', '-50', pairHint('kraken', '5555')),
      move('k', 'K', '2026-05-02T12:00:00Z', '48.5'),
      move('from-x', 'X', '2026-05-03T10:00:00Z', '-20'),
      move('got', 'Revolut', '2026-05-03T10:00:00Z', '20', pairHint('revolutx')),
      move('x-start', 'X', '2026-05-01T10:00:00Z', '20'),
    ];
    expect(match(entries).links).toEqual([['to-k', 'k', '1.5'], ['from-x', 'got', '0']]);
    expect(match(entries, [['to-k', 'k']]).links).toEqual([['from-x', 'got', '0']]);
  });

  it('needs the word of both banks, and the card of a top-up', () => {
    // A purchase of 50 here and 50 from a friend there; 50 paid in by card and 50 taken from an exchange.
    const purchase = [move('shop', 'Revolut', '2026-05-02T10:00:00Z', '-50'), move('friend', 'Shared', '2026-05-02T12:00:00Z', '50', pairHint('revolut'))];
    expect(match(purchase).links).toEqual([]);
    const taken = [move('k-start', 'K', '2026-05-01T10:00:00Z', '50'), move('k', 'K', '2026-05-02T10:00:00Z', '-50'), move('card', 'Revolut', '2026-05-02T10:10:00Z', '50', topUp)];
    expect(match(taken).links).toEqual([]);
  });

  it('never pairs everyday amounts of a bank by their size', () => {
    const { links, result } = match([move('rent', 'Privat', '2026-05-02T10:00:00Z', '-20'), move('k', 'K', '2026-05-02T10:05:00Z', '20')]);
    expect(links).toEqual([]);
    expect(result.meta.reviewCandidates).toEqual([]);
  });
});

describe('money at a bank', () => {
  it('may go below zero until the bank books what covers it', () => {
    const { on, result } = match([
      move('early', 'Revolut', '2026-05-02T10:00:00Z', '-30'),
      move('later', 'Revolut', '2026-05-04T10:00:00Z', '100'),
    ]);
    expect(result.meta.oversold).toEqual([]);
    expect(on('2026-05-02')['Revolut|CHF']!.quantity).toBe('-30');
    expect(on('2026-05-04')['Revolut|CHF']!.quantity).toBe('70');
    const total = Object.values(on('2026-05-10')).reduce((sum, position) => sum + position.value!, 0);
    expect(total).toBeCloseTo(1070, 6);
  });

  it('is right on the day of the wage, in every order of the ids', () => {
    // 20 there, 1000 wage, 500 to the savings and a purchase, all booked on one day. All banks together held 20 before.
    const day = '2026-05-02T00:00:00Z';
    const names = ['a', 'b', 'c', 'd'];
    for (const [w, o, i, p] of names.flatMap((_, turn) => [names.map((_name, k) => names[(k + turn) % 4]!), names.map((_name, k) => names[(turn - k + 4) % 4]!)])) {
      const result = replay({
        currency: 'CHF', today: '2026-05-10', assets: ASSETS, accounts, places, userLinks: [], prices: [], latest: [],
        entries: [
          { ...start, amount: '20' },
          move(w!, 'Privat', day, '1000'),
          move(o!, 'Privat', day, '-500', pairHint('raiffeisen', null, 'iban-Sparen')),
          move(i!, 'Sparen', day, '500', pairHint('raiffeisen', null, 'iban-Privat')),
          move(p!, 'Privat', day, '-30'),
        ],
      });
      expect(positionsOn(result, '2026-05-02')).toMatchObject({ 'Privat|CHF': { quantity: '490', value: 490 }, 'Sparen|CHF': { quantity: '500', value: 500 } });
    }
  });

  it('may be less than nothing over all accounts, without a gain or loss', () => {
    // 1000 there, 1200 spent before the wage of 300 comes.
    const { result, on } = match([move('spent', 'Privat', '2026-05-02T00:00:00Z', '-1200'), move('wage', 'Privat', '2026-05-04T00:00:00Z', '300')]);
    expect(on('2026-05-02')['Privat|CHF']).toEqual({ quantity: '-200', value: -200, cost: -200 });
    expect(on('2026-05-04')['Privat|CHF']).toEqual({ quantity: '100', value: 100, cost: 100 });
    expect(result.realized.reduce((sum, event) => sum + event.pnl, 0)).toBe(0);
    expect(result.meta.oversold).toEqual([]);
  });

  it('takes no gain out of a debt in euros that is nearly paid back at another rate', () => {
    const eur = (id: string, day: number, amount: string) => move(id, 'Privat', `2026-05-0${day}T00:00:00Z`, amount, undefined, { asset: 'EUR' });
    const result = replay({
      currency: 'CHF', today: '2026-05-10', assets: ASSETS, accounts, places, userLinks: [], latest: [],
      entries: [eur('a', 1, '100'), eur('b', 2, '-300'), eur('c', 3, '199'), eur('d', 4, '-150'), eur('e', 5, '500')],
      prices: [{ assetId: 'EUR', day: '2026-05-01', price: 0.92 }, { assetId: 'EUR', day: '2026-05-03', price: 0.93 }],
    });
    expect(result.realized.reduce((sum, event) => sum + event.pnl, 0)).toBeCloseTo(0, 6);
    const { value, cost } = positionsOn(result, '2026-05-10')['Privat|EUR']!;
    expect(value! - cost).toBeCloseTo(-1.99, 1);
  });

  it('arrives before it is spent although the other bank names the payment later', () => {
    // Booked on the 4th without a time, on the exchange since the 2nd, where it bought a coin at once.
    const { result, on } = match([
      move('out', 'Privat', '2026-05-04T00:00:00Z', '-100', pairHint('kraken')),
      move('in', 'K', '2026-05-02T10:00:00Z', '100'),
      move('buy-chf', 'K', '2026-05-02T10:01:00Z', '-100', undefined, { kind: 'trade', group: 'buy' }),
      move('buy-btc', 'K', '2026-05-02T10:01:00Z', '1', undefined, { kind: 'trade', group: 'buy', asset: 'BTC' }),
    ]);
    expect(result.meta.oversold).toEqual([]);
    expect(on('2026-05-02')).toMatchObject({ 'Privat|CHF': { quantity: '900' }, 'K|BTC': { quantity: '1', cost: 100 } });
    expect(result.meta.invalidReturnDays).toEqual([]);
  });

  it('pays for what is bought in the same second', () => {
    const at = '2026-05-02T10:00:00Z';
    const { result, on } = match([
      move('out', 'Privat', at, '-100', pairHint('revolutx')),
      move('in', 'X', at, '100'),
      move('buy-chf', 'X', at, '-100', undefined, { kind: 'trade', group: 'buy' }),
      move('buy-btc', 'X', at, '1', undefined, { kind: 'trade', group: 'buy', asset: 'BTC' }),
    ]);
    expect(result.meta.oversold).toEqual([]);
    expect(on('2026-05-02')['X|CHF']).toBeUndefined();
    expect(on('2026-05-02')).toMatchObject({ 'Privat|CHF': { quantity: '900' }, 'X|BTC': { quantity: '1' } });
  });

  it('pays for it as well when the user paired the two by hand', () => {
    const at = '2026-05-02T10:00:00Z';
    const { result } = match([
      move('out', 'Privat', at, '-100'),
      move('in', 'X', at, '100'),
      move('buy-chf', 'X', at, '-100', undefined, { kind: 'trade', group: 'buy' }),
      move('buy-btc', 'X', at, '1', undefined, { kind: 'trade', group: 'buy', asset: 'BTC' }),
    ], [['out', 'in']], 'confirmed');
    expect(result.meta.oversold).toEqual([]);
  });

  it('still reports an exchange that gave away more than it had', () => {
    const { result } = match([move('out', 'K', '2026-05-02T10:00:00Z', '-100')]);
    expect(result.meta.oversold).toMatchObject([{ accountId: 'K', quantity: '100' }]);
  });
});

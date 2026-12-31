// A recompute that goes on from the run before must give exactly what a full run gives, whatever changed in between.
import { describe, expect, it } from 'vitest';
import { dayRange, type TransferLink } from '@wealthview/shared';
import { mulberry32 as randomFrom } from '../demo/random';
import { ACCOUNTS, ASSETS, entry, type EntrySpec } from './__fixtures__/builder';
import { recompute, type EngineInput, type EngineResult } from './index';

const DAYS = dayRange('2025-01-01', '2025-08-31');
const COINS = ['BTC', 'ETH', 'SOL', 'TOKEN'];
const PLACES = ['A', 'B', 'K', 'W', 'V'];

/** A made-up portfolio whose parts the test changes one by one. */
function world(seed: number) {
  const random = randomFrom(seed);
  const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)]!;
  const day = () => pick(DAYS);
  const time = (of = day()) => `${of}T${String(Math.floor(random() * 24)).padStart(2, '0')}:${String(Math.floor(random() * 60)).padStart(2, '0')}:00.000Z`;
  let serial = 0;
  const specs: EntrySpec[] = [];
  const add = (spec: Omit<EntrySpec, 'id'>) => specs.push({ id: `e${String(serial++).padStart(5, '0')}`, ...spec });
  const amount = (max: number) => (0.01 + random() * max).toFixed(4);
  const addSome = (count: number) => {
    for (let index = 0; index < count; index++) {
      const account = pick(PLACES);
      const coin = pick(COINS);
      const group = `g${serial}`;
      const at = time();
      const kind = Math.floor(random() * 7);
      if (kind < 2) add({ account, time: at, kind: pick(['deposit', 'income', 'adjustment']), asset: pick(['CHF', 'EUR', ...COINS]), amount: amount(kind ? 5 : 900) });
      else if (kind === 2) add({ account, time: at, kind: pick(['withdrawal', 'fee', 'adjustment']), asset: coin, amount: `-${amount(2)}` });
      else if (kind < 5) {
        const [give, get] = kind === 3 ? ['CHF', coin] : [coin, pick(['CHF', 'ETH'])];
        add({ group, account, time: at, kind: 'trade', asset: give, amount: `-${amount(3)}`, quoteChf: random() < 0.2 ? 50 : undefined });
        add({ group, account, time: at, kind: 'trade', asset: get, amount: amount(3) });
        if (random() < 0.7) add({ group, account, time: at, kind: 'fee', asset: get, amount: '-0.001' });
      } else if (kind === 5) {
        const sent = amount(2);
        const hash = random() < 0.5 ? `h${serial}` : undefined;
        const other = pick(PLACES.filter((place) => place !== account));
        add({ group, account, time: at, kind: 'withdrawal', asset: coin, amount: `-${sent}`, txHash: hash });
        add({ account: other, time: new Date(Date.parse(at) + random() * 200 * 3_600_000).toISOString(), kind: 'deposit', asset: coin, amount: sent, txHash: hash });
      } else {
        const moved = amount(1);
        add({ group, account, time: at, kind: 'internal', asset: coin, amount: `-${moved}` });
        add({ group, account, time: at, kind: 'internal', asset: coin, amount: random() < 0.6 ? moved : '0.5' });
      }
    }
  };
  addSome(130);
  const prices: Record<string, Map<string, number>> = {};
  for (const [asset, start] of [['EUR', 0.95], ['BTC', 60_000], ['ETH', 2_500], ['SOL', 130]] as const) {
    let price: number = start;
    prices[asset] = new Map();
    // The first price of SOL comes late: held without one until then.
    for (const of of DAYS) {
      price *= Math.exp((random() - 0.5) * 0.08);
      if (random() < 0.9 && (asset !== 'SOL' || of > '2025-02-20')) prices[asset]!.set(of, price);
    }
  }
  const state = { today: '2025-07-15', links: [] as TransferLink[], latest: new Map([['BTC', 61_000], ['ETH', 2_600]]), wallets: new Set(['W', 'V']) };

  const changes: Record<string, () => void> = {
    nothing: () => {},
    quotes: () => state.latest.set('BTC', 50_000 + random() * 20_000),
    'a new quote for a coin without one': () => state.latest.set('TOKEN', random() * 5),
    'the next day': () => (state.today = DAYS[Math.min(DAYS.indexOf(state.today) + 1 + Math.floor(random() * 9), DAYS.length - 1)]!),
    'a day back': () => (state.today = DAYS[Math.max(DAYS.indexOf(state.today) - 1, 0)]!),
    'new entries': () => addSome(1 + Math.floor(random() * 3)),
    'an entry gone': () => void specs.splice(Math.floor(random() * specs.length), 1),
    'an amount': () => void specs.splice(Math.floor(random() * specs.length), 1, { ...pick(specs), id: `e9${serial++}`, amount: amount(4) }),
    'a manual value': () => {
      const at = Math.floor(random() * specs.length);
      specs[at] = { ...specs[at]!, override: random() < 0.5 ? undefined : Math.round(random() * 1000) };
    },
    'a price of an old day': () => prices.ETH!.set(day(), 2_000 + random() * 900),
    'a price gone': () => prices.EUR!.delete(day()),
    'the prices of a coin gone': () => prices.SOL!.clear(),
    'a user link': () => {
      const out = pick(specs.filter((spec) => spec.kind === 'withdrawal'));
      const into = specs.find((spec) => spec.kind === 'deposit' && spec.asset === out.asset && spec.account !== out.account);
      if (into) state.links = [{ outEntryId: out.id, inEntryId: into.id, state: random() < 0.6 ? 'confirmed' : 'rejected' }];
    },
    'another kind of account': () => void (state.wallets.delete('V') || state.wallets.add('V')),
  };
  const input = (): EngineInput => ({
    currency: 'CHF',
    today: state.today,
    assets: ASSETS,
    accounts: ACCOUNTS.map((account) => (account.id === 'W' || account.id === 'V' ? { ...account, type: state.wallets.has(account.id) ? 'wallet' : 'exchange' } : account)),
    entries: specs.map(entry),
    userLinks: state.links,
    prices: Object.entries(prices).flatMap(([assetId, days]) => [...days].sort().filter(([of]) => of <= state.today).map(([of, price]) => ({ assetId, day: of, price }))),
    latest: [...state.latest].map(([assetId, price]) => ({ assetId, price, time: `${state.today}T10:00:00.000Z` })),
  });
  return { random, changes, input };
}

/** Everything but the state for the next run. */
const numbers = ({ currency, positions, realized, flows, meta }: EngineResult) => ({ currency, positions, realized, flows, meta });

describe('a recompute that goes on from the run before', () => {
  it.each(Array.from({ length: 12 }, (_, index) => index + 1))('equals a full run after every change (portfolio %i)', (seed) => {
    const { random, changes, input } = world(seed);
    let previous = recompute(input());
    const names = Object.keys(changes);
    for (let step = 0; step < 25; step++) {
      const name = step < names.length ? names[step]! : names[Math.floor(random() * names.length)]!;
      changes[name]!();
      const now = input();
      const next = recompute(now, previous);
      expect(numbers(next), `${step}: ${name}`).toEqual(numbers(recompute(input())));
      previous = next;
    }
  });

  it('takes the days before the change over instead of computing them again', () => {
    const { input } = world(3);
    const first = recompute(input());
    const again = recompute(input(), first);
    const last = again.table!.days.length - 1;
    // The lines of every day but the last are the very same objects.
    expect(again.table!.lines.slice(0, again.table!.starts[last]).every((line, row) => line === first.table!.lines[row])).toBe(true);
    expect(numbers(again)).toEqual(numbers(first));
  });

  it('never goes on from a run of the other currency', () => {
    const { input } = world(5);
    const chf = recompute(input());
    const usd = { ...input(), currency: 'USD' as const };
    expect(numbers(recompute(usd, chf))).toEqual(numbers(recompute({ ...usd, entries: [...usd.entries] })));
  });
});

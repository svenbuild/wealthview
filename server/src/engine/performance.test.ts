// Random histories: recompute speed (DESIGN.md 2.1: < 2 s for 20k entries) and properties that must hold for any input.
import { describe, expect, it } from 'vitest';
import { dayRange } from '@wealthview/shared';
import { mulberry32 } from '../demo/random';
import { ACCOUNTS, ASSETS, cpuTimeOf, entry, run } from './__fixtures__/builder';
import type { Ledger } from './costBasis';
import { recompute, type EngineEntry, type EnginePrice, type EngineResult } from './index';
import { matchTransfers } from './transfers';

const DAYS = dayRange('2023-01-01', '2025-12-31');
const CRYPTO = ['BTC', 'ETH', 'SOL'];
const EXCHANGES = ['A', 'B', 'K'];
const WALLETS = ['W', 'V'];

/** A random but plausible history with about `legs` entries, plus daily prices (EUR, BTC, ETH, SOL; TOKEN unpriced). */
function randomHistory(legs: number, seed: number): { entries: EngineEntry[]; prices: EnginePrice[] } {
  const random = mulberry32(seed);
  const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)]!;
  const start: Record<string, number> = { EUR: 0.95, BTC: 30_000, ETH: 2_000, SOL: 50 };
  const prices: EnginePrice[] = [];
  for (const [assetId, first] of Object.entries(start)) {
    let price = first;
    for (const day of DAYS) {
      price *= Math.exp((random() - 0.5) * 0.06);
      prices.push({ assetId, day, price });
    }
  }
  const priceOf = (assetId: string, day: string) => (assetId === 'CHF' ? 1 : prices.find((item) => item.assetId === assetId && item.day === day)?.price ?? 1);
  const entries: EngineEntry[] = [];
  let n = 0;
  const add = (spec: Omit<Parameters<typeof entry>[0], 'id'>) => entries.push(entry({ id: `e${String(n++).padStart(6, '0')}`, ...spec }));
  const quantity = (chf: number, assetId: string, day: string) => (chf / priceOf(assetId, day)).toFixed(8);
  while (entries.length < legs) {
    const day = pick(DAYS);
    const time = `${day}T${String(Math.floor(random() * 24)).padStart(2, '0')}:${String(Math.floor(random() * 60)).padStart(2, '0')}:00.000Z`;
    const exchange = pick(EXCHANGES);
    const coin = pick(CRYPTO);
    const chf = Math.round(50 + random() * 5_000);
    const group = `g${n}`;
    switch (Math.floor(random() * 8)) {
      case 0:
        add({ account: exchange, time, kind: 'deposit', asset: pick(['CHF', 'EUR']), amount: String(chf) });
        break;
      case 1:
      case 2:
        add({ group, account: exchange, time, kind: 'trade', asset: 'CHF', amount: `-${chf}` });
        add({ group, account: exchange, time, kind: 'trade', asset: coin, amount: quantity(chf, coin, day) });
        add({ group, account: exchange, time, kind: 'fee', asset: 'CHF', amount: `-${(chf * 0.002).toFixed(2)}` });
        break;
      case 3:
        add({ group, account: exchange, time, kind: 'trade', asset: coin, amount: `-${quantity(chf, coin, day)}` });
        add({ group, account: exchange, time, kind: 'trade', asset: 'CHF', amount: String(chf) });
        add({ group, account: exchange, time, kind: 'fee', asset: 'CHF', amount: `-${(chf * 0.002).toFixed(2)}` });
        break;
      case 4: {
        const other = pick(CRYPTO.filter((item) => item !== coin));
        add({ group, account: pick([...EXCHANGES, ...WALLETS]), time, kind: 'trade', asset: coin, amount: `-${quantity(chf, coin, day)}` });
        add({ group, account: entries.at(-1)!.accountId, time, kind: 'trade', asset: other, amount: quantity(chf * 0.998, other, day) });
        add({ group, account: entries.at(-1)!.accountId, time, kind: 'fee', asset: other, amount: `-${quantity(chf * 0.001, other, day)}` });
        break;
      }
      case 5: {
        // Transfer exchange -> wallet, sometimes with a hash on both sides, sometimes on the wallet only.
        const amount = quantity(chf, coin, day);
        const hash = `h${n}`;
        add({ group, account: exchange, time, kind: 'withdrawal', asset: coin, amount: `-${amount}`, txHash: random() < 0.5 ? hash : undefined });
        add({ account: pick(WALLETS), time: new Date(Date.parse(time) + random() * 7_200_000).toISOString(), kind: 'deposit', asset: coin, amount, txHash: hash });
        break;
      }
      case 6:
        add({ account: pick([...EXCHANGES, ...WALLETS]), time, kind: 'income', asset: random() < 0.05 ? 'TOKEN' : coin, amount: quantity(chf / 100, coin, day) });
        break;
      default:
        add({ account: pick(WALLETS), time, kind: random() < 0.5 ? 'fee' : 'withdrawal', asset: coin, amount: `-${quantity(chf / 10, coin, day)}` });
    }
  }
  return { entries, prices };
}

function recomputeRandom(entries: EngineEntry[], prices: EnginePrice[]): EngineResult {
  return recompute({ currency: 'CHF', today: '2025-12-31', assets: ASSETS, accounts: ACCOUNTS, entries, userLinks: [], prices, latest: [] });
}

describe('dense unmatched history', () => {
  it('searches groups of withdrawals for 5k deposits in less than 2 s', () => {
    // A withdrawal every 4.1 h and a deposit every 4th one, never matching one by one: each deposit has 12 withdrawals
    // in the 48 h before it, the most the group search looks at.
    const random = mulberry32(11);
    const entries: EngineEntry[] = [];
    for (let index = 0; index < 16_000; index++) {
      const time = new Date(Date.parse('2024-01-01T00:00:00Z') + index * 4.1 * 3_600_000).toISOString();
      entries.push(entry({ id: `w${index}`, account: 'A', time, kind: 'withdrawal', asset: 'BTC', amount: `-${(0.1 + random()).toFixed(8)}` }));
      // Deposits of 2 to 2.5 are reached by many sets of the about 0.6 withdrawals: the search really runs.
      if (index % 4 === 0) entries.push(entry({ id: `d${index}`, account: 'W', time, kind: 'deposit', asset: 'BTC', amount: (2 + random() / 2).toFixed(8) }));
    }
    const { result, ms } = cpuTimeOf(() => matchTransfers(entries, []));
    expect(result.reviewCandidates.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(2_000);
  });
});

describe('crowded transaction', () => {
  it('settles 100 split payouts of 5 accounts under one hash in less than 2 s', () => {
    // Every deposit is the sum of two withdrawals of one account; with 40 withdrawals in each of 5 accounts nothing can
    // be told apart, so all of it is asked. The group rules must not repeat their work for every question.
    const random = mulberry32(5);
    const entries: EngineEntry[] = [];
    for (let index = 0; index < 100; index++) {
      const [first, second] = [0.1 + random(), 0.1 + random()];
      const account = ['A', 'B', 'K', 'W', 'V'][index % 5]!;
      const leg = (suffix: string, amount: number) => entry({ id: `o${index}${suffix}`, account, time: '2025-01-02T10:00:00Z', kind: 'withdrawal', asset: 'BTC', amount: `-${amount.toFixed(8)}`, txHash: 'btc:crowd' });
      entries.push(leg('a', first), leg('b', second));
      entries.push(entry({ id: `d${index}`, account: 'T', time: '2025-01-02T10:05:00Z', kind: 'deposit', asset: 'BTC', amount: (first + second).toFixed(8), txHash: 'btc:crowd' }));
    }
    const { result, ms } = cpuTimeOf(() => matchTransfers(entries, []));
    expect(result.autoLinks).toEqual([]);
    expect(ms).toBeLessThan(2_000);
  });
});

describe('crowded batch of equal legs', () => {
  it('settles 200 legs of 0.001 and 100 deposits of 0.010 under one hash in less than 2 s', () => {
    const entries: EngineEntry[] = [];
    for (let index = 0; index < 200; index++) {
      entries.push(entry({ id: `l${index}`, account: 'A', time: '2025-01-02T10:00:00Z', kind: 'withdrawal', asset: 'ETH', amount: '-0.001', txHash: 'eth:legs' }));
    }
    for (let index = 0; index < 100; index++) {
      entries.push(entry({ id: `d${index}`, account: 'W', time: '2025-01-02T10:05:00Z', kind: 'deposit', asset: 'ETH', amount: '0.010', txHash: 'eth:legs' }));
    }
    const { ms } = cpuTimeOf(() => matchTransfers(entries, []));
    expect(ms).toBeLessThan(2_000);
  });
});

describe('equal small withdrawals that no set fits', () => {
  it('gives up on 1200 deposits quickly', () => {
    // 0.001 every 4.1 h, a deposit of 0.00600001 after every third one (no hashes): six legs come close, none fits.
    const entries: EngineEntry[] = [];
    for (let index = 0; index < 3_600; index++) {
      const time = new Date(Date.parse('2024-01-01T00:00:00Z') + index * 4.1 * 3_600_000).toISOString();
      entries.push(entry({ id: `w${index}`, account: 'A', time, kind: 'withdrawal', asset: 'BTC', amount: '-0.001' }));
      if (index % 3 === 0) entries.push(entry({ id: `d${index}`, account: 'W', time, kind: 'deposit', asset: 'BTC', amount: '0.00600001' }));
    }
    const { result, ms } = cpuTimeOf(() => matchTransfers(entries, []));
    expect(result.reviewCandidates).toEqual([]);
    expect(ms).toBeLessThan(1_000);
  });
});

describe('random histories', () => {
  it('recompute 20k entries in less than 2 s', () => {
    const { entries, prices } = randomHistory(20_000, 7);
    expect(entries.length).toBeGreaterThanOrEqual(20_000);
    recomputeRandom(entries.slice(0, 500), prices); // warm-up (JIT)
    const { result, ms } = cpuTimeOf(() => recomputeRandom(entries, prices));
    expect(result.positions.length).toBeGreaterThan(1_000);
    expect(ms).toBeLessThan(2_000);
  });

  it('keep the P/L identity and the pool invariant on every step', () => {
    const { entries, prices } = randomHistory(2_000, 11);
    const assetIds = new Set(entries.map((item) => item.assetId));
    let steps = 0;
    const check = (ledger: Ledger) => {
      steps++;
      const held = new Map<string, number>();
      for (const position of ledger.positions()) held.set(position.assetId, (held.get(position.assetId) ?? 0) + Number(position.quantity));
      for (const assetId of assetIds) {
        expect(Number(ledger.poolQuantity(assetId))).toBeCloseTo(held.get(assetId) ?? 0, 9);
        expect(ledger.poolCost(assetId)).toBeGreaterThanOrEqual(-1e-6);
      }
    };
    const result = run(entries, { today: '2025-12-31', prices, observer: { afterStep: check } });
    expect(steps).toBeGreaterThan(500);
    expect(result.meta.autoLinks.length).toBeGreaterThan(10);

    // cost = invested + realized + income on every day (value cancels out of value - invested = unrealized + ...).
    const cost = new Map<string, number>();
    for (const position of result.positions) cost.set(position.day, (cost.get(position.day) ?? 0) + position.cost);
    let books = 0;
    let checked = 0;
    const booksByDay = new Map<string, number>();
    const addBook = (day: string, amount: number) => booksByDay.set(day, (booksByDay.get(day) ?? 0) + amount);
    for (const flow of result.flows) if (flow.kind === 'deposit' || flow.kind === 'withdrawal' || flow.kind === 'income') addBook(flow.day, flow.value ?? 0);
    for (const event of result.realized) addBook(event.time.slice(0, 10), event.pnl);
    for (const day of DAYS) {
      books += booksByDay.get(day) ?? 0;
      if (!cost.has(day)) continue;
      checked++;
      expect(Math.abs(cost.get(day)! - books)).toBeLessThan(1e-6 * Math.max(1, Math.abs(books)));
    }
    expect(checked).toBeGreaterThan(900);
  });
});

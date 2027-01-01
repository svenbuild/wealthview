// The plan: salary months, recurring costs, pots, and the page through the API. Invented data.
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { addDays, type PlanFeedResponse, type PlanMessagesResponse, type PlanResponse, type ShopAnswerResponse, type UnknownShopsResponse } from '@wealthview/shared';
import { raiffeisenConnector } from '../connectors/raiffeisen/index';
import { CONFIG, csvOf, IBANS, type Line } from '../connectors/raiffeisen/testing';
import type { Db } from '../db/db';
import { updateCost } from '../db/repo/plan';
import { upsertLatestPrices } from '../db/repo/prices';
import { revolutConnector } from '../connectors/revolut/index';
import { insertSource } from '../db/repo/sources';
import { setup } from '../sync/testing';
import { createTestServer } from '../testServer';
import { dailyPurchases, duesOf, suggestionsOf, type Cost, type Move } from './costs';
import { draftsOf } from './messages';
import { paydayIn, paydayOf, salaryMonths } from './months';
import { buildPlan } from './plan';
import { goalsOf, potsOf, type GoalRow, type PotFacts } from './pots';

const KEY = 'p'.repeat(40);
const folder = mkdtempSync(join(tmpdir(), 'wv-plan-'));
writeFileSync(join(folder, 'key'), KEY);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

describe('salary months', () => {
  const salary = (day: string, amount = 4000) => ({ day, amount, entryId: day });
  it('expects the salary on the next working day when its day is a weekend', () => {
    const came = (...days: string[]) => paydayOf(days.map((day) => ({ day, amount: 1, entryId: day })), 24);
    expect(came('2026-08-25', '2026-09-25', '2026-10-26', '2026-11-25')).toBe(25); // one on a Sunday
    expect(came('2026-10-26', '2026-11-24', '2026-12-18')).toBe(24);
    expect(came('2026-09-30', '2026-10-31', '2026-11-30')).toBe(31); // the last day of the month
    expect(came()).toBe(24);
    expect(paydayIn('2027-01', 24)).toBe('2027-01-25'); // a Sunday
    expect(paydayIn('2027-04', 24)).toBe('2027-04-26'); // a Saturday
    expect(paydayIn('2027-02', 24)).toBe('2027-02-24');
    expect(paydayIn('2027-02', 31)).toBe('2027-03-01'); // the last day of February is a Sunday
  });
  it('begins with the salary, earlier or later than expected', () => {
    const early = salaryMonths([salary('2026-11-24'), salary('2026-12-18')], 24, '2026-12-18');
    expect(early.at(-1)).toMatchObject({ from: '2026-12-18', until: '2027-01-25' });
    expect(early.at(-2)).toMatchObject({ from: '2026-11-24', until: '2026-12-18' });
    // Two days late: the old month goes on.
    expect(salaryMonths([salary('2026-12-18')], 24, '2027-01-27').at(-1)).toMatchObject({ from: '2026-12-18', until: '2027-01-28' });
    // Not at all: the next month begins without it.
    expect(salaryMonths([salary('2026-12-18')], 24, '2027-02-02').at(-1)).toMatchObject({ from: '2027-01-25', until: '2027-02-24', salary: null });
    // On the 2nd it is the one of the month before; paid in two parts it is one.
    expect(salaryMonths([salary('2026-12-02', 1000), salary('2026-12-23', 3000), salary('2026-12-29', 500)], 24, '2026-12-30').slice(-2)).toMatchObject([{ name: '2026-11', from: '2026-12-02' }, { name: '2026-12', salary: { amount: 3500 } }]);
  });
});

const move = (day: string, amount: number, changes: Partial<Move> = {}): Move => ({ entryId: `${day}${amount}`, day, amount, use: 'spent', category: 'subscriptions', party: 'muster tv', name: 'Muster TV', ordered: false, isShop: true, toBroker: false, ...changes });
const cost = (changes: Partial<Cost> = {}): Cost => ({ id: 'c', kind: 'subscription', name: 'Muster TV', party: 'muster tv', amount: 20, isOpen: false, years: null, every: 'month', nextDay: '2027-01-31', setDay: '2027-01-01', from: null, until: null, ...changes });

describe('recurring costs', () => {
  it('knows what is due, paid, missed and over', () => {
    const dues = (costs: Cost[], moves: Move[], today: string) => duesOf(costs, moves, '2027-01-25', '2027-05-01', today).map(({ day, amount, paidBy }) => [day, amount, paidBy !== null]);
    expect(dues([cost({ until: '2027-03' })], [move('2027-01-29', -21), move('2027-02-10', -20, { party: 'laden', category: 'food' })], '2027-03-20')).toEqual([['2027-01-31', 21, true], ['2027-02-28', 0, false], ['2027-03-31', 21, false]]);
    // The phone bill with many calls is still the phone bill.
    const phone = cost({ kind: 'fixed', party: 'telefon', amount: 24 });
    expect(dues([phone], [move('2027-01-29', -37, { party: 'telefon', ordered: true })], '2027-02-01').slice(0, 2)).toEqual([['2027-01-31', 37, true], ['2027-02-28', 24, false]]);
    // Two costs that go to the same person: a rate after the salary, dearer the first time, and a standing order.
    const [rate, home] = [cost({ id: 'rate', kind: 'fixed', party: 'anna', amount: 500, nextDay: '2027-01-26' }), cost({ id: 'home', kind: 'fixed', party: 'anna', amount: 500 })];
    const both = [move('2027-01-25', -950, { party: 'anna' }), move('2027-01-29', -500, { party: 'anna', ordered: true }), move('2027-02-26', -500, { party: 'anna', ordered: true })];
    expect(duesOf([rate, home], both, '2027-01-25', '2027-03-01', '2027-02-26').map((due) => [due.cost.id, due.day, due.paidBy?.day])).toEqual([['rate', '2027-01-26', '2027-01-25'], ['home', '2027-01-31', '2027-01-29'], ['rate', '2027-02-26', '2027-02-26'], ['home', '2027-02-28', undefined]]);
    // Both of them late: each pays one.
    const late = [move('2027-01-29', -500, { party: 'anna', ordered: true }), move('2027-01-30', -500, { party: 'anna' })];
    expect(duesOf([rate, home], late, '2027-01-25', '2027-02-05', '2027-02-02').map((due) => due.paidBy !== null)).toEqual([true, true]);
    // One payment pays one cost.
    expect(dues([cost(), cost({ id: 'd', party: 'anderes' })], [move('2027-01-31', -20)], '2027-02-01').slice(0, 2)).toEqual([['2027-01-31', 20, true], ['2027-01-31', 20, false]]);
  });
  it('takes no lunch for a bill, and a yearly bill also when it is paid early', () => {
    const paidBy = (item: Cost, moves: Move[]) => duesOf([item], moves, '2027-01-25', '2027-03-01', '2027-01-26')[0]?.paidBy?.day ?? null;
    const typed = cost({ party: null, amount: 50 });
    expect(paidBy(typed, [move('2027-01-30', -50, { party: 'bäckerei', category: 'food' })])).toBeNull();
    expect(paidBy(typed, [move('2027-01-30', -47.3, { party: 'netz', category: 'other' })])).toBe('2027-01-30');
    const yearly = cost({ party: null, amount: 900, every: 'year', nextDay: '2027-02-20' });
    expect(paidBy(yearly, [move('2027-02-01', -900, { party: 'bahn', category: 'transport' })])).toBe('2027-02-01');
  });
  it('finds what repeats every month: no shop one goes to often, and nothing paid once a year', () => {
    const today = '2027-01-10';
    const shop = Array.from({ length: 30 }, (_, index) => move(addDays('2026-10-01', index * 3), -20, { party: 'laden', name: 'Laden', category: 'other' }));
    const moves = [...shop, move('2026-10-30', -20), move('2026-11-30', -20), move('2026-12-31', -21), move('2026-12-20', -80, { party: 'einmal' }), move('2026-01-05', -99, { party: 'jahr', name: 'Jahr' }), move('2027-01-05', -99, { party: 'jahr', name: 'Jahr' })].sort((a, b) => a.day.localeCompare(b.day));
    expect(suggestionsOf(moves, new Set(), [], today).map(({ party, every, amount, next }) => [party, every, amount, next])).toEqual([['muster tv', 'month', 21, '2027-01-31'], ['einmal', 'month', 80, '2027-01-20']]);
    expect(suggestionsOf(moves, new Set(['2026-12-31-21', '2026-12-20-80']), [], today)).toEqual([]);
  });
  it('takes Google Play for a till, a bill for what it usually is, and the same day every month for no chance', () => {
    const moves = [
      ...['2026-10-02', '2026-11-02', '2026-12-02'].map((day) => move(day, -80, { party: 'google chat', name: 'Google Chat' })),
      ...['2026-10-20', '2026-12-10'].map((day) => move(day, -7, { party: 'google spiel', name: 'Google Spiel' })),
      ...[['2026-09-30', -24], ['2026-10-30', -24], ['2026-11-30', -24], ['2026-12-28', -37]].map(([day, amount]) => move(day as string, amount as number, { party: 'telefon', name: 'Telefon', ordered: true, category: 'fixed' })),
      ...['2026-09-15', '2026-10-15', '2026-11-15', '2026-12-15'].map((day) => move(day, -12, { party: 'laden', name: 'Laden', category: 'food' })),
      ...['2026-11-03', '2026-12-04'].map((day) => move(day, -12, { party: 'anderer laden', name: 'Anderer Laden', category: 'food' })),
    ].sort((a, b) => a.day.localeCompare(b.day));
    const listed = (known: Parameters<typeof suggestionsOf>[2]) => suggestionsOf(moves, new Set(), known, '2027-01-01').map(({ name, amount }) => [name, amount]);
    expect(listed([])).toEqual([['Google Chat', 80], ['Telefon', 24], ['Laden', 12]]);
    expect(listed([{ ...cost({ party: 'google chat' }), state: 'cancelled' }])).toEqual([['Telefon', 24], ['Laden', 12]]);
  });
  it('knows two subscriptions of one provider for the same price, and which payment is whose', () => {
    const of = (name: string, day: string, amount: number) => move(day, amount, { party: `anbieter ${name}`, name });
    const twice = [of('eins', '2026-11-05', -10), of('zwei', '2026-11-18', -10), of('eins', '2026-12-05', -10), of('zwei', '2026-12-18', -10)];
    expect(suggestionsOf(twice, new Set(), [], '2027-01-01').map(({ name, next }) => [name, next])).toEqual([['zwei', '2027-01-18'], ['eins', '2027-01-05']]);
    // The first got dearer and now costs what the second does.
    const costs = [cost({ id: 'a', party: 'anbieter eins', amount: 8, nextDay: '2026-12-05' }), cost({ id: 'b', party: 'anbieter zwei', amount: 10, nextDay: '2026-12-06' })];
    const paid = duesOf(costs, [of('eins', '2026-12-06', -11), of('zwei', '2026-12-05', -10)], '2026-12-01', '2027-01-01', '2026-12-20');
    expect(paid.map((due) => [due.cost.id, due.paidBy?.name])).toEqual([['a', 'eins'], ['b', 'zwei']]);
  });
  it('finds every subscription of one provider, new ones and unsure ones too', () => {
    const of = (name: string, day: string, amount: number) => move(day, amount, { party: `anbieter ${name}`, name });
    const moves = [
      // Two next to each other, one of them dearer since December, and something bought in between.
      of('chat', '2026-10-02', -60), of('chat', '2026-11-02', -60), of('chat', '2026-12-02', -80),
      of('speicher', '2026-10-29', -2), of('speicher 14m', '2026-11-29', -2), of('speicher', '2026-12-29', -2),
      of('spiel', '2026-12-05', -7),
      move('2026-12-27', -18, { party: 'neuhost', name: 'Neuhost' }),
      // Every second month.
      move('2026-10-19', -17, { party: 'althost', name: 'Althost' }), move('2026-12-19', -17, { party: 'althost', name: 'Althost' }),
      // Ended in the summer.
      ...['2026-06-03', '2026-07-03', '2026-08-03'].map((day) => move(day, -20, { party: 'vorbei', name: 'Vorbei' })),
    ].sort((a, b) => a.day.localeCompare(b.day));
    expect(suggestionsOf(moves, new Set(), [], '2027-01-01').map(({ name, amount, note, next }) => [name, amount, note, next])).toEqual([
      ['chat', 80, null, '2027-01-02'],
      ['speicher', 2, null, '2027-01-29'],
      ['Neuhost', 18, 'new', '2027-01-27'],
      ['Althost', 17, 'unsure', '2027-01-19'],
      ['spiel', 7, 'unsure', '2027-01-05'],
    ]);
  });
});

describe('pots', () => {
  const goal = (id: string, target: number, perMonth: number, main = false): GoalRow => ({ id, name: id, main, refill: false, rules: [{ fromDay: '2027-01-01', target, perMonth }] });
  const goals = [goal('licence', 1000, 600), goal('car', 20_000, 0, true), goal('reserve', 5000, 250)];
  const facts = (changes: Partial<PotFacts>): PotFacts => ({ goals, bookings: [], balance: 0, moves: [], taken: new Map(), taxes: [], monthOf: (day) => day.slice(0, 7), ...changes });
  const show = (pots: ReturnType<typeof potsOf>) => ({ ...Object.fromEntries(pots.goals), taxes: pots.taxes });
  const booking = (day: string, amount: number) => ({ entryId: day, day, amount });

  it('gives every goal its amount and the rest to the main one, until a goal is full', () => {
    const bookings = [booking('2027-01-01', 50), booking('2027-01-25', 500), booking('2027-01-26', 700), booking('2027-02-24', 1200)];
    expect(show(potsOf(facts({ bookings, balance: 2450 })))).toEqual({ licence: 1000, reserve: 500, car: 950, taxes: 0 });
  });
  it('is always exactly the balance, whatever is taken, moved or put aside', () => {
    let seed = 7;
    const random = (most: number) => (seed = (seed * 48_271) % 2_147_483_647) % most;
    for (let run = 0; run < 300; run += 1) {
      const bookings = Array.from({ length: random(12) }, (_, index) => ({ entryId: String(index), day: addDays('2027-01-02', random(200)), amount: (random(300_000) - 150_000) / 100 })).sort((a, b) => a.day.localeCompare(b.day));
      const balance = random(500_000) / 100;
      const pots = potsOf(facts({ bookings, balance, moves: [{ goalId: 'reserve', day: '2027-02-01', amount: (random(100_000) - 50_000) / 100 }], taxes: [{ day: '2027-03-01', amount: random(300_000) / 100 }], taken: new Map(bookings.map((item, index) => [item.entryId, index % 3 === 0 ? 'taxes' : { goalId: ['licence', 'car', 'reserve'][index % 3]! }])) }));
      const values = [pots.taxes, ...pots.goals.values()];
      expect(Math.round(values.reduce((sum, value) => sum + value, 0) * 100)).toBe(Math.round(balance * 100));
      expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    }
  });
  it('takes money from the goal the user names, until then from the main one', () => {
    const bookings = [booking('2027-01-25', 2000), booking('2027-02-03', -400)];
    expect(show(potsOf(facts({ bookings, balance: 1600 })))).toEqual({ licence: 600, reserve: 250, car: 750, taxes: 0 });
    expect(show(potsOf(facts({ bookings, balance: 1600, taken: new Map([['2027-02-03', { goalId: 'licence' }]]) })))).toEqual({ licence: 200, reserve: 250, car: 1150, taxes: 0 });
  });
  it('counts taxes and changes in the order they happened', () => {
    const taken = new Map([['2027-01-10', 'taxes' as const]]);
    expect(potsOf(facts({ bookings: [booking('2027-01-10', -700)], balance: 1000, taken, taxes: [{ day: '2027-01-05', amount: 500 }, { day: '2027-01-12', amount: 150 }] })).taxes).toBe(150);
    // Changed on the day the money came.
    expect(show(potsOf(facts({ bookings: [booking('2027-01-25', 800)], balance: 800, moves: [{ goalId: 'licence', day: '2027-01-25', amount: -400 }] })))).toMatchObject({ licence: 200 });
  });
  it('counts what was used for a goal as reached, but not on the account', () => {
    const bookings = [booking('2027-01-25', 1000), booking('2027-02-03', -300), booking('2027-02-24', 1000)];
    const of = (to: { goalId: string; other?: boolean } | 'taxes', list = goals) => potsOf(facts({ goals: list, bookings, balance: 1700, taken: new Map([['2027-02-03', to]]) }));
    // 600 went in, 300 were used: 400 of the 1'000 are missing, and no more go in.
    const used = of({ goalId: 'licence' });
    expect([show(used), used.used.get('licence')]).toEqual([{ licence: 700, reserve: 500, car: 500, taxes: 0 }, 300]);
    // For something else, and out of one that has to be filled up again: it is missing.
    const [other, again] = [of({ goalId: 'licence', other: true }), of({ goalId: 'licence' }, goals.map((item) => ({ ...item, refill: true })))];
    for (const pots of [other, again]) expect([show(pots), pots.used.get('licence')]).toEqual([{ licence: 900, reserve: 500, car: 300, taxes: 0 }, 0]);
    // The main one has what is left; what was used for it is reached too.
    const main = of({ goalId: 'car' });
    expect([show(main), main.used.get('car')]).toEqual([{ licence: 1000, reserve: 500, car: 200, taxes: 0 }, 300]);
    // Full with what was used: nothing more goes into it, and it has no month to wait for.
    const all = potsOf(facts({ bookings: [booking('2027-01-25', 1000), booking('2027-02-24', 1000), booking('2027-03-01', -1000), booking('2027-03-25', 1000)], balance: 2000, taken: new Map([['2027-03-01', { goalId: 'licence' }]]) }));
    expect([all.goals.get('licence'), all.used.get('licence')]).toEqual([0, 1000]);
    expect(goalsOf(goals, all, '2027-04', '2027-04-02')[0]).toMatchObject({ saved: 0, used: 1000, doneIn: null });
  });
  it('keeps what went in before a goal was changed, and says when each is full', () => {
    const changed = [{ ...goals[0]!, rules: [...goals[0]!.rules, { fromDay: '2027-02-10', target: 3000, perMonth: 100 }] }, goals[1]!, goals[2]!];
    const pots = potsOf(facts({ goals: changed, bookings: [booking('2027-01-25', 1000), booking('2027-02-24', 1000)], balance: 2000 }));
    expect(pots.goals.get('licence')).toBe(700);
    const empty = potsOf(facts({}));
    expect(goalsOf(goals, empty, '2027-01', '2027-01-26').map((item) => [item.id, item.doneIn])).toEqual([['licence', '2027-02'], ['car', '2029-07'], ['reserve', '2028-08']]);
  });
});

/** Two banks accounts: the salary on the 24th, a phone bill, a subscription, food. */
const PRIVATE: Line[] = [
  { day: '2026-10-26', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 },
  { day: '2026-10-31', text: 'Dauerauftrag Anna Vermieter', amount: -1000 },
  { day: '2026-11-24', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 },
  { day: '2026-11-30', text: 'Dauerauftrag Anna Vermieter', amount: -1000 },
  { day: '2026-12-18', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 },
  { day: '2026-12-22', text: 'Einkauf Bäckerei Muster 22.12.2026, 10:00, Visa', amount: -100 },
  { day: '2026-12-31', text: 'Dauerauftrag Anna Vermieter', amount: -1000 },
];
async function planServer(now: string, lines: Line[] = PRIVATE, savings: Line[] = [], firstSaving = '2026-10-01') {
  const parts = setup({ now, connectors: { raiffeisen: raiffeisenConnector } });
  const clock = { now: new Date(now) };
  Object.assign(parts.config, { planFeedKeyFile: join(folder, 'key'), now: () => clock.now });
  const server = await createTestServer(parts);
  insertSource(parts.db, { id: 'bank', kind: 'raiffeisen', name: 'Bank', config: CONFIG, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: now });
  const upload = async (iban: string, start: number, own: Line[]) => {
    const response = await server.inject({ method: 'POST', url: '/api/sources/bank/import', payload: { name: 'a.csv', data: Buffer.from(csvOf(iban, start, own)).toString('base64') } });
    if (response.statusCode !== 200) throw new Error(response.body);
    await parts.sync.idle();
  };
  await upload(IBANS.private, 500, lines);
  await upload(IBANS.savings, 1000, [{ day: firstSaving, text: 'Gutschrift Oma', amount: 100 }, ...savings]);
  const send = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
    const response = await server.inject({ method, url, ...(method === 'GET' ? {} : { payload: payload ?? {} }) });
    return { status: response.statusCode, plan: response.json() as PlanResponse };
  };
  return { ...parts, ...server, send, upload, clock, plan: async () => (await send('GET', '/api/plan')).plan };
}
const sumOf = ({ month }: PlanResponse) => Math.round((month.salary.amount + month.otherIn - month.fixed.total - month.taxes - month.saving.total - month.spent - (month.daily?.amount ?? 0) - month.free) * 100);
/** Came in = paid + still to come + left, every booking once, and every part is the sum of its bookings. */
function checkOverview({ month, overview }: PlanResponse) {
  const sum = (values: number[]) => Math.round(values.reduce((all, value) => all + value, 0) * 100) / 100;
  expect(sum([...overview.paid.map((part) => part.amount), ...overview.toCome.map((row) => -(row.amount ?? 0)), month.free])).toBe(overview.cameIn.amount);
  const ids = [overview.cameIn.entries, ...overview.paid.map((part) => part.entries)].flat().map((entry) => entry.entryId).filter(Boolean);
  expect(new Set(ids).size).toBe(ids.length);
  expect(sum(overview.cameIn.entries.map((entry) => entry.amount))).toBe(overview.cameIn.amount);
  for (const part of overview.paid) expect(-sum(part.entries.map((entry) => entry.amount))).toBe(part.amount);
}
const potSum = ({ savings }: PlanResponse) => Math.round((savings.taxes.saved + savings.unassigned + savings.goals.reduce((sum, goal) => sum + goal.saved, 0)) * 100) / 100;

describe('what is bought every day', () => {
  const buy = (days: number[], amount = -40, changes: Partial<Move> = {}) => days.map((day) => move(`2027-01-${String(day).padStart(2, '0')}`, amount, { use: 'invested', party: 'muster exchange', isShop: false, ...changes }));
  it('goes on from the first day that is not booked, one per shop', () => {
    expect(dailyPurchases([...buy([4, 5, 6, 7, 8, 9]), ...buy([5, 6, 7, 8, 9, 10], -3, { party: 'muster coin' })], '2027-01-10')).toEqual([{ perDay: 40, from: '2027-01-10' }, { perDay: 3, from: '2027-01-11' }]);
    // Yesterday's can still come; one from before that is not waited for.
    expect(dailyPurchases(buy([4, 5, 6, 7, 8]), '2027-01-10')).toEqual([{ perDay: 40, from: '2027-01-09' }]);
    expect(dailyPurchases(buy([4, 5, 6, 7, 8]), '2027-01-11')).toEqual([{ perDay: 40, from: '2027-01-10' }]);
  });
  it('needs five of seven days with the same amount, and is over after some days without', () => {
    expect(dailyPurchases(buy([6, 7, 8, 9]), '2027-01-10')).toEqual([]);
    expect(dailyPurchases(buy([1, 2, 3, 4, 5, 6, 7]), '2027-01-11')).toEqual([]);
    expect(dailyPurchases([5, 6, 7, 8, 9].flatMap((day) => buy([day], -day)), '2027-01-10')).toEqual([]);
    expect(dailyPurchases(buy([4, 5, 6, 7, 8, 9], -40, { toBroker: true }), '2027-01-10')).toEqual([]);
  });
  it('counts the first day of a new amount once', () => {
    expect(dailyPurchases([...buy([4, 5, 6, 7, 8, 9]), ...buy([10], -50)], '2027-01-10')).toEqual([{ perDay: 40, from: '2027-01-11' }]);
    expect(dailyPurchases([...buy([4, 5, 6, 7, 8, 9]), ...buy([10], -1.5)], '2027-01-10')).toEqual([{ perDay: 40, from: '2027-01-10' }]);
  });
  it('takes a changed amount, and no single larger purchase', () => {
    expect(dailyPurchases([...buy([4, 5, 6, 7]), ...buy([8, 9], -50)], '2027-01-10')).toEqual([{ perDay: 50, from: '2027-01-10' }]);
    expect(dailyPurchases([...buy([4, 5, 6, 7, 8, 9]), ...buy([9], -500)], '2027-01-10')).toEqual([{ perDay: 40, from: '2027-01-10' }]);
  });
});

describe('the page', () => {
  it('shows after every change what a server that just started would', async () => {
    const { app, db, plan, send, upload, clock } = await planServer('2027-01-05T12:00:00.000Z');
    const isFresh = (shown: PlanResponse) => expect(shown).toEqual(JSON.parse(JSON.stringify(buildPlan(new Database(db.serialize()) as Db, clock.now))));
    isFresh(await plan());
    const { plan: first } = await send('POST', '/api/plan/goals', { name: 'Car', target: 20_000, perMonth: 0 });
    isFresh(first);
    const { plan: second } = await send('POST', '/api/plan/goals', { name: 'Licence', target: 3000, perMonth: 600, saved: 200 });
    isFresh(second);
    isFresh((await send('PUT', `/api/plan/goals/${second.savings.goals[1]!.id}`, { name: 'Licence', target: 2500, perMonth: 100 })).plan);
    isFresh((await send('PUT', `/api/plan/goals/${second.savings.goals[1]!.id}`, { name: 'Licence', target: 2500, perMonth: 100, main: true })).plan);
    await upload(IBANS.private, 9400, [{ day: '2027-01-05', text: 'Einkauf Laden Muster 05.01.2027, 10:00, Visa', amount: -70 }]);
    isFresh(await plan());
    const booking = (await plan()).overview.paid.flatMap((part) => part.entries).find((entry) => entry.amount === -70)!;
    await send('PUT', `/api/entries/${booking.entryId}/category`, { category: 'own' });
    isFresh(await plan());
    await send('PUT', `/api/entries/${booking.entryId}/override`, { ignored: true });
    isFresh(await plan());
    upsertLatestPrices(db, [{ assetId: 'USD', chf: 0.8, time: '2027-01-05T11:00:00.000Z', provider: 'test' }]);
    expect((await plan()).asOf).toBe('2027-01-05T11:00:00.000Z');
    clock.now = new Date('2027-01-06T12:00:00.000Z');
    isFresh(await plan());
    await app.close();
  });

  it('counts a small salary from a second employer, but not an unlabelled reimbursement', async () => {
    const { app, plan } = await planServer('2027-01-05T12:00:00.000Z', [
      ...PRIVATE.slice(0, 5),
      { day: '2026-12-19', text: 'Gutschrift Beispiel GmbH Hauptstrasse 3 Lohn/Gehalt', amount: 200 },
      { day: '2026-12-20', text: 'Gutschrift Muster AG Musterstrasse 1', amount: 45 },
    ]);
    const current = await plan();
    expect(current.month).toMatchObject({ salary: { amount: 4200, arrived: true }, otherIn: 45, free: 4245 });
    expect(current.coming[0]?.amount).toBe(4200);
    await app.close();
  });

  it('does not spend the last salary again when the next one never came', async () => {
    const { app, plan, send } = await planServer('2027-02-05T12:00:00.000Z');
    const current = await plan();
    expect(current.month).toMatchObject({ from: '2027-01-25', salary: { amount: 0, arrived: false }, left: current.everyday });
    expect(current.coming[0]).toMatchObject({ kind: 'salary', day: '2027-02-24', amount: 4000 });
    checkOverview(current);
    const { plan: manual } = await send('PUT', '/api/plan/settings', { salary: 2000 });
    expect(manual.month.salary).toEqual({ amount: 2000, arrived: false });
    await app.close();
  });

  it('includes the opening balance on the first day without counting it as new income', async () => {
    const { app, send } = await planServer('2027-01-20T12:00:00.000Z', [
      { day: '2027-01-20', text: 'Zahlung Kreditkarte', amount: -100 },
    ]);
    const { plan } = await send('PUT', '/api/plan/settings', { payday: 1 });
    expect(plan.month).toMatchObject({ before: 500, otherIn: 0, spent: 100, left: 400 });
    expect(plan.everyday).toBe(400);
    expect(plan.overview.cameIn.amount).toBe(0);
    checkOverview(plan);
    await app.close();
  });

  it('does not treat the starting balance of new savings as a transfer this month', async () => {
    const { app, plan, upload } = await planServer('2027-01-12T12:00:00.000Z', PRIVATE, [], '2027-01-11');
    const before = await plan();
    expect(before.month.saving.goals).toBe(0);
    await upload(IBANS.savings, 1100, [{ day: '2027-01-12', text: 'Gutschrift Oma', amount: 20 }]);
    expect((await plan()).month.saving.goals).toBe(before.month.saving.goals);
    await app.close();
  });

  it('starts a new budget on the chosen day without waiting for a salary when there is none', async () => {
    const { app, send } = await planServer('2027-01-04T12:00:00.000Z', [
      { day: '2026-12-18', text: 'Gutschrift Rechnung', amount: 480 },
      { day: '2027-01-01', text: 'Dauerauftrag Miete', amount: -800 },
      { day: '2027-01-04', text: 'Zahlung Kreditkarte', amount: -300 },
    ]);
    const { plan } = await send('PUT', '/api/plan/settings', { payday: 1 });
    expect(plan.month).toMatchObject({ from: '2027-01-01', until: '2027-02-01', salary: { amount: 0, arrived: false }, before: 980, spent: 1100, left: -120 });
    expect(plan.everyday).toBe(-120);
    await app.close();
  });

  it('keeps a savings account and counts the last transfer when its balance reaches zero', async () => {
    const day = '2027-01-04';
    const { plan, app } = await planServer('2027-01-05T12:00:00.000Z',
      [...PRIVATE, { day, text: `Übertrag von ${IBANS.savings}`, amount: 1100 }],
      [{ day, text: `Übertrag auf ${IBANS.private}`, amount: -1100 }]);
    const current = await plan();
    expect(current.savings.account?.name).toBe('Sparen');
    expect(current.savings.balance).toBe(0);
    expect(current.month.otherIn).toBe(1100);
    expect(current.month.left).toBe(current.everyday);
    await app.close();
  });

  it('starts the month on the first when that is the chosen payday', async () => {
    const lines = ['2026-12-01', '2027-01-01'].map((day) => ({ day, text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 }));
    const { send, app } = await planServer('2027-01-12T12:00:00.000Z', lines);
    const { plan } = await send('PUT', '/api/plan/settings', { payday: 1 });
    expect(plan.reports[0]).toMatchObject({ from: '2026-12-01', to: '2026-12-31', cameIn: 4000 });
    expect(plan.month).toMatchObject({ from: '2027-01-01', until: '2027-02-01', salary: { amount: 4000, arrived: true }, free: 4000 });
    await app.close();
  });

  it('keeps the choice of no savings account, including after changing the payday', async () => {
    const { send, plan, app } = await planServer('2027-01-05T12:00:00.000Z');
    const savings = (await plan()).savings.account!;
    await send('PUT', '/api/plan/settings', { savingsAccountId: null });
    const { plan: none } = await send('PUT', '/api/plan/settings', { payday: 15 });
    expect(none.savings.account).toBeNull();
    expect(none.settings.savingsAccountId).toBeNull();
    const { plan: picked } = await send('PUT', '/api/plan/settings', { savingsAccountId: savings.id });
    expect(picked.savings.account).toEqual(savings);
    await app.close();
  });

  it('leaves an ignored savings withdrawal out of spending money and past balances until restored', async () => {
    const { send, plan, app, db } = await planServer('2027-01-05T12:00:00.000Z', PRIVATE, [{ day: '2026-12-27', text: `Übertrag auf ${IBANS.private}`, amount: -300 }]);
    const id = db.prepare("SELECT id FROM entry WHERE amount = '-300'").pluck().get() as string;
    const url = `/api/entries/${id}/override`;
    const original = await plan();
    expect(original.month.otherIn).toBe(300);
    expect((await send('PUT', url, { ignored: true, kindOverride: null, chfValueOverride: null })).status).toBe(200);
    const ignored = await plan();
    expect(ignored.month.otherIn).toBe(0);
    expect(ignored.savings.balance).toBe(1100);
    expect(ignored.reports[0]!.accounts[1]!.balance).toBe(1100);
    await send('DELETE', url);
    expect((await plan()).month).toEqual(original.month);
    await app.close();
  });

  it('pauses a tax assignment while the incoming booking is ignored', async () => {
    const { send, plan, app } = await planServer('2027-01-05T12:00:00.000Z', [...PRIVATE, { day: '2027-01-02', text: 'Gutschrift Geschenk', amount: 750 }]);
    const id = (await plan()).questions[0]!.entryId;
    await send('PUT', `/api/plan/answers/${id}`, { to: 'taxes' });
    expect((await plan()).month.taxes).toBe(750);
    const url = `/api/entries/${id}/override`;
    await send('PUT', url, { ignored: true, kindOverride: null, chfValueOverride: null });
    expect((await plan()).month.taxes).toBe(0);
    await send('DELETE', url);
    expect((await plan()).month.taxes).toBe(750);
    await app.close();
  });

  it('says what is free until the next salary', async () => {
    const { plan, send, app } = await planServer('2027-01-05T12:00:00.000Z');
    const first = await plan();
    expect(first.suggestions).toMatchObject([{ kind: 'fixed', name: 'Anna Vermieter', amount: 1000, every: 'month', next: '2027-01-31' }]);
    expect(first.month).toMatchObject({ from: '2026-12-18', until: '2027-01-25', daysLeft: 20, spent: 1100, free: 2900 });
    expect(first.settings.savingsAccountId).toBe(first.savings.account!.id);
    const { plan: taken } = await send('POST', '/api/plan/costs', { costs: first.suggestions });
    // A cost is no spending any more: the same is left.
    expect(taken.month).toMatchObject({ fixed: { total: 1000, open: 0 }, spent: 100, free: 2900, perDay: 145 });
    expect(taken.suggestions).toEqual([]);
    expect(taken.coming).toMatchObject([{ kind: 'salary', day: '2027-01-25', amount: 4000 }, { kind: 'cost', day: '2027-01-31', amount: -1000 }]);
    expect(taken.reports[0]).toMatchObject({ from: '2026-11-24', to: '2026-12-17', result: 3000, accounts: [{ balance: 6500 }, { balance: 1100 }] });
    expect(sumOf(taken)).toBe(0);
    await app.close();
  });

  it('counts money for the broker once: as saving, or as the cost the user made of it', async () => {
    const debit = (day: string, amount: number): Line => ({ day, text: `SEPA LSV Muster EUR 80.00, Umrechnungskurs 0.93 Einzug Sparplan mit ISIN IE00AAAAAAA1 ${day}`, amount });
    const sent = (day: string): Line => ({ day, text: 'Zahlung Ausland Muster EUR 100.00, Umrechnungskurs 0.94 Einzahlung Sparplan', amount: -94 });
    const lines = [...PRIVATE, debit('2026-11-19', -65), debit('2026-12-19', -65), sent('2026-12-24')].sort((a, b) => a.day.localeCompare(b.day));
    const { send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z', lines);
    const { plan: first } = await send('GET', '/api/plan');
    // Nothing is expected: the user pays the broker, and the broker buys with that.
    expect(first.month.saving).toMatchObject({ goals: 0, broker: 159, crypto: 0, total: 159 });
    expect(first.coming.map((item) => item.name)).toEqual(['Salary']);
    await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Shares', amount: 100, every: 'month', next: '2027-01-24' }] });
    clock.now = new Date('2027-01-24T12:00:00.000Z');
    await upload(IBANS.private, 9176, [sent('2027-01-24')]);
    const { plan: paid } = await send('GET', '/api/plan');
    expect(paid.month).toMatchObject({ fixed: { total: 94, open: 0 }, saving: { broker: 159 } });
    expect(paid.month.free).toBe(first.month.free - 94);
    expect(paid.costs).toMatchObject([{ name: 'Shares', paid: true, next: '2027-02-24' }]);
    await app.close();
  });

  it('says what is paid, still to come and left, every payment once', async () => {
    const coin = (day: string): Line => ({ day, text: `Einkauf Kraken Exchange ${day.split('-').reverse().join('.')}, 10:00, Visa`, amount: -40 });
    const days = ['2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04'];
    const lines = [...PRIVATE, { day: '2026-12-24', text: 'Zahlung Ausland Muster EUR 100.00, Umrechnungskurs 0.94 Einzahlung Sparplan', amount: -94 }, { day: '2026-12-27', text: `Übertrag auf ${IBANS.savings}`, amount: -300 }, ...days.map(coin)].sort((a, b) => a.day.localeCompare(b.day));
    const { send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z', lines, [{ day: '2026-12-27', text: `Übertrag von ${IBANS.private}`, amount: 300 }]);
    await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Shares', amount: 100, every: 'month', next: '2026-12-26' }, { kind: 'subscription', name: 'Garage', amount: 60, every: 'month', next: '2027-01-20' }] });
    const { suggestions } = (await send('GET', '/api/plan')).plan;
    await send('POST', '/api/plan/costs', { costs: suggestions.filter((item) => item.name === 'Anna Vermieter') });
    await send('POST', '/api/plan/goals', { name: 'Car', target: 9000, perMonth: 500, main: false });
    await send('POST', '/api/plan/taxes', { amount: 100, day: '2027-01-02' });
    const { plan } = await send('GET', '/api/plan');
    const paid = Object.fromEntries(plan.overview.paid.map((part) => [part.key, part.amount]));
    // Of the 300 moved, 100 are for taxes; 300 of the goal's 500 are still to be moved. The shares are the 94 sent to the broker, not the baker's 100.
    expect(paid).toEqual({ fixed: 1094, spent: 100, crypto: 240, goals: 200, taxes: 100 });
    // 5 to 24 January are 20 days.
    expect(plan.overview.toCome.map(({ name, kind, day, amount }) => [name, kind, day, amount])).toEqual([['Crypto', 'daily', '2027-01-05', -800], ['Savings goals', 'goals', '2027-01-05', -300], ['Garage', 'cost', '2027-01-20', -60]]);
    expect(plan.month).toMatchObject({ daily: { perDay: 40, amount: 800 }, free: 1106 });
    expect(plan.coming[0]).toMatchObject({ kind: 'salary', day: '2027-01-25' });
    checkOverview(plan);
    // Today's purchase is booked: from "still to come" to "paid", and the same is left.
    await upload(IBANS.private, 9000, [coin('2027-01-05')]);
    const booked = (await send('GET', '/api/plan')).plan;
    expect(booked.month).toMatchObject({ daily: { amount: 760 }, free: 1106 });
    checkOverview(booked);
    // The next morning, before the bank has anything new.
    clock.now = new Date('2027-01-06T06:00:00.000Z');
    expect((await send('GET', '/api/plan')).plan.month).toMatchObject({ daily: { amount: 760 }, free: 1106 });
    await app.close();
  });

  it('counts what was there before the salary, and money on its way between two banks once', async () => {
    const parts = setup({ now: '2027-01-05T12:00:00.000Z', connectors: { raiffeisen: raiffeisenConnector, revolut: revolutConnector } });
    const clock = { now: new Date('2027-01-05T12:00:00.000Z') };
    Object.assign(parts.config, { now: () => clock.now });
    const server = await createTestServer(parts);
    insertSource(parts.db, { id: 'bank', kind: 'raiffeisen', name: 'Bank', config: CONFIG, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
    insertSource(parts.db, { id: 'revolut', kind: 'revolut', name: 'Revolut', config: { appId: 'a' }, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
    const upload = async (id: string, data: Uint8Array | string) => {
      const response = await server.inject({ method: 'POST', url: `/api/sources/${id}/import`, payload: { name: 'a', data: Buffer.from(data).toString('base64') } });
      if (response.statusCode !== 200) throw new Error(response.body);
      await parts.sync.idle();
    };
    const card = (day: string, booked: string): Line => ({ day: booked, text: `Online Einkauf Revolut**5678*, ${day.split('-').reverse().join('.')}, 14:30, Visa Debit-Nr. xxxx9999`, amount: -300 });
    const revolut = (account: string, name: string, balance: number, items: [string, number, string, string][]) => JSON.stringify({
      account: { uid: account, identification_hash: account, name, currency: 'CHF' }, balances: { balances: [{ balance_amount: { currency: 'CHF', amount: String(balance) } }] },
      transactions: items.map(([day, amount, code, text], index) => ({ entry_reference: `${(Date.parse(`${day}T13:30:00Z`) / 1000 + index).toString(16)}-0000-4000-8000-00000000000${index}`, transaction_amount: { currency: 'CHF', amount: String(Math.abs(amount)) }, credit_debit_indicator: amount < 0 ? 'DBIT' : 'CRDT', status: 'BOOK', booking_date: day, value_date: null, transaction_date: null, remittance_information: [text], bank_transaction_code: { code } })),
    });
    // Topped up the day before the salary; the bank books it four days later.
    const lines: Line[] = [...PRIVATE.slice(0, -1), card('2026-12-17', '2026-12-21'), PRIVATE.at(-1)!].sort((a, b) => a.day.localeCompare(b.day));
    await upload('bank', csvOf(IBANS.private, 500, lines));
    await upload('bank', csvOf(IBANS.savings, 1000, [{ day: '2026-10-01', text: 'Gutschrift Oma', amount: 100 }]));
    const own: [string, number, string, string][] = [['2026-12-17', 300, 'TOPUP', 'Top-Up by *9999'], ['2026-12-20', -80, 'CARD_PAYMENT', 'Muster Shop']];
    await upload('revolut', revolut('own', 'Anna Muster', 220, own));
    const read = async () => (await server.inject({ url: '/api/plan' })).json() as PlanResponse;
    const agrees = ({ month, everyday, overview }: PlanResponse) => expect(Math.round((everyday + overview.toCome.reduce((sum, row) => sum + (row.amount ?? 0), 0)) * 100) / 100).toBe(month.left);
    // 500 + 2 x (4'000 - 1'000) were there before the salary of the 18th, 300 of it at Revolut.
    const first = await read();
    expect(first.month).toMatchObject({ before: 6500, free: 4000 - 1000 - 100 - 80, left: 6500 + 2820 });
    agrees(first);
    // Topped up today: at Revolut at once, at the bank not yet. Nothing changes.
    await upload('revolut', revolut('own', 'Anna Muster', 520, [...own, ['2027-01-05', 300, 'TOPUP', 'Top-Up by *9999']]));
    const underway = await read();
    expect([underway.month, underway.everyday]).toEqual([first.month, first.everyday]);
    clock.now = new Date('2027-01-08T12:00:00.000Z');
    await upload('bank', csvOf(IBANS.private, 500, [...lines, card('2027-01-05', '2027-01-08')]));
    const booked = await read();
    expect([booked.month.left, booked.everyday]).toEqual([first.month.left, first.everyday]);
    // An account shared with somebody: what goes there is gone, what it pays is not seen, and it is in no balance.
    await upload('revolut', revolut('own', 'Anna Muster', 420, [...own, ['2027-01-05', 300, 'TOPUP', 'Top-Up by *9999'], ['2027-01-07', -100, 'TRANSFER', 'To Anna Muster & Beat Beispiel']]));
    await upload('revolut', revolut('both', 'Anna Muster & Beat Beispiel', 60, [['2027-01-07', 100, 'TRANSFER', 'From Anna Muster'], ['2027-01-08', -40, 'CARD_PAYMENT', 'Muster Kino']]));
    const shared = await read();
    expect([shared.month.before, shared.month.left]).toEqual([6500, first.month.left - 100]);
    agrees(shared);
    checkOverview(shared);
    expect(shared.overview.paid.flatMap((part) => part.entries).map((entry) => entry.amount)).not.toContain(-20);
    // What somebody pays back came in, and is no purchase given back.
    await upload('revolut', revolut('own', 'Anna Muster', 450, [...own, ['2027-01-05', 300, 'TOPUP', 'Top-Up by *9999'], ['2027-01-07', -100, 'TRANSFER', 'To Anna Muster & Beat Beispiel'], ['2027-01-08', 30, 'TRANSFER', 'For dinner, From Clara Muster']]));
    const back = await read();
    expect(back.overview.cameIn.entries.at(-1)).toMatchObject({ name: 'Clara Muster', amount: 30 });
    expect(back.month.left).toBe(shared.month.left + 30);
    agrees(back);
    // Into the account funds are bought from: gone from here, spent on nothing.
    await upload('bank', csvOf(IBANS.funds, 250, [{ day: '2027-01-08', text: `Übertrag von ${IBANS.private}`, amount: 500 }, { day: '2027-01-08', text: 'Zeichnung 1, Muster Fonds Valoren-Nr. 1234567, Kurs CHF 99', amount: -99 }]));
    await upload('bank', csvOf(IBANS.private, 500, [...lines, card('2027-01-05', '2027-01-08'), { day: '2027-01-08', text: `Übertrag auf ${IBANS.funds}`, amount: -500 }]));
    const funds = await read();
    expect(funds.overview.paid.find((part) => part.key === 'other')).toMatchObject({ amount: 600 });
    expect(funds.month.left).toBe(back.month.left - 500);
    agrees(funds);
    checkOverview(funds);
    // The report of a month is what it made, whatever was there before.
    expect(first.reports[0]!.result).toBe(3000);
    await server.app.close();
  });

  it('is red only from the day the accounts are too short, day by day', async () => {
    const coins = ['2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03', '2027-01-04', '2027-01-05'].map((day): Line => ({ day, text: `Einkauf Kraken Exchange ${day.split('-').reverse().join('.')}, 10:00, Visa`, amount: -400 }));
    // 9'400 less 2'400 are left, and 400 go every day.
    const { send, app } = await planServer('2027-01-05T12:00:00.000Z', [...PRIVATE.slice(0, -1), ...coins.slice(0, 1), PRIVATE.at(-1)!, ...coins.slice(1)]);
    const { plan } = await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Early', amount: 4000, every: 'month', next: '2027-01-08' }, { kind: 'fixed', name: 'Late', amount: 300, every: 'month', next: '2027-01-20' }] });
    expect(plan.everyday).toBe(7000);
    expect(plan.overview.toCome.map(({ name, short }) => [name, short])).toEqual([['Crypto', true], ['Early', false], ['Late', true]]);
    await app.close();
  });

  it('keeps a yearly bill that is late over the salary, until it is paid', async () => {
    const { send, upload, plan, app } = await planServer('2027-01-05T12:00:00.000Z');
    const before = await plan();
    await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Insurance', amount: 365, every: 'year', next: '2026-12-15' }] });
    const open = await plan();
    expect(open.overview.toCome).toMatchObject([{ name: 'Insurance', day: '2027-01-05', amount: -365 }]);
    expect(open.month.free).toBe(before.month.free - 365);
    await upload(IBANS.private, 9035, [{ day: '2027-01-05', text: 'Dauerauftrag Muster Versicherung', amount: -365 }]);
    const paid = await plan();
    expect(paid.overview.toCome).toEqual([]);
    expect(paid.month.free).toBe(before.month.free - 365);
    checkOverview(paid);
    await app.close();
  });

  it('pays a bill from before the salary that is booked after it from what was there', async () => {
    const lines = PRIVATE.filter((line) => line.day !== '2026-12-18');
    const wage = { day: '2026-12-24', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 };
    const { send, upload, app, clock } = await planServer('2026-12-24T12:00:00.000Z', [...lines.filter((line) => line.day < '2026-12-24'), wage]);
    const { plan: open } = await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Phone', amount: 120, every: 'month', next: '2026-12-23' }] });
    expect(open.overview.toCome).toMatchObject([{ name: 'Phone', day: '2026-12-24', amount: -120 }, { name: 'Phone', day: '2027-01-23' }]);
    const agrees = ({ month, everyday, overview }: PlanResponse) => expect(everyday + overview.toCome.reduce((sum, row) => sum + (row.amount ?? 0), 0)).toBe(month.left);
    agrees(open);
    clock.now = new Date('2026-12-28T12:00:00.000Z');
    await upload(IBANS.private, 10_400, [{ day: '2026-12-28', text: 'E-Banking Auftrag (eBill) Muster Telecom Bezahlt für: Anna Muster', amount: -120 }]);
    const { plan: paid } = await send('GET', '/api/plan');
    expect(paid.overview.paid.find((part) => part.key === 'fixed')).toMatchObject({ amount: 120 });
    expect(paid.month.left).toBe(open.month.left);
    agrees(paid);
    await app.close();
  });

  it('takes a bill off once that was paid just before the salary, and lists taxes that are still to be moved', async () => {
    const early = { day: '2026-12-17', text: 'E-Banking Auftrag (eBill) Muster Telecom Bezahlt für: Anna Muster', amount: -120 };
    const lines = [...PRIVATE, early].sort((a, b) => a.day.localeCompare(b.day));
    const { send, upload, app, clock } = await planServer('2026-12-22T12:00:00.000Z', lines.filter((line) => line.day <= '2026-12-22'));
    const agrees = ({ month, everyday, overview }: PlanResponse) => expect(Math.round((everyday + overview.toCome.reduce((sum, row) => sum + (row.amount ?? 0), 0)) * 100) / 100).toBe(month.left);
    const { plan } = await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Phone', amount: 120, every: 'month', next: '2026-12-20' }] });
    expect(plan.costs[0]!.paid).toBe(true);
    expect(plan.overview.paid.map((part) => part.key)).toEqual(['spent']);
    agrees(plan);
    // Put aside, but still on the account: to come. Once it is moved: paid. The same is left.
    const { plan: aside } = await send('POST', '/api/plan/taxes', { amount: 300 });
    expect(aside.overview.toCome).toContainEqual(expect.objectContaining({ name: 'Taxes, to savings', amount: -300 }));
    expect(aside.month.left).toBe(plan.month.left - 300);
    agrees(aside);
    checkOverview(aside);
    clock.now = new Date('2026-12-24T12:00:00.000Z');
    await upload(IBANS.private, aside.everyday, [{ day: '2026-12-23', text: `Übertrag auf ${IBANS.savings}`, amount: -300 }]);
    await upload(IBANS.savings, 1100, [{ day: '2026-12-23', text: `Übertrag von ${IBANS.private}`, amount: 300 }]);
    const { plan: moved } = await send('GET', '/api/plan');
    expect(moved.overview.paid.find((part) => part.key === 'taxes')).toMatchObject({ amount: 300 });
    expect(moved.overview.toCome.map((row) => row.name)).not.toContain('Taxes, to savings');
    expect(moved.month.left).toBe(aside.month.left);
    agrees(moved);
    await app.close();
  });

  it('leaves out the account funds are bought from', async () => {
    const { plan, upload, app } = await planServer('2027-01-05T12:00:00.000Z');
    const before = await plan();
    await upload(IBANS.funds, 250, [{ day: '2026-12-28', text: 'Gutschrift Oma', amount: 100 }, { day: '2026-12-29', text: 'Zeichnung 1, Muster Fonds Valoren-Nr. 1234567, Kurs CHF 99', amount: -99 }]);
    expect((await plan()).month).toEqual(before.month);
    await app.close();
  });

  it('leaves out what was cancelled, and says so when it is charged again', async () => {
    const card = (day: string) => ({ day, text: `Einkauf Netflix ${day.split('-').reverse().join('.')}, 10:00, Visa`, amount: -20 });
    const { plan, send, upload, app, clock } = await planServer('2027-01-01T12:00:00.000Z', [...PRIVATE, card('2026-11-30'), card('2026-12-30')].sort((a, b) => a.day.localeCompare(b.day)));
    const film = (await plan()).suggestions.find((item) => item.kind === 'subscription')!;
    const { plan: cancelled } = await send('POST', '/api/plan/costs', { costs: [{ ...film, state: 'cancelled' }] });
    expect([cancelled.suggestions.length, cancelled.costs, cancelled.again]).toEqual([1, [], []]);
    // Undone: suggested as before.
    const { plan: undone } = await send('DELETE', `/api/plan/costs/${(cancelled as PlanResponse & { added: string[] }).added[0]!}`);
    expect(undone.suggestions).toHaveLength(2);
    await send('POST', '/api/plan/costs', { costs: [{ ...film, state: 'cancelled' }] });
    clock.now = new Date('2027-01-31T06:00:00.000Z');
    await upload(IBANS.private, 9360, [card('2027-01-30')]);
    const after = await plan();
    expect(after.again).toMatchObject([{ name: 'Netflix', day: '2027-01-30', amount: 20 }]);
    expect(after.suggestions.filter((item) => item.kind === 'subscription')).toEqual([]);
    await app.close();
  });

  it('shows what comes every half year only under what is coming, and a cost without an amount as missing', async () => {
    const { send, app } = await planServer('2027-01-05T12:00:00.000Z');
    const { plan: before } = await send('GET', '/api/plan');
    const { plan } = await send('POST', '/api/plan/costs', { costs: [{ kind: 'subscription', name: 'Server', amount: 20, every: 'halfyear', next: '2027-06-27' }, { kind: 'fixed', name: 'Krankenkasse', amount: null, every: 'month', next: '2027-01-20' }] });
    expect(plan.overview.toCome).toMatchObject([{ day: '2027-01-20', name: 'Krankenkasse', amount: null }]);
    // From the salary on: every cost once, with its first charge.
    expect(plan.coming.filter((item) => item.kind === 'cost')).toMatchObject([{ day: '2027-02-20', name: 'Krankenkasse', amount: null }, { day: '2027-06-27', name: 'Server', amount: -20, every: 'halfyear' }]);
    expect(plan.costs.map((item) => [item.name, item.amount])).toEqual([['Server', 20], ['Krankenkasse', null]]);
    expect(plan.month).toEqual(before.month);
    await app.close();
  });

  it('keeps the other suggestions when one of the same provider is taken or dropped', async () => {
    const card = (day: string, name: string, amount: number) => ({ day, text: `Einkauf Netflix ${name} ${day.split('-').reverse().join('.')}, 10:00, Visa`, amount });
    const lines = [...PRIVATE, card('2026-11-05', 'Film', -20), card('2026-12-05', 'Film', -20), card('2026-11-10', 'Musik', -19), card('2026-12-10', 'Musik', -19), card('2026-12-28', 'Neu', -21)].sort((a, b) => a.day.localeCompare(b.day));
    const { plan, send, app } = await planServer('2027-01-01T12:00:00.000Z', lines);
    const amounts = (of: PlanResponse) => of.suggestions.filter((item) => item.kind === 'subscription').map((item) => item.amount);
    const { suggestions, ...first } = await plan();
    expect(amounts({ ...first, suggestions })).toEqual([20, 19, 21]);
    const film = suggestions.find((item) => item.amount === 20)!;
    expect(amounts((await send('POST', '/api/plan/costs', { costs: [film] })).plan)).toEqual([19, 21]);
    const music = suggestions.find((item) => item.amount === 19)!;
    expect(amounts((await send('POST', '/api/plan/costs', { costs: [{ ...music, state: 'off' }] })).plan)).toEqual([21]);
    await app.close();
  });

  it('counts a yearly bill until it is paid, and never as a fixed cost afterwards', async () => {
    const { plan, send, upload, app } = await planServer('2027-01-05T12:00:00.000Z');
    await send('POST', '/api/plan/costs', { costs: [{ kind: 'subscription', name: 'Bahn', amount: 900, every: 'year', next: '2027-01-08' }] });
    const open = await plan();
    expect(open.month).toMatchObject({ fixed: { total: 900, open: 900 }, spent: 1100, free: 2000 });
    await upload(IBANS.private, 9400, [{ day: '2027-01-05', text: 'Einkauf Bahn Muster 05.01.2027, 10:00, Visa', amount: -900 }]);
    const paid = await plan();
    expect(paid.month).toMatchObject({ fixed: { total: 0, open: 0 }, spent: 2000, free: 2000 });
    expect(paid.costs).toMatchObject([{ next: '2028-01-08' }]);
    await app.close();
  });

  it('never changes what is free when money moves between own accounts, and asks for the goal of money taken', async () => {
    const { plan, send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z');
    await send('POST', '/api/plan/goals', { name: 'Car', target: 20_000, perMonth: 0 });
    const { plan: before } = await send('POST', '/api/plan/goals', { name: 'Licence', target: 3000, perMonth: 600, saved: 200 });
    expect(before.savings.goals).toMatchObject([{ name: 'Car', main: true, saved: 900 }, { name: 'Licence', main: false, saved: 200 }]);
    expect(before.month.saving.goals).toBe(600);
    clock.now = new Date('2027-01-08T12:00:00.000Z');
    await upload(IBANS.private, 9400, [{ day: '2027-01-06', text: `Übertrag auf ${IBANS.savings}`, amount: -800 }, { day: '2027-01-07', text: `Übertrag von ${IBANS.savings}`, amount: 300 }]);
    await upload(IBANS.savings, 1100, [{ day: '2027-01-06', text: `Übertrag von ${IBANS.private}`, amount: 800 }, { day: '2027-01-07', text: `Übertrag auf ${IBANS.private}`, amount: -300 }]);
    const after = await plan();
    // 600 were planned, 800 went there and 300 came back to be spent.
    expect(after.month.free).toBe(before.month.free + 100);
    expect(after.savings.goals.map((goal) => goal.saved)).toEqual([800, 800]);
    expect(after.questions).toMatchObject([{ kind: 'taken', day: '2027-01-07', amount: 300 }]);
    const licence = after.savings.goals[1]!.id;
    const { plan: answered } = await send('PUT', `/api/plan/answers/${after.questions[0]!.entryId}`, { to: { goalId: licence } });
    expect(answered.questions).toEqual([]);
    expect(answered.savings.goals).toMatchObject([{ saved: 1100, used: 0, taken: [] }, { saved: 500, used: 300, taken: [{ day: '2027-01-07', amount: 300, other: false }] }]);
    // Taxes come out of the rest, and lower what is free.
    const { plan: aside } = await send('POST', '/api/plan/taxes', { amount: 250.5 });
    expect(aside.savings.goals.map((goal) => goal.saved)).toEqual([849.5, 500]);
    expect(aside.savings.taxes).toMatchObject({ saved: 250.5, thisYear: 250.5, entries: [{ amount: 250.5 }] });
    // Planned are 600 and the taxes, 800 went there: 50.50 are still to come, and 300 are back.
    expect(aside.month.free).toBe(before.month.free + 49.5);
    // Another main goal, and one deleted: nothing gets lost.
    const { plan: main } = await send('PUT', `/api/plan/goals/${licence}`, { name: 'Licence', target: 3000, perMonth: 600, main: true });
    expect(main.savings.goals).toMatchObject([{ main: false, saved: 849.5 }, { main: true, saved: 500 }]);
    expect((await send('DELETE', `/api/plan/goals/${licence}`)).status).toBe(400);
    const { plan: one } = await send('DELETE', `/api/plan/goals/${main.savings.goals[0]!.id}`);
    expect(one.savings.goals).toMatchObject([{ saved: 1349.5 }]);
    for (const item of [before, after, answered, aside, main, one]) {
      expect(potSum(item)).toBe(item.savings.balance);
      expect(sumOf(item)).toBe(0);
    }
    await app.close();
  });

  it('asks where a large amount goes, also what a salary is above the usual', async () => {
    const { plan, send, app } = await planServer('2027-01-05T12:00:00.000Z', [...PRIVATE.slice(0, 4), { ...PRIVATE[4]!, amount: 7000 }, { day: '2026-12-28', text: 'Gutschrift Oma', amount: 600 }, { day: '2026-12-29', text: 'Gutschrift TWINT Muster, Beat', amount: 30 }]);
    await send('POST', '/api/plan/goals', { name: 'Car', target: 20_000, perMonth: 0 });
    const asked = await plan();
    expect(asked.month).toMatchObject({ salary: { amount: 4000 }, otherIn: 30, free: 4030 });
    expect(asked.questions.map(({ kind, amount }) => [kind, amount])).toEqual([['came', 600], ['came', 3000]]);
    const [gift, extra] = asked.questions as [PlanResponse['questions'][0], PlanResponse['questions'][0]];
    await send('PUT', `/api/plan/answers/${gift.entryId}`, { to: 'free' });
    const { plan: answered } = await send('PUT', `/api/plan/answers/${extra.entryId}`, { to: 'taxes' });
    expect(answered.month).toMatchObject({ salary: { amount: 7000 }, otherIn: 630, taxes: 3000, free: 4630 });
    expect(answered.questions).toEqual([]);
    expect(potSum(answered)).toBe(answered.savings.balance);
    await app.close();
  });

  it('keeps what was put aside from a salary, whatever the next ones are, also when it came in two bookings', async () => {
    const lines: Line[] = [...PRIVATE.slice(0, 5), { day: '2026-12-21', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 3000 }];
    const { plan, send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z', lines);
    await send('POST', '/api/plan/goals', { name: 'Car', target: 20_000, perMonth: 0 });
    const asked = await plan();
    expect(asked.questions).toMatchObject([{ kind: 'came', amount: 3000 }]);
    expect(asked.month).toMatchObject({ salary: { amount: 4000 }, free: 4000 });
    const { plan: answered } = await send('PUT', `/api/plan/answers/${asked.questions[0]!.entryId}`, { to: 'taxes' });
    expect(answered.month).toMatchObject({ salary: { amount: 7000 }, taxes: 3000, free: 4000 });
    clock.now = new Date('2027-01-26T12:00:00.000Z');
    await upload(IBANS.private, 13_500 - 3000, [{ day: '2027-01-25', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4300 }]);
    // The savings account holds less than that so far.
    expect((await plan()).savings).toMatchObject({ taxes: { saved: 1100 }, goals: [{ saved: 0 }] });
    expect((await plan()).reports[0]).toMatchObject({ result: 4000, saved: 3000 });
    await app.close();
  });

  it('still asks after the next salary, and keeps the sum of the month before', async () => {
    const { plan, upload, app, clock } = await planServer('2027-01-23T12:00:00.000Z');
    await upload(IBANS.private, 9400, [{ day: '2027-01-22', text: 'Gutschrift Oma', amount: 600 }]);
    const before = await plan();
    expect(before.questions).toHaveLength(1);
    clock.now = new Date('2027-01-26T12:00:00.000Z');
    await upload(IBANS.private, 10_000, [{ day: '2027-01-25', text: 'Gutschrift Muster AG Musterstrasse 1', amount: 4000 }]);
    const after = await plan();
    expect(after.questions).toMatchObject([{ kind: 'came', amount: 600 }]);
    expect(after.reports[0]!.result).toBe(before.month.free);
    await app.close();
  });

  it('pays what is taken from the savings account out of the pots, not out of the month', async () => {
    const { plan, send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z');
    await send('POST', '/api/plan/goals', { name: 'Car', target: 20_000, perMonth: 0 });
    const { plan: before } = await send('POST', '/api/plan/taxes', { amount: 500 });
    clock.now = new Date('2027-01-08T12:00:00.000Z');
    await upload(IBANS.savings, 1100, [{ day: '2027-01-07', text: 'E-Banking Auftrag Steueramt Muster', amount: -500 }, { day: '2027-01-07', text: 'Gutschrift Oma', amount: 20 }]);
    const taken = await plan();
    const { plan: after } = await send('PUT', `/api/plan/answers/${taken.questions[0]!.entryId}`, { to: 'taxes' });
    expect([taken.month.free, after.month.free]).toEqual([before.month.free, before.month.free]);
    expect(after.savings).toMatchObject({ balance: 620, taxes: { saved: 0, thisYear: 500 }, goals: [{ saved: 620 }] });
    // Deleting the goal that was there first brings nothing back.
    await send('POST', '/api/plan/goals', { name: 'New', target: 500, perMonth: 0, main: true });
    const { plan: left } = await send('DELETE', `/api/plan/goals/${after.savings.goals[0]!.id}`);
    expect(left.savings).toMatchObject({ taxes: { saved: 0 }, goals: [{ name: 'New', saved: 620 }] });
    await app.close();
  });

  it('counts what really went to the savings account when that is more than planned, once', async () => {
    const { plan, send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z');
    await send('POST', '/api/plan/goals', { name: 'Car', target: 20_000, perMonth: 0 });
    const before = await plan();
    expect(before.month.saving.goals).toBe(0);
    clock.now = new Date('2027-01-08T12:00:00.000Z');
    await upload(IBANS.private, 9400, [{ day: '2027-01-06', text: `Übertrag auf ${IBANS.savings}`, amount: -1000 }, { day: '2027-01-07', text: `Übertrag von ${IBANS.savings}`, amount: 200 }]);
    await upload(IBANS.savings, 1100, [{ day: '2027-01-06', text: `Übertrag von ${IBANS.private}`, amount: 1000 }, { day: '2027-01-07', text: `Übertrag auf ${IBANS.private}`, amount: -200 }, { day: '2027-01-07', text: 'Gutschrift Oma', amount: 50 }]);
    const moved = await plan();
    // 1'000 there, 200 back; what somebody else paid in is no saving of this salary.
    expect([moved.month.saving.goals, moved.month.free]).toEqual([800, before.month.free - 800]);
    // A part of it is for the taxes: they are taken off by themselves.
    const { plan: taxes } = await send('POST', '/api/plan/taxes', { amount: 300 });
    expect([taxes.month.saving.goals, taxes.month.taxes, taxes.month.free]).toEqual([500, 300, before.month.free - 800]);
    // 700 of the 900 planned went there: 200 are still to be moved, and the 200 that came back can be spent.
    const { plan: planned } = await send('PUT', `/api/plan/goals/${taxes.savings.goals[0]!.id}`, { name: 'Car', target: 20_000, perMonth: 900 });
    expect(planned.month.saving.goals).toBe(700);
    for (const item of [moved, taxes, planned]) expect([sumOf(item), potSum(item)]).toEqual([0, item.savings.balance]);
    await app.close();
  });

  it('counts money used for a goal as reached, and what it paid cancels out', async () => {
    const { plan, send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z');
    await send('POST', '/api/plan/goals', { name: 'Car', target: 20_000, perMonth: 0 });
    const { plan: before } = await send('POST', '/api/plan/goals', { name: 'Licence', target: 3000, perMonth: 0, saved: 600 });
    clock.now = new Date('2027-01-08T12:00:00.000Z');
    await upload(IBANS.private, 9400, [{ day: '2027-01-06', text: `Übertrag von ${IBANS.savings}`, amount: 300 }, { day: '2027-01-07', text: 'Einkauf Fahrschule Muster 07.01.2027, 10:00, Visa', amount: -300 }]);
    await upload(IBANS.savings, 1100, [{ day: '2027-01-06', text: `Übertrag auf ${IBANS.private}`, amount: -300 }]);
    const asked = await plan();
    expect(asked.month.free).toBe(before.month.free);
    expect(asked.overview.cameIn.entries.at(-1)).toMatchObject({ day: '2027-01-06', amount: 300 });
    const [car, licence] = asked.savings.goals.map((goal) => goal.id);
    const answer = async (to: object | string) => (await send('PUT', `/api/plan/answers/${asked.questions[0]!.entryId}`, { to })).plan;
    const pots = ({ savings }: PlanResponse) => savings.goals.map(({ saved, used }) => [saved, used]);
    const used = await answer({ goalId: licence });
    expect(pots(used)).toEqual([[500, 0], [300, 300]]);
    const other = await answer({ goalId: car, other: true });
    expect(pots(other)).toEqual([[200, 0], [600, 0]]);
    expect(other.savings.goals[0]!.taken).toMatchObject([{ amount: 300, other: true }]);
    // A fund for emergencies has to be filled up again. What is in it by hand is no use of it.
    await answer({ goalId: licence });
    const again = (await send('PUT', `/api/plan/goals/${licence}`, { name: 'Licence', target: 3000, perMonth: 0, refill: true })).plan;
    expect(pots(again)).toEqual([[500, 0], [300, 0]]);
    const back = (await send('PUT', `/api/plan/goals/${licence}`, { name: 'Licence', target: 3000, perMonth: 0, refill: false, saved: 100 })).plan;
    expect(pots(back)).toEqual([[700, 0], [100, 300]]);
    // Deleted: it was used, but not for the goal that gets the rest.
    const gone = (await send('DELETE', `/api/plan/goals/${licence}`)).plan;
    expect(pots(gone)).toEqual([[800, 0]]);
    for (const item of [asked, used, other, again, back, gone]) {
      expect([sumOf(item), potSum(item)]).toEqual([0, item.savings.balance]);
      checkOverview(item);
    }
    // Once the month is over, its report says that it took 300 from the savings.
    clock.now = new Date('2027-01-26T12:00:00.000Z');
    await upload(IBANS.private, 9400, [{ day: '2027-01-25', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 }]);
    expect((await plan()).reports[0]).toMatchObject({ cameIn: 4000, result: before.month.free - 300 });
    await app.close();
  });

  it('keeps what is left right when money goes there for taxes and some comes back', async () => {
    const { plan, send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z');
    const before = await plan();
    clock.now = new Date('2027-01-08T12:00:00.000Z');
    await upload(IBANS.private, 9100, [{ day: '2027-01-05', text: `Übertrag auf ${IBANS.savings}`, amount: -300 }, { day: '2027-01-06', text: `Übertrag von ${IBANS.savings}`, amount: 300 }, { day: '2027-01-07', text: 'Einkauf Fahrschule Muster 07.01.2027, 10:00, Visa', amount: -300 }]);
    await upload(IBANS.savings, 1100, [{ day: '2027-01-05', text: `Übertrag von ${IBANS.private}`, amount: 300 }, { day: '2027-01-06', text: `Übertrag auf ${IBANS.private}`, amount: -300 }]);
    await send('POST', '/api/plan/taxes', { amount: 300 });
    const after = await plan();
    expect(after.month.free).toBe(before.month.free - 300);
    checkOverview(after);
    await app.close();
  });

  it('keeps the amount of the month when a transfer fills the last goal', async () => {
    const { plan, send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z');
    const { plan: before } = await send('POST', '/api/plan/goals', { name: 'Car', target: 1500, perMonth: 400 });
    clock.now = new Date('2027-01-08T12:00:00.000Z');
    await upload(IBANS.private, 9400, [{ day: '2027-01-06', text: `Übertrag auf ${IBANS.savings}`, amount: -400 }]);
    await upload(IBANS.savings, 1100, [{ day: '2027-01-06', text: `Übertrag von ${IBANS.private}`, amount: 400 }]);
    expect((await plan()).savings.goals).toMatchObject([{ saved: 1500 }]);
    expect((await plan()).month.free).toBe(before.month.free);
    await app.close();
  });

  it('takes the amount the user entered until another one is charged', async () => {
    const { plan, send, upload, app, clock } = await planServer('2027-01-05T12:00:00.000Z');
    const { suggestions } = await plan();
    const { plan: taken } = await send('POST', '/api/plan/costs', { costs: suggestions });
    const { plan: changed } = await send('PUT', `/api/plan/costs/${taken.costs[0]!.id}`, { ...suggestions[0]!, kind: 'subscription', amount: 1200 });
    expect(changed.costs).toMatchObject([{ amount: 1200 }]);
    expect(changed.coming.find((item) => item.kind === 'cost')).toMatchObject({ amount: -1200 });
    clock.now = new Date('2027-02-02T12:00:00.000Z');
    await upload(IBANS.private, 9400, [{ day: '2027-01-31', text: 'Dauerauftrag Anna Vermieter', amount: -1100 }]);
    expect((await plan()).costs).toMatchObject([{ amount: 1100 }]);
    expect((await plan()).coming.find((item) => item.kind === 'cost')).toMatchObject({ amount: -1100 });
    await app.close();
  });

  it('refuses what makes no sense', async () => {
    const { send, app } = await planServer('2027-01-05T12:00:00.000Z');
    for (const [method, url, body] of [
      ['POST', '/api/plan/goals', { name: '', target: 1, perMonth: 0 }],
      ['POST', '/api/plan/goals', { name: 'x', target: -1, perMonth: 0 }],
      ['POST', '/api/plan/taxes', { amount: 5, day: '2027-02-30' }],
      ['POST', '/api/plan/taxes', { amount: 5, day: '2027-02-20' }],
      ['POST', '/api/plan/costs', { costs: [{ kind: 'plan', name: 'x', amount: 1, every: 'month', next: '2027-02-01' }] }],
      ['PUT', '/api/plan/settings', { payday: 32 }],
    ] as const) expect((await send(method, url, body)).status, url).toBe(400);
    expect((await send('PUT', '/api/plan/answers/none', { to: 'free' })).status).toBe(404);
    const { plan } = await send('PUT', '/api/plan/settings', { salary: 4600, thirteenth: { amount: 4600, month: 11 }, messages: { report: false } });
    expect(plan.settings).toMatchObject({ salary: 4600, payday: 24, thirteenth: { month: 11 }, messages: { report: false, salary: true } });
    expect(plan.coming.filter((item) => item.kind === 'salary').map((item) => [item.day, item.amount])).toEqual([['2027-01-25', 4600], ['2027-11-24', 4600]]);
    await app.close();
  });

  it('reports a month: the result, one reason, and what was different, as far back as there are bookings', async () => {
    const food = (month: string, amount: number): Line => ({ day: `${month}-02`, text: `Einkauf Bäckerei Muster 02.${month.slice(5)}.2026, 10:00, Visa`, amount });
    const salary = (day: string): Line => ({ day, text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 });
    const gym: Line = { day: '2026-11-25', text: 'Einkauf Muster Fitness 25.11.2026, 10:00, Visa', amount: -4500 };
    // Paid by card on the last day, booked by the bank on the next.
    const late: Line = { day: '2026-12-18', text: 'Belastung, Revolut**1234* 17.12.2026, 06:05, Visa Debit-Nr. xxxx1234', amount: -20 };
    const lines = [salary('2026-08-24'), food('2026-09', -100), salary('2026-09-24'), food('2026-10', -100), salary('2026-10-26'), food('2026-11', -100), salary('2026-11-24'), gym, food('2026-12', -300), late, salary('2026-12-18')].sort((a, b) => a.day.localeCompare(b.day));
    const { plan, app } = await planServer('2026-12-20T12:00:00.000Z', lines);
    const { reports } = await plan();
    const report = reports[0];
    expect(report).toMatchObject({ from: '2026-11-24', cameIn: 4000, fixed: 0, saved: 0, spent: 4800, result: -800, reason: { name: 'Muster Fitness', amount: 4500, without: 3700 } });
    expect(report!.different).toMatchObject([{ category: 'leisure', spent: 4500, usual: 0, reason: 'Muster Fitness' }, { category: 'food', spent: 300, usual: 100, reason: null }]);
    expect(report!.accounts[0]!.balance).toBe(500 + 16_000 - 300 - 4500 - 300);
    expect(reports.map(({ from }) => from)).toEqual(['2026-11-24', '2026-10-26', '2026-09-24', '2026-08-24']);
    for (const older of reports) expect(Math.round((older.cameIn - older.fixed - older.saved - older.spent - older.result) * 100)).toBe(0);
    await app.close();
  });

  it('gives the plan to another service with its own key only', async () => {
    const { app, inject } = await planServer('2027-01-05T12:00:00.000Z');
    const ask = (headers: Record<string, string>) => app.inject({ url: '/api/feed/plan', headers });
    expect((await ask({})).statusCode).toBe(401);
    expect((await ask({ authorization: `Bearer ${KEY}`, 'x-forwarded-for': '203.0.113.7' })).statusCode).toBe(404);
    // Proxies that do not send the caller's address tell of themselves in other ways.
    for (const [name, value] of [['x-forwarded-proto', 'https'], ['x-forwarded-server', 'web'], ['via', '1.1 web'], ['cf-connecting-ip', '203.0.113.7'], ['x-real-ip', '203.0.113.7'], ['forwarded', 'for=203.0.113.7']] as const) {
      expect((await ask({ authorization: `Bearer ${KEY}`, [name]: value })).statusCode, name).toBe(404);
    }
    const answer = (await ask({ authorization: `Bearer ${KEY}` })).json() as PlanFeedResponse;
    expect(answer).toMatchObject({ salary: { perMonth: 4000, last: { day: '2026-12-18', amount: 4000 }, next: '2027-01-25', thirteenth: null }, savings: { balance: 1100, unassigned: 1100 } });
    expect((await inject({ url: '/api/feed/account' })).statusCode).toBe(404);
    await app.close();
  });
});

describe('messages', () => {
  it('begins with the news of today, one a day, never at night', async () => {
    const { send, upload, app, inject, clock } = await planServer('2027-01-05T12:00:00.000Z');
    const ask = async (after?: number) => (await inject({ url: `/api/plan/messages${after === undefined ? '' : `?after=${after}`}` })).json() as PlanMessagesResponse;
    await send('POST', '/api/plan/goals', { name: 'Car', target: 20_000, perMonth: 300 });
    const start = await ask();
    expect(start.messages).toEqual([]);
    clock.now = new Date('2027-01-25T02:00:00.000Z');
    await upload(IBANS.private, 9400, [{ day: '2027-01-22', text: `Übertrag von ${IBANS.savings}`, amount: 300 }, { day: '2027-01-25', text: 'Gutschrift Muster AG Musterstrasse 1', amount: 4000 }]);
    await upload(IBANS.savings, 1100, [{ day: '2027-01-22', text: `Übertrag auf ${IBANS.private}`, amount: -300 }]);
    expect((await ask(start.last)).messages).toEqual([]);
    clock.now = new Date('2027-01-25T09:00:00.000Z');
    const first = await ask(start.last);
    expect(first.messages).toMatchObject([{ kind: 'taken', title: '300 withdrawn from savings', hiddenTitle: 'Withdrawn from savings', answers: [{ label: 'Car' }, { label: 'Something else', to: { other: true } }, { label: 'Taxes', to: 'taxes' }] }]);
    expect((await ask(start.last)).messages).toEqual(first.messages);
    expect((await ask(first.last)).messages).toEqual([]);
    clock.now = new Date('2027-01-26T09:00:00.000Z');
    const second = await ask(first.last);
    expect(second.messages).toMatchObject([{ kind: 'salary', text: expect.stringMatching(/^Left until 24 February: \d/) }]);
    clock.now = new Date('2027-01-27T09:00:00.000Z');
    expect((await ask(second.last)).messages).toMatchObject([{ kind: 'report' }]);
    await app.close();
  });

  it('says only once that a bill cannot be paid, and knows a 13th salary that came already', async () => {
    const { send, app, inject, clock } = await planServer('2027-01-05T12:00:00.000Z', PRIVATE.map((line) => (line.day === '2026-12-18' ? { ...line, amount: 8000 } : line)));
    await send('PUT', '/api/plan/settings', { salary: 4000, thirteenth: { amount: 4000, month: 12 } });
    const { plan } = await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Zahnarzt', amount: 20_000, every: 'month', next: '2027-01-08' }, { kind: 'fixed', name: 'Garage', amount: 300, every: 'month', next: '2027-01-09' }] });
    expect(plan.coming.filter((item) => item.name === '13th salary')).toMatchObject([{ day: '2027-12-24' }]);
    let { last } = (await inject({ url: '/api/plan/messages' })).json() as PlanMessagesResponse;
    const kinds: string[] = [];
    // The first run knows everything there is already: a new cost makes news.
    await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Reparatur', amount: 20_000, every: 'month', next: '2027-01-07' }] });
    for (const day of ['06', '07', '09', '12', '14']) {
      clock.now = new Date(`2027-01-${day}T12:00:00.000Z`);
      const answer = (await inject({ url: `/api/plan/messages?after=${last}` })).json() as PlanMessagesResponse;
      kinds.push(...answer.messages.map((message) => message.kind));
      last = answer.last;
    }
    expect(kinds.filter((kind) => kind === 'tight')).toEqual(['tight']);
    await app.close();
  });

  it('takes another amount every year, and asks for the next one in November', async () => {
    const { db, send, app, clock } = await planServer('2027-01-05T12:00:00.000Z');
    const kasse = { kind: 'fixed', name: 'Kasse', amount: null, every: 'month', next: '2028-01-31', from: '2028-01', newEveryYear: true };
    const { plan: first } = await send('POST', '/api/plan/costs', { costs: [kasse] });
    expect(first.costs).toMatchObject([{ amount: null, asked: { year: 2028 } }]);
    expect(first.coming.map((item) => item.name)).toEqual(['Salary']);
    const asked = async (day: string) => {
      clock.now = new Date(`${day}T06:00:00.000Z`);
      return draftsOf({ ...first, costs: buildPlan(db, clock.now).costs, today: day }, []).filter((draft) => draft.key.includes('asked:')).map((draft) => draft.title);
    };
    expect([await asked('2027-10-31'), await asked('2027-11-01')]).toEqual([[], ['Kasse 2028']]);
    const { id } = first.costs[0]!;
    clock.now = new Date('2027-11-05T12:00:00.000Z');
    updateCost(db, id, { ...kasse, amount: 350 } as never, '2027-11-05', { 2028: 350 });
    expect([await asked('2027-11-06'), await asked('2028-10-31'), await asked('2028-11-02')]).toEqual([[], [], ['Kasse 2029']]);
    expect(buildPlan(db, new Date('2028-02-01T12:00:00.000Z')).costs).toMatchObject([{ amount: 350, asked: { year: 2028 } }]);
    expect(buildPlan(db, new Date('2029-01-02T12:00:00.000Z')).costs).toMatchObject([{ amount: null, asked: { year: 2029 } }]);
    await app.close();
  });

  it('says at once when the account would be empty', async () => {
    const { send, app, inject, clock } = await planServer('2027-01-05T12:00:00.000Z');
    const { last } = (await inject({ url: '/api/plan/messages' })).json() as PlanMessagesResponse;
    clock.now = new Date('2027-01-06T12:00:00.000Z');
    const { plan } = await send('POST', '/api/plan/costs', { costs: [{ kind: 'fixed', name: 'Zahnarzt', amount: 12_000, every: 'month', next: '2027-01-08' }] });
    expect(plan.overview.toCome).toMatchObject([{ name: 'Zahnarzt', short: true }]);
    const { messages } = (await inject({ url: `/api/plan/messages?after=${last}` })).json() as PlanMessagesResponse;
    expect(messages.map((message) => message.kind)).toEqual(['tight', 'over']);
    expect(messages[0]!.text).toBe("Zahnarzt: 12'000 on 8 January, your accounts hold 9'400");
    await app.close();
  });
});

describe('shops the rules do not know', () => {
  /** An AI that answers what `reply` says, and what it was asked. */
  // Windows has no sockets in folders.
  const itWithSocket = it.skipIf(process.platform === 'win32');
  async function fakeAi(name: string, reply: () => unknown) {
    const path = join(folder, name);
    const asked: Record<string, unknown>[] = [];
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      let text = '';
      socket.on('data', (part) => (text += part.toString()));
      socket.on('end', () => {
        asked.push(JSON.parse(text) as Record<string, unknown>);
        const answer = reply();
        socket.end(answer === null ? '' : JSON.stringify(answer));
      });
    });
    await new Promise<void>((resolve) => server.listen(path, resolve));
    return { path, asked, close: () => new Promise((resolve) => server.close(resolve)) };
  }
  const paid = (day: string, name: string, amount: number): Line => ({ day, text: `Einkauf ${name} ${day.split('-').reverse().join('.')}, 10:00, Visa`, amount });
  const person: Line = { day: '2026-12-30', text: 'Zahlung TWINT Muster, Beat CHF 50.00', amount: -50 };

  it('asks once about a new one, and remembers the category for all its payments', async () => {
    const lines = [...PRIVATE, paid('2026-10-28', 'Altwaren Xy', -40), person].sort((a, b) => a.day.localeCompare(b.day));
    const { upload, app, inject, clock } = await planServer('2027-01-05T12:00:00.000Z', lines);
    const messages = async (after: number) => (await inject({ url: `/api/plan/messages?after=${after}` })).json() as PlanMessagesResponse;
    const shops = async () => ((await inject({ url: '/api/plan/shops' })).json() as UnknownShopsResponse).shops;
    const { last } = await messages(0);
    clock.now = new Date('2027-01-07T12:00:00.000Z');
    await upload(IBANS.private, 9310, [paid('2027-01-06', 'Praxis Neu', -85), paid('2027-01-06', 'Klein Xy', -4)]);
    // Neither the old one, nor the small one, nor a person is asked about; the old one is in the list.
    const first = await messages(last);
    expect(first.messages).toMatchObject([{ kind: 'shop', title: 'New: Praxis Neu, 85', hiddenTitle: 'A new shop', answers: [{ label: 'Food and drink' }] }]);
    // Without an AI nothing asks for words, and none are taken.
    expect(first.messages[0]!.answers.some((answer) => 'input' in answer)).toBe(false);
    expect((await inject({ method: 'PUT', url: `/api/plan/shops/${(await shops())[0]!.entryId}`, payload: { text: 'Zahnarzt' } })).statusCode).toBe(400);
    expect((await shops()).map((shop) => [shop.name, shop.amount])).toEqual([['Praxis Neu', 85], ['Altwaren Xy', 40]]);
    const { path, body } = first.messages[0]!.answers[0] as { path: string; body: object };
    const answer = await inject({ method: 'PUT', url: path, payload: body });
    expect(answer.json()).toMatchObject({ name: 'Praxis Neu', category: { id: 'food' } });
    expect((await shops()).map((shop) => shop.name)).toEqual(['Altwaren Xy']);
    clock.now = new Date('2027-01-09T12:00:00.000Z');
    await upload(IBANS.private, 9221, [paid('2027-01-08', 'Praxis Neu', -30)]);
    expect((await messages(first.last)).messages).toEqual([]);
    expect((await shops()).map((shop) => shop.name)).toEqual(['Altwaren Xy']);
    // The name of a person never goes to the AI.
    const beat = (await inject({ url: '/api/transactions?category=people' })).json() as { rows: { entryId: string }[] };
    expect((await inject({ method: 'PUT', url: `/api/plan/shops/${beat.rows[0]!.entryId}`, payload: { text: 'ein Freund' } })).statusCode).toBe(400);
    await app.close();
  });

  itWithSocket('lets the AI sort words, tells what it made of them, and gives it nothing but the name and the words', async () => {
    const ai = await fakeAi('ai1', () => ({ kategorie: 'neu', name: ' Health <b>(Zahn):  and everything else around it', abo: 'jahr' }));
    const { config, plan, app, inject } = await planServer('2027-01-05T12:00:00.000Z', [...PRIVATE, paid('2026-12-31', 'Praxis Neu', -85)]);
    config.aiSocket = ai.path;
    const server = await createTestServer({ ...(await planServer('2027-01-05T12:00:00.000Z', [...PRIVATE, paid('2026-12-31', 'Praxis Neu', -85)])), config: { ...config, aiSocket: ai.path } });
    const { shops } = (await server.inject({ url: '/api/plan/shops' })).json() as UnknownShopsResponse;
    const { last } = (await server.inject({ url: '/api/plan/messages' })).json() as PlanMessagesResponse;
    const answer = (await server.inject({ method: 'PUT', url: `/api/plan/shops/${shops[0]!.entryId}`, payload: { text: ' Zahnarzt, jedes Jahr ' }, headers: { 'x-wealthview-widget': '1' } })).json() as ShopAnswerResponse;
    expect(answer).toMatchObject({ name: 'Praxis Neu', category: { name: 'Health b (Zahn): and everything else aro', own: true } });
    expect(ai.asked).toHaveLength(1);
    expect(Object.keys(ai.asked[0]!).sort()).toEqual(['geschaeft', 'kategorien', 'text']);
    expect(ai.asked[0]).toMatchObject({ geschaeft: 'Praxis Neu', text: 'Zahnarzt, jedes Jahr' });
    expect(((await server.inject({ url: `/api/plan/messages?after=${last}` })).json() as PlanMessagesResponse).messages).toMatchObject([{ kind: 'shop', title: 'Praxis Neu: Health b (Zahn): and everything else aro', path: `/transactions?category=${answer.category!.id}&entry=${shops[0]!.entryId}`, answers: [] }]);
    expect(((await server.inject({ url: '/api/plan' })).json() as PlanResponse).suggestions).toContainEqual(expect.objectContaining({ name: 'Praxis Neu', amount: 85, note: 'new', every: 'year', next: '2027-12-31' }));
    // Another category, picked by the user: how often it is paid stays known.
    await server.inject({ method: 'PUT', url: `/api/entries/${shops[0]!.entryId}/category`, payload: { category: 'leisure' } });
    expect(((await server.inject({ url: '/api/plan' })).json() as PlanResponse).suggestions).toContainEqual(expect.objectContaining({ name: 'Praxis Neu', every: 'year' }));
    expect((await plan()).ready).toBe(true);
    expect((await inject({ url: '/api/plan/shops' })).statusCode).toBe(200);
    await app.close();
    await server.app.close();
    await ai.close();
  });

  itWithSocket('sends no words of a shop that got its category meanwhile', async () => {
    const lines = [...PRIVATE, paid('2026-12-30', 'Laden Xy', -40), paid('2026-12-31', 'Praxis Neu', -85)];
    const parts = await planServer('2027-01-05T12:00:00.000Z', lines);
    let work = true;
    const pick = { run: () => Promise.resolve() as Promise<unknown> };
    const asked: string[] = [];
    const server = createServer({ allowHalfOpen: true }, (socket) => {
      let text = '';
      socket.on('data', (part) => (text += part.toString()));
      socket.on('end', () => {
        asked.push((JSON.parse(text) as { geschaeft: string }).geschaeft);
        void (work ? pick.run() : Promise.resolve()).then(() => socket.end(''));
      });
    });
    const path = join(folder, 'ai3');
    await new Promise<void>((resolve) => server.listen(path, resolve));
    const app = await createTestServer({ ...parts, config: { ...parts.config, aiSocket: path, now: () => parts.clock.now } });
    const shops = ((await app.inject({ url: '/api/plan/shops' })).json() as UnknownShopsResponse).shops;
    for (const shop of shops) await app.inject({ method: 'PUT', url: `/api/plan/shops/${shop.entryId}`, payload: { text: 'etwas' } });
    asked.length = 0;
    // While the first is asked about again, the other one is picked.
    pick.run = () => {
      work = false;
      return app.inject({ method: 'PUT', url: `/api/plan/shops/${shops.find((shop) => shop.name !== asked[0])!.entryId}`, payload: { category: 'shopping' } });
    };
    parts.clock.now = new Date('2027-01-05T12:40:00.000Z');
    await app.inject({ url: '/api/plan/shops' });
    await expect.poll(() => work).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(asked).toHaveLength(1);
    await parts.app.close();
    await app.app.close();
    await new Promise((resolve) => server.close(resolve));
  });

  itWithSocket('keeps the words when the AI fails, and tries again later', async () => {
    let reply: unknown = null;
    const ai = await fakeAi('ai2', () => reply);
    const parts = await planServer('2027-01-05T12:00:00.000Z', [...PRIVATE, paid('2026-12-31', 'Praxis Neu', -85)]);
    const server = await createTestServer({ ...parts, config: { ...parts.config, aiSocket: ai.path, now: () => parts.clock.now } });
    const shops = async () => ((await server.inject({ url: '/api/plan/shops' })).json() as UnknownShopsResponse).shops;
    const { entryId } = (await shops())[0]!;
    // No answer, one that names no category, and nonsense.
    for (const bad of [null, { kategorie: 'fremd', name: '', abo: 'nein' }, ['x']]) {
      reply = bad;
      expect((await server.inject({ method: 'PUT', url: `/api/plan/shops/${entryId}`, payload: { text: 'Zahnarzt' } })).json()).toEqual({ name: 'Praxis Neu', category: null });
      expect(await shops()).toMatchObject([{ text: 'Zahnarzt' }]);
    }
    // Picked meanwhile in the booking: that stays, whatever the AI says later.
    reply = { kategorie: 'leisure', name: '', abo: 'nein' };
    await server.inject({ method: 'PUT', url: `/api/entries/${entryId}/category`, payload: { category: 'shopping' } });
    parts.clock.now = new Date('2027-01-05T12:40:00.000Z');
    const before = ai.asked.length;
    expect(await shops()).toEqual([]);
    expect(ai.asked).toHaveLength(before);
    reply = null;
    await server.inject({ method: 'PUT', url: `/api/plan/shops/${entryId}`, payload: { text: 'Zahnarzt' } });
    reply = { kategorie: 'leisure', name: '', abo: 'nein' };
    parts.clock.now = new Date('2027-01-05T13:20:00.000Z');
    await shops();
    await expect.poll(async () => (await shops()).length).toBe(0);
    for (const payload of [{}, { text: ' ' }, { text: 'x'.repeat(201) }]) expect((await server.inject({ method: 'PUT', url: `/api/plan/shops/${entryId}`, payload })).statusCode).toBe(400);
    await parts.app.close();
    await server.app.close();
    await ai.close();
  });
});

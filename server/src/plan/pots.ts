// The pots on the savings account. Every goal gets its amount per month out of what comes in; the main goal has what is
// left of the balance, so the pots and the taxes together are always exactly the balance. Counted in Rappen.
import type { PlanGoal } from '@wealthview/shared';
import { monthAfter } from './months';

export interface GoalRule {
  fromDay: string;
  target: number;
  perMonth: number;
}

export interface GoalRow {
  id: string;
  name: string;
  main: boolean;
  /** Has to be filled up again after use. */
  refill: boolean;
  /** Oldest first, at least one. A new one counts from its day on. */
  rules: GoalRule[];
}

export interface PotFacts {
  /** Oldest first. The main goal is one of them (or there are none). */
  goals: GoalRow[];
  /** Of the savings account, oldest first; interest is left out: it belongs to the rest. */
  bookings: { entryId: string; day: string; amount: number }[];
  balance: number;
  /** From the main goal into another one. */
  moves: { goalId: string; day: string; amount: number }[];
  /** Where taken money came from; `other`: it was not for that goal. */
  taken: ReadonlyMap<string, { goalId: string; other?: boolean } | 'taxes'>;
  /** Put aside for taxes. */
  taxes: { day: string; amount: number }[];
  /** The salary month a day is in. */
  monthOf(day: string): string;
}

export interface Pots {
  balance: number;
  taxes: number;
  /** By goal, the main one too. */
  goals: Map<string, number>;
  /** By goal: taken out for its purpose. It is not on the account any more, but it was saved. */
  used: Map<string, number>;
  /** What the goals got in a salary month so far, by goal. */
  given(month: string): Map<string, number>;
  unassigned: number;
}

const cents = (value: number) => Math.round(value * 100);

/** The rule of a day; before the first one that one. */
export const ruleOn = (goal: GoalRow, day: string): GoalRule => goal.rules.filter((rule) => rule.fromDay <= day).at(-1) ?? goal.rules[0]!;

export function potsOf({ goals, bookings, balance, moves, taken, taxes, monthOf }: PotFacts): Pots {
  const main = goals.find((goal) => goal.main);
  const others = goals.filter((goal) => goal !== main);
  const pots = new Map(others.map((goal) => [goal.id, 0]));
  const used = new Map(goals.map((goal) => [goal.id, 0]));
  const counts = new Set(goals.filter((goal) => !goal.refill).map((goal) => goal.id));
  const given = new Map<string, Map<string, number>>();
  let aside = 0;
  // Within a day: what the user changes in a pot is said of what the bookings left in it.
  const events = [
    ...taxes.map((tax) => ({ day: tax.day, tax })),
    ...bookings.map((booking) => ({ day: booking.day, booking })),
    ...moves.map((move) => ({ day: move.day, move })),
  ].sort((a, b) => a.day.localeCompare(b.day));
  for (const event of events) {
    if ('tax' in event) {
      aside += cents(event.tax.amount);
      continue;
    }
    if ('move' in event) {
      const { goalId, amount } = event.move;
      if (pots.has(goalId)) pots.set(goalId, Math.max(0, pots.get(goalId)! + cents(amount)));
      continue;
    }
    const { entryId, day, amount } = event.booking;
    if (amount < 0) {
      const from = taken.get(entryId);
      if (from === 'taxes') aside = Math.max(0, aside + cents(amount));
      else if (from) {
        if (pots.has(from.goalId)) pots.set(from.goalId, Math.max(0, pots.get(from.goalId)! + cents(amount)));
        if (!from.other && counts.has(from.goalId)) used.set(from.goalId, used.get(from.goalId)! - cents(amount));
      }
      continue;
    }
    const month = monthOf(day);
    const ofMonth = given.get(month) ?? new Map<string, number>();
    given.set(month, ofMonth);
    let left = cents(amount);
    for (const goal of others) {
      // What was there on the day it was made is in its first amount.
      if (day <= goal.rules[0]!.fromDay) continue;
      const { target, perMonth } = ruleOn(goal, day);
      const part = Math.max(0, Math.min(left, cents(perMonth) - (ofMonth.get(goal.id) ?? 0), cents(target) - pots.get(goal.id)! - used.get(goal.id)!));
      pots.set(goal.id, pots.get(goal.id)! + part);
      ofMonth.set(goal.id, (ofMonth.get(goal.id) ?? 0) + part);
      left -= part;
    }
    if (main) ofMonth.set(main.id, Math.min(cents(ruleOn(main, day).perMonth), (ofMonth.get(main.id) ?? 0) + left));
  }
  let rest = cents(balance) - aside - [...pots.values()].reduce((sum, value) => sum + value, 0);
  // Less is there than the pots say: it is missing in the last one first, in the taxes at the very end.
  for (const id of [...pots.keys()].reverse()) {
    if (rest >= 0) break;
    const part = Math.min(-rest, pots.get(id)!);
    pots.set(id, pots.get(id)! - part);
    rest += part;
  }
  if (rest < 0) {
    const part = Math.min(-rest, aside);
    aside -= part;
    rest += part;
  }
  const result = new Map(goals.map((goal) => [goal.id, (goal === main ? rest : pots.get(goal.id)!) / 100]));
  return {
    balance: cents(balance) / 100,
    taxes: aside / 100,
    goals: result,
    used: new Map([...used].map(([id, value]) => [id, value / 100])),
    given: (month) => new Map([...(given.get(month) ?? [])].map(([id, value]) => [id, value / 100])),
    unassigned: main ? 0 : rest / 100,
  };
}

/** What of each goal is reached: in its pot, or used for it already. */
export const reachedOf = (pots: Pots) => new Map([...pots.goals].map(([id, saved]) => [id, Math.round((saved + (pots.used.get(id) ?? 0)) * 100) / 100]));

/** What goes into the pots every month: the amount of a full one goes to the main goal, until all are full. */
export function savedPerMonth(goals: GoalRow[], reached: ReadonlyMap<string, number>, day: string): number {
  const rules = goals.map((goal) => ({ ...ruleOn(goal, day), reached: reached.get(goal.id) ?? 0 }));
  return rules.some((rule) => rule.reached < rule.target) ? rules.reduce((sum, rule) => sum + rule.perMonth, 0) : 0;
}

/** Longer than this is not worth a date. */
const MOST_MONTHS = 600;

/** The goals as the page shows them, with the month each is full. `month`: the salary month that is running. */
export function goalsOf(goals: GoalRow[], pots: Pots, month: string, day: string, taken: ReadonlyMap<string, PlanGoal['taken']> = new Map()): PlanGoal[] {
  const list = goals.map((goal): PlanGoal => ({ id: goal.id, name: goal.name, main: goal.main, saved: pots.goals.get(goal.id)!, used: pots.used.get(goal.id)!, refill: goal.refill, taken: taken.get(goal.id) ?? [], doneIn: null, target: ruleOn(goal, day).target, perMonth: ruleOn(goal, day).perMonth }));
  const now = pots.given(month);
  const already = reachedOf(pots);
  const reached = new Map(already);
  const total = savedPerMonth(goals, already, day);
  const isOpen = (goal: PlanGoal) => goal.doneIn === null && already.get(goal.id)! < goal.target;
  const main = list.find((goal) => goal.main);
  if (!main || total === 0) return list;
  let open = total - [...now.values()].reduce((sum, value) => sum + value, 0);
  for (let count = 0; count < MOST_MONTHS && list.some(isOpen); count += 1) {
    for (const goal of list.filter((item) => item !== main)) {
      const part = Math.max(0, Math.min(open, goal.perMonth - (count === 0 ? (now.get(goal.id) ?? 0) : 0), goal.target - reached.get(goal.id)!));
      reached.set(goal.id, reached.get(goal.id)! + part);
      open -= part;
    }
    reached.set(main.id, reached.get(main.id)! + open);
    for (const goal of list) if (isOpen(goal) && reached.get(goal.id)! >= goal.target - 0.005) goal.doneIn = monthAfter(month, count);
    open = total;
  }
  return list;
}

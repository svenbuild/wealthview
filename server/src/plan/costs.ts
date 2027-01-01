// What is charged again and again: when it is due, which booking paid it, and which ones the bookings show.
import { addDays, DAY_MS, type PlanCost, type PlanCostKind, type PlanCostState, type PlanEvery, type PlanSuggestion } from '@wealthview/shared';
import { dayIn, monthAfter } from './months';

/** One booking at a bank, in CHF, signed. */
export interface Move {
  entryId: string;
  day: string;
  amount: number;
  use: 'in' | 'spent' | 'invested';
  /** Of what was spent. */
  category: string | null;
  /** Who it was with, as key and as name. */
  party: string | null;
  name: string | null;
  /** Paid by a standing order or a bill. */
  ordered: boolean;
  /** Paid by card or TWINT to a shop, not to a person. */
  isShop: boolean;
  /** To the broker: sent to its clearing account, or charged by one of its savings plans. */
  toBroker: boolean;
}

export interface Cost {
  id: string;
  kind: PlanCostKind;
  name: string;
  party: string | null;
  amount: number;
  /** The user does not know the amount yet: 0 stands for it. */
  isOpen: boolean;
  /** Its amount by calendar year, instead of `amount`. */
  years: Record<string, number> | null;
  every: PlanEvery;
  /** A day it is charged; the others follow from it. */
  nextDay: string;
  /** Day the user entered it: a subscription charged after it at another price costs that. */
  setDay: string;
  from: string | null;
  until: string | null;
}

/** What a cost is on a day. */
export function priced(cost: Cost, day: string): Cost {
  if (!cost.years) return cost;
  const amount = cost.years[day.slice(0, 4)];
  return { ...cost, amount: amount ?? 0, isOpen: amount === undefined };
}
/** From this month on the amounts of the next year are known. */
const ASKED_FROM = '11';
/** The year the user is asked the amount of, and what they said. */
export function askedOf(cost: Pick<Cost, 'years' | 'from'>, today: string): PlanCost['asked'] {
  if (!cost.years) return null;
  const year = [today, cost.from ?? ''].sort().at(-1)!.slice(0, 4);
  const asked = Number(year) + (year === today.slice(0, 4) && today.slice(5, 7) >= ASKED_FROM && cost.years[year] !== undefined ? 1 : 0);
  return { year: asked, amount: cost.years[asked] ?? null };
}

export interface Due {
  cost: Cost;
  day: string;
  paidBy: Move | null;
  /** What was charged, or will be; 0 when it did not come. */
  amount: number;
  /** The amount is not known. */
  isOpen: boolean;
}

/** Charged at most this many days before (a weekend) or after its day (a bill of half a year or a year is paid any time in between), and at most this much dearer or cheaper. */
const EARLY_DAYS = { month: 4, halfyear: 30, year: 30 };
const LATE_DAYS = { month: 10, halfyear: 30, year: 30 };
const NEAR_AMOUNT = 0.4;
/** The phone bill of a month with many calls, or a rate with a fee in it. */
const NEAR_BILL = 1;
/** Without the name of a shop only (nearly) the same amount is the same payment, and small ones never a lunch or a ticket. */
const SAME_AMOUNT = 0.02;
const TYPED_AMOUNT = 0.1;
const NO_SMALL_ONE = 100;
const BROKER_AMOUNT = 0.15;

/** Months from one charge to the next. */
export const STEP_MONTHS: Record<PlanEvery, number> = { month: 1, halfyear: 6, year: 12 };
/** Google Play takes the money for others: who it is for stands behind its name. */
const TILL = 'google ';
const NO_COST = new Set(['food', 'cash', 'people', 'transport']);

const daysBetween = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;
const isNear = (a: number, b: number, part: number) => Math.abs(a - b) <= Math.abs(b) * part;

const providers = new Map<string, string>();
/** Who it goes to, without the name of the product behind it: one provider can have several subscriptions. */
function providerOf(party: string): string {
  let provider = providers.get(party);
  if (provider === undefined) {
    if (providers.size >= 10_000) providers.clear();
    providers.set(party, (provider = readProvider(party)));
  }
  return provider;
}
function readProvider(party: string): string {
  if (party.startsWith(TILL)) return party.split(' ').slice(0, 2).join(' ');
  const first = party.split(/[\s.*]/)[0]!;
  return first.length >= 5 ? first : party;
}
const isSameProvider = (cost: Cost, move: Move) => cost.party !== null && move.party !== null && providerOf(cost.party) === providerOf(move.party);
/** The same name goes before another product of the provider. */
const nameRank = (cost: Cost, move: Move) => (cost.party !== null && cost.party === move.party ? 2 : isSameProvider(cost, move) ? 1 : 0);

/** Whether a booking is for this cost; its day is checked before. */
function pays(cost: Cost, move: Move): boolean {
  if (move.amount >= 0 || move.use === 'in') return false;
  if (cost.isOpen) return false;
  // The user's own name for what they send to the broker in euros.
  if (move.toBroker) return cost.party === null && isNear(-move.amount, cost.amount, BROKER_AMOUNT);
  if (move.use !== 'spent') return false;
  if (isSameProvider(cost, move)) return isNear(-move.amount, cost.amount, move.ordered || cost.kind === 'fixed' ? NEAR_BILL : NEAR_AMOUNT);
  // A shop can change its name.
  if (cost.party !== null) return (move.category === 'subscriptions' || move.category === 'fixed') && isNear(-move.amount, cost.amount, SAME_AMOUNT);
  if (NO_COST.has(move.category ?? '')) return cost.amount >= NO_SMALL_ONE && isNear(-move.amount, cost.amount, SAME_AMOUNT);
  return isNear(-move.amount, cost.amount, TYPED_AMOUNT);
}

const monthsBetween = (from: string, to: string) => (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7));

/** The days a cost is due from `from` to the day before `until`. */
export function dueDays(cost: Cost, from: string, until: string): string[] {
  const days: string[] = [];
  const anchor = Number(cost.nextDay.slice(8));
  for (let month = from.slice(0, 7); month <= until.slice(0, 7); month = monthAfter(month)) {
    if ((cost.from && month < cost.from) || (cost.until && month > cost.until)) continue;
    if (cost.every !== 'month' && (monthsBetween(cost.nextDay, month) % STEP_MONTHS[cost.every] !== 0 || month < cost.nextDay.slice(0, 7))) continue;
    const day = dayIn(month, anchor);
    // One typed by hand begins with the day the user gave.
    if (day >= from && day < until && (cost.party !== null || day >= cost.nextDay)) days.push(day);
  }
  return days;
}

/** Charged although the user cancelled it: some days are left for what was on its way. */
const LAST_ONE_DAYS = 5;
export function chargedAgain(cancelled: Cost[], moves: Move[], today: string) {
  const recent = moves.filter((move) => move.use === 'spent' && move.amount < 0 && move.day > addDays(today, -14));
  return cancelled.flatMap((cost) => recent.filter((move) => isSameProvider(cost, move) && move.day > addDays(cost.setDay, LAST_ONE_DAYS)).map((move) => ({ id: move.entryId, name: cost.name, day: move.day, amount: -move.amount })));
}

/** Of moves in the order of their days, those from `first` to `last`. */
function between(moves: Move[], first: string, last: string): Move[] {
  const indexOf = (isBefore: (day: string) => boolean) => {
    let [low, high] = [0, moves.length];
    while (low < high) {
      const middle = (low + high) >> 1;
      if (isBefore(moves[middle]!.day)) low = middle + 1;
      else high = middle;
    }
    return low;
  };
  return moves.slice(indexOf((day) => day < first), indexOf((day) => day <= last));
}

/** Every due day from `from` to the day before `until`, with the booking that paid it (`moves`: oldest first). A booking pays only one. */
export function duesOf(costs: Cost[], moves: Move[], from: string, until: string, today: string): Due[] {
  const used = new Set<Move>();
  /** What a subscription was charged last, since the user entered it. A bill (the phone) changes from month to month and stays what it usually is. */
  const charged = new Map<Cost, number>();
  /** Once the broker was paid for it, a shop with the same amount is none of its payments. */
  const forBroker = new Set(costs.filter((cost) => moves.some((move) => move.toBroker && pays(cost, move))));
  const isFor = (cost: Cost, now: Cost, move: Move) => pays(now, move) && (move.toBroker || !forBroker.has(cost));
  const wanted = costs.flatMap((cost) => dueDays(cost, from, until).map((day) => ({ cost, day, first: addDays(day, -EARLY_DAYS[cost.every]), last: addDays(day, LATE_DAYS[cost.every]) }))).sort((a, b) => a.day.localeCompare(b.day));
  const open = new Set(wanted);
  const isInTime = (item: { first: string; last: string }, move: Move) => move.day >= item.first && move.day <= item.last;
  /** Two costs can go to the same person: a payment is for the one whose day is nearer. */
  const isOthers = (own: { cost: Cost; day: string }, move: Move) =>
    [...open].some((item) => item.cost !== own.cost && nameRank(item.cost, move) >= nameRank(own.cost, move) && daysBetween(item.day, move.day) < daysBetween(own.day, move.day) && isInTime(item, move) && isFor(item.cost, priced(item.cost, item.day), move));
  const dues = wanted.map((due): Due & { first: string; last: string } => {
    const { cost, day, last } = due;
    const now = priced(cost, day);
    open.delete(due);
    const paidBy = between(moves, due.first, last)
      .filter((move) => !used.has(move) && isFor(cost, now, move) && !isOthers(due, move))
      .sort((a, b) => nameRank(cost, b) - nameRank(cost, a) || Math.abs(-a.amount - now.amount) - Math.abs(-b.amount - now.amount) || daysBetween(a.day, day) - daysBetween(b.day, day))[0] ?? null;
    if (paidBy) used.add(paidBy);
    if (paidBy && cost.kind !== 'fixed' && !cost.years && paidBy.day >= cost.setDay) charged.set(cost, -paidBy.amount);
    const missed = !paidBy && last < today;
    return { ...due, paidBy, isOpen: now.isOpen, amount: paidBy ? -paidBy.amount : missed ? 0 : (charged.get(cost) ?? now.amount) };
  });
  // The nearer cost took another payment: then the one kept for it is for this.
  return dues.map(({ first, last, ...due }): Due => {
    const paidBy = due.paidBy ?? between(moves, first, last).find((move) => !used.has(move) && isFor(due.cost, priced(due.cost, due.day), move));
    if (!paidBy || due.paidBy) return due;
    used.add(paidBy);
    return { ...due, paidBy, amount: -paidBy.amount };
  });
}

/** A payment a month: so many days apart, and about the same amount. */
const LEAST_APART = 24;
const MOST_APART = 38;
/** Exchange rates move it a little. A price that changed, or a bill, is known by its name. */
const SAME_PRICE = 0.05;
const OTHER_PRICE = 0.4;
/** A shop one goes to again and again for the same amount also has payments a month apart. */
const MOST_PER_QUARTER = 5;
const QUARTER = 91;
/** Paid for a year: over, and nothing is assumed for the next one. */
const YEAR_APART = [350, 380] as const;

/**
 * The payments a month apart that end with `last`, newest first. Out of `payments`, all of one provider, the nearest
 * amount goes first, so several subscriptions do not mix.
 */
function chainOf(last: Move, payments: Move[]): Move[] {
  const chain = [last];
  for (;;) {
    const end = chain.at(-1)!;
    const before = payments
      .filter((move) => {
        const apart = daysBetween(move.day, end.day);
        const price = move.party === end.party || move.ordered ? OTHER_PRICE : SAME_PRICE;
        return move.day < end.day && !chain.includes(move) && apart >= LEAST_APART && apart <= MOST_APART && isNear(move.amount, end.amount, price);
      })
      .sort((a, b) => Math.abs(a.amount - end.amount) - Math.abs(b.amount - end.amount))[0];
    if (!before) return chain;
    chain.push(before);
  }
}

function nextOf(chain: Move[], today: string): string {
  // At the end of a month a payment comes earlier when that is a weekend.
  const day = Math.max(...chain.slice(0, 3).map((move) => Number(move.day.slice(8))));
  const next = dayIn(monthAfter(chain[0]!.day.slice(0, 7)), day);
  return next >= today ? next : dayIn(monthAfter(next.slice(0, 7)), day);
}

function groups(moves: Move[], key: (move: Move) => string | null): [string, Move[]][] {
  const found = new Map<string, Move[]>();
  for (const move of moves) {
    const name = key(move);
    if (name !== null && move.amount < 0) found.set(name, [...(found.get(name) ?? []), move]);
  }
  return [...found];
}

/** The chains of one provider that still run, the longest first. */
function chainsOf(payments: Move[], today: string): Move[][] {
  const rest = new Set(payments);
  const chains: Move[][] = [];
  const running = () => [...rest].filter((move) => daysBetween(move.day, today) <= MOST_APART + 5).map((move) => chainOf(move, [...rest]));
  for (let open = running(); open.length > 0; open = running()) {
    const chain = open.sort((a, b) => b.length - a.length || b[0]!.day.localeCompare(a[0]!.day))[0]!;
    chains.push(chain);
    for (const move of chain) rest.delete(move);
  }
  // One more payment of the same amount is the same thing, bought once more.
  return chains.filter((chain) => chain.length > 1 || !chains.some((other) => other.length > 1 && isNear(chain[0]!.amount, other[0]!.amount, SAME_AMOUNT)));
}

/** Charged on the same day of so many months for the same amount: no chance, whatever it is for. */
const SAME_DAY_MONTHS = 4;
function sameDayChain(payments: Move[], today: string): Move[] | null {
  for (const last of payments.filter((move) => daysBetween(move.day, today) <= MOST_APART + 5)) {
    const chain = [last];
    for (let month = monthAfter(last.day.slice(0, 7), -1); ; month = monthAfter(month, -1)) {
      const before = payments.find((move) => move.day === dayIn(month, Number(last.day.slice(8))) && isNear(move.amount, last.amount, CHANCE_PRICE));
      if (!before) break;
      chain.push(before);
    }
    if (chain.length >= SAME_DAY_MONTHS) return chain;
  }
  return null;
}
const CHANCE_PRICE = 0.1;

/** What a bill usually is: one with a few calls more is no new price. */
function usualOf(chain: Move[]): number {
  const amounts = chain.slice(0, 6).map((move) => -move.amount).sort((a, b) => a - b);
  return amounts[Math.floor((amounts.length - 1) / 2)]!;
}

/**
 * Everything that may be a fixed cost, except what `paid` one the user knows and what goes to somebody the user cancelled:
 * nothing is left out silently, what is unsure comes last.
 */
export function suggestionsOf(moves: Move[], paid: ReadonlySet<string>, known: (Cost & { state: PlanCostState })[], today: string, regular: ReadonlyMap<string, PlanEvery> = new Map()): PlanSuggestion[] {
  const spent = moves.filter((move) => move.use === 'spent' && move.party !== null && move.day > addDays(today, -400));
  const recent = spent.filter((move) => (move.ordered || !NO_COST.has(move.category ?? '')) && !known.some((cost) => cost.state === 'cancelled' && isSameProvider(cost, move)));
  const everyday = groups(spent.filter((move) => !known.some((cost) => cost.state === 'cancelled' && isSameProvider(cost, move)) && !move.ordered && NO_COST.has(move.category ?? '')), (move) => move.party).flatMap(([, all]): PlanSuggestion[] => {
    const chain = sameDayChain(all, today);
    const last = chain?.[0];
    if (!last || all.filter((move) => move.day > addDays(today, -QUARTER) && isNear(move.amount, last.amount, SAME_PRICE)).length > MOST_PER_QUARTER) return [];
    return [{ id: last.entryId, note: null, party: last.party!, kind: 'subscription', name: last.name!, amount: -last.amount, every: 'month', next: nextOf(chain, today) }];
  });
  const found = groups(recent, (move) => providerOf(move.party!)).flatMap(([provider, all]) =>
    chainsOf(all, today).flatMap((chain): PlanSuggestion[] => {
      const last = chain[0]!;
      // One payment to somebody whose bill comes every half year or year, and what is bought once at Google Play.
      if (chain.length === 1 && (provider.startsWith(TILL) || known.some((cost) => cost.every !== 'month' && isSameProvider(cost, last)))) return [];
      const isSubscription = last.category === 'subscriptions';
      const often = all.filter((move) => move.day > addDays(today, -QUARTER) && isNear(move.amount, last.amount, SAME_PRICE)).length > MOST_PER_QUARTER;
      const isYearly = chain.length === 1 && all.some((move) => move.party === last.party && isNear(move.amount, last.amount, OTHER_PRICE) && daysBetween(move.day, last.day) >= YEAR_APART[0] && daysBetween(move.day, last.day) <= YEAR_APART[1]);
      if (isYearly || (often && provider.startsWith(TILL)) || (!isSubscription && (often || chain.length < (last.ordered ? 2 : 3)))) return [];
      // A shop one goes to all the time has payments a month apart by chance.
      const isBusy = !isSubscription && !last.ordered && all.filter((move) => move.day > addDays(today, -QUARTER)).length > 2 * MOST_PER_QUARTER;
      const isSure = !often && !isBusy && chain.length >= (last.ordered || isSubscription ? 2 : 3);
      const note = isSure ? null : all.length === 1 ? 'new' : 'unsure';
      return [{ id: last.entryId, note, party: last.party!, kind: isSubscription || !last.ordered ? 'subscription' : 'fixed', name: last.name!, amount: last.ordered ? usualOf(chain) : -last.amount, every: 'month', next: nextOf(chain, today) }];
    }),
  );
  const order = [null, 'new', 'unsure'];
  // What the user said is paid regularly, from the first payment on.
  const said = [...regular].flatMap(([party, every]): PlanSuggestion[] => {
    const last = spent.filter((move) => move.party === party && move.amount < 0).at(-1);
    if (!last || known.some((cost) => cost.party === party)) return [];
    const next = dayIn(monthAfter(last.day.slice(0, 7), STEP_MONTHS[every]), Number(last.day.slice(8)));
    return next < today ? [] : [{ id: last.entryId, note: 'new', party, kind: 'subscription', name: last.name!, amount: -last.amount, every, next }];
  });
  const others = [...everyday, ...found].filter((item) => !regular.has(item.party));
  return [...others, ...said].filter((item) => !paid.has(item.id)).sort((a, b) => order.indexOf(a.note) - order.indexOf(b.note) || b.amount - a.amount);
}

/** Bought on this many of the last seven days: it goes on. */
const DAILY_DAYS = 5;
export interface Daily {
  perDay: number;
  /** First day that is not booked yet; a purchase can be booked a day late. */
  from: string;
}

/**
 * What is bought every day for the same amount (coins), one per shop. The amount that came last counts, once it came on
 * two days; round-ups and single purchases have others. Some days without it, and it is over.
 */
export function dailyPurchases(moves: Move[], today: string): Daily[] {
  const since = addDays(today, -7);
  const recent = moves.filter((move) => move.use === 'invested' && !move.toBroker && move.party !== null && move.amount < 0 && move.day >= since && move.day <= today);
  return groups(recent, (move) => move.party).flatMap(([, all]): Daily[] => {
    const days = new Map<number, Set<string>>();
    for (const move of all) days.set(move.amount, (days.get(move.amount) ?? new Set<string>()).add(move.day));
    const regular = all.filter((move) => days.get(move.amount)!.size > 1);
    const last = regular.at(-1);
    if (!last || new Set(regular.map((move) => move.day)).size < DAILY_DAYS) return [];
    // The larger one of a day, should two amounts repeat.
    const perDay = Math.max(...regular.filter((move) => move.day === last.day).map((move) => -move.amount));
    const yesterday = addDays(today, -1);
    // The first purchase of a new amount is that day's one too, a round-up is none.
    const next = addDays(all.filter((move) => -move.amount >= perDay / 2).at(-1)!.day, 1);
    return [{ perDay, from: next < yesterday ? yesterday : next }];
  });
}

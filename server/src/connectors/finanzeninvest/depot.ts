// The entries of a depot nobody lists the purchases of, worked out from what is known: the bank's bookings to the broker,
// the savings plans, the positions the broker showed on some days, and the prices. Always all of it at once, so a new
// file corrects the purchases before it instead of adding to them.
import Big from 'big.js';
import { addDays, HELD_BEFORE_NOTE, pairHint, type BankBooking, type RawEntry } from '@wealthview/shared';
import { priceOn, sharesSince, type DayPrice, type Split } from '../../prices/yahoo';
import { isinIn } from '../raiffeisen/bookings';
import type { Position, Snapshot } from './positions';

export const DEPOT = 'depot';
/** Of the entry that sets the clearing account to what the broker shows: no money moved. */
export const CASH_NOTE = 'To the money the broker shows';

export interface Plan {
  isin: string;
  /** EUR a month. */
  amount: Big;
  dayOfMonth: number;
  /** First day it may buy; before it the bank's bookings name what was bought. */
  from: string;
}

export const amountOf = (value: unknown) => new Big(String(value).trim().replace(',', '.'));
export const text = (value: unknown) => String(value ?? '').trim();

/** The savings plans in the settings of the source. */
export const plansOf = (config: Record<string, unknown>): Plan[] =>
  (Array.isArray(config.plans) ? (config.plans as Record<string, unknown>[]) : []).map((plan) => ({ isin: text(plan.isin).toUpperCase(), amount: amountOf(plan.amount), dayOfMonth: Number(plan.day), from: text(plan.from) }));

export interface DepotFacts {
  bookings: BankBooking[];
  plans: Plan[];
  /** Oldest first. */
  snapshots: Snapshot[];
  /** Money on the clearing account (EUR) at the end of a day. */
  cash: { day: string; amount: Big } | null;
  /** EUR prices per ISIN for one share of today, the splits since, and what a EUR was in CHF. */
  prices: Map<string, DayPrice[]>;
  splits?: Map<string, Split[]>;
  eurInChf: DayPrice[];
  /** Last day with a close. */
  until: string;
}

interface Buy {
  isin: string;
  /** Of the price, and the one it was meant for (a weekend, or a day the price source left out). */
  day: string;
  planned: string;
  eur: Big;
  units: Big;
  /** Its entries, once the units are settled. */
  entries(units: Big): RawEntry[];
  /** Those of its money when nothing was bought with it yet: it waits on the clearing account. */
  waiting: RawEntry[];
}

/** Units worked out from closes that lie this close to the broker's are the same purchases at slightly other prices. */
const SAME = new Big('0.03');
/** A position that is gone was sold this many days after its last purchase: nobody knows better. */
const SOLD_AFTER_DAYS = 14;
/** The bank is charged some days before the broker buys: a file in between has only the money. */
const BOUGHT_WITHIN_DAYS = 14;
const UNIT_DECIMALS = 6;

const asset = (isin: string) => `ISIN:${isin}`;
const sum = (values: Big[]) => values.reduce((total, value) => total.plus(value), new Big(0));

const eurosIn = (text: string) => /\bEUR ([\d']+\.\d\d)/.exec(text)?.[1]?.replaceAll("'", '') ?? null;

/** What the savings plans buy up to a day; not in a month the bank was charged for the same fund. */
export function plannedBuys(plans: Plan[], bookings: BankBooking[], until: string): { id: string; isin: string; day: string; amount: Big }[] {
  const charged = new Set(bookings.map((booking) => `${isinIn(booking.text)} ${booking.time.slice(0, 7)}`));
  const ids = new Set<string>();
  return [...plans]
    .sort((a, b) => a.from.localeCompare(b.from))
    .flatMap(({ isin, amount, dayOfMonth, from }) => {
      // A changed plan is a second one of the same fund with a later start; 0 EUR from a day on ends it.
      const changed = plans.filter((plan) => plan.isin === isin && plan.from > from).map((plan) => plan.from).sort()[0];
      const found = [];
      for (let month = from.slice(0, 7); month <= until.slice(0, 7); month = addDays(`${month}-28`, 5).slice(0, 7)) {
        const lastOfMonth = addDays(`${addDays(`${month}-28`, 5).slice(0, 7)}-01`, -1);
        const day = [`${month}-${String(dayOfMonth).padStart(2, '0')}`, lastOfMonth].sort()[0]!;
        if (amount.eq(0) || day < from || day > until || (changed && day >= changed) || charged.has(`${isin} ${month}`)) continue;
        // Two plans may buy in the month of the change.
        const id = `plan:${isin}:${month}${ids.has(`${isin} ${month}`) ? ':2' : ''}`;
        ids.add(`${isin} ${month}`);
        found.push({ id, isin, day, amount });
      }
      return found;
    });
}

/**
 * Worked out in shares of today, as the prices are; then every entry gets the shares of its own day, and each split its
 * own one: more shares for the same money.
 */
export function depotEntries(facts: DepotFacts): RawEntry[] {
  const splits = facts.splits ?? new Map<string, Split[]>();
  if ([...splits.values()].every((list) => list.length === 0)) return entriesOfToday(facts);
  const since = (isin: string, day: string) => sharesSince(splits.get(isin) ?? [], day);
  // The broker also writes files of an older day in the shares of when they were made: what a share was worth (or cost)
  // in the file, beside the close of its day, says which splits it has in already.
  const missing = ({ isin, quantity, cost, value }: Position, day: string): Big => {
    const close = priceOn(facts.prices.get(isin) ?? [], day);
    const each = Number(value ?? cost) / Number(quantity);
    const off = (times: Big) => Math.abs(Math.log(each / (close! * Number(times))));
    const [all, ...fewer] = [day, ...(splits.get(isin) ?? []).filter((split) => split.day > day).map((split) => split.day)].map((from) => since(isin, from)) as [Big, ...Big[]];
    return close && each > 0 ? fewer.reduce((best, times) => (off(times) < off(best) ? times : best), all) : all;
  };
  const snapshots = facts.snapshots.map(({ day, positions }) => ({ day, positions: positions.map((position) => ({ ...position, quantity: missing(position, day).times(position.quantity).toFixed() })) }));
  const entries = entriesOfToday({ ...facts, snapshots }).map((item) => (item.asset.startsWith('ISIN:') ? { ...item, amount: new Big(item.amount).div(since(item.asset.slice(5), item.time.slice(0, 10))).round(UNIT_DECIMALS).toFixed() } : item));
  for (const [isin, list] of splits) for (const { day, ratio } of list) {
    const time = `${day}T00:00:00.000Z`;
    const held = sum(entries.filter((item) => item.asset === asset(isin) && item.time < time).map((item) => new Big(item.amount)));
    const id = `split:${isin}:${day}`;
    if (held.gt(0)) entries.push({ accountExternalId: DEPOT, externalId: id, time, groupId: id, kind: 'adjustment', asset: asset(isin), amount: held.times(ratio).minus(held).round(UNIT_DECIMALS).toFixed(), quoteChf: 0, note: `Split: one share became ${ratio}`, raw: null });
  }
  return entries;
}

function entriesOfToday(facts: DepotFacts): RawEntry[] {
  const { bookings, plans, snapshots, cash, prices, eurInChf, until } = facts;
  const entries: RawEntry[] = [];
  const entry = (id: string, time: string, kind: RawEntry['kind'], assetId: string, amount: Big, note: string, group = id): RawEntry => ({
    accountExternalId: DEPOT,
    externalId: id,
    time,
    groupId: group,
    kind,
    asset: assetId,
    amount: amount.round(assetId.startsWith('ISIN:') ? UNIT_DECIMALS : 2).toFixed(),
    note,
    raw: null,
  });
  const next = (isin: string, day: string) => prices.get(isin)?.find((item) => item.day >= day) ?? null;
  const last = (isin: string, day: string) => priceOn(prices.get(isin) ?? [], day);

  // What the bank sent or took: a transfer. With an ISIN it was a purchase at once, else money for the savings plans.
  const buys: Buy[] = [];
  for (const { externalId, account, kind, time, asset: money, amount, text } of bookings) {
    const day = time.slice(0, 10);
    const sent = new Big(amount).neg();
    const id = `bank:${externalId}`;
    entries.push({ ...entry(id, time, sent.lt(0) ? 'withdrawal' : 'deposit', money, sent, text), pair: pairHint(kind, null, account) });
    // A mail may say less than the file: then the euros of that day's rate.
    const euros = eurosIn(text) ?? sent.abs().div(priceOn(eurInChf, day) ?? eurInChf[0]!.price).toFixed(2);
    const inEuros = [entry(`${id}:paid`, time, 'trade', money, sent.neg(), 'Changed into euros', `${id}:eur`), entry(`${id}:eur`, time, 'trade', 'EUR', new Big(euros).times(sent.s), 'Changed into euros', `${id}:eur`)];
    const isin = isinIn(text);
    const price = isin && sent.gt(0) ? next(isin, day) : null;
    if (isin && price) {
      buys.push({
        isin,
        day,
        planned: day,
        eur: new Big(euros),
        units: new Big(euros).div(price.price),
        entries: (units) => [entry(`${id}:paid`, time, 'trade', money, sent.neg(), 'Savings plan', `${id}:buy`), entry(`${id}:units`, time, 'trade', asset(isin), units, 'Savings plan, estimated at the price of the day', `${id}:buy`)],
        waiting: inEuros,
      });
    } else {
      entries.push(...inEuros);
    }
  }

  // The savings plans, paid from the clearing account.
  for (const { id, isin, day: planned, amount } of plannedBuys(plans, bookings, until)) {
    const price = next(isin, planned);
    if (!price || price.day > until) continue;
    const time = `${price.day}T16:00:00.000Z`;
    buys.push({
      isin,
      day: price.day,
      planned,
      eur: amount,
      units: amount.div(price.price),
      entries: (units) => [entry(`${id}:paid`, time, 'trade', 'EUR', amount.neg(), 'Savings plan', id), entry(`${id}:units`, time, 'trade', asset(isin), units, 'Savings plan, estimated at the price of the day', id)],
      waiting: [],
    });
  }
  buys.sort((a, b) => a.day.localeCompare(b.day));

  // Every position, from one file to the next.
  const firstBooking = bookings.map((booking) => booking.time.slice(0, 10)).sort()[0];
  for (const isin of new Set([...buys.map((buy) => buy.isin), ...snapshots.flatMap((item) => item.positions.map((position) => position.isin))])) {
    let open = buys.filter((buy) => buy.isin === isin);
    let held = new Big(0);
    let cost = new Big(0);
    snapshots.forEach(({ day, positions }, index) => {
      const position = positions.find((item) => item.isin === isin);
      const target = new Big(position?.quantity ?? 0);
      const need = target.minus(held);
      const unitsOf = (own: Buy[]) => sum(own.map((buy) => buy.units));
      // Whether the file of a purchase's day has it already shows in the units.
      const [before, through] = [open.filter((buy) => buy.day < day), open.filter((buy) => buy.planned <= day)];
      const known = need.minus(unitsOf(before)).abs().lt(need.minus(unitsOf(through)).abs()) ? before : through;
      const matches = (list: Buy[]) => list.length > 0 && need.minus(unitsOf(list)).abs().lte(unitsOf(list).times(SAME));
      const newest = known.at(-1);
      const isWaiting = newest !== undefined && newest.day >= addDays(day, -BOUGHT_WITHIN_DAYS) && !matches(known) && matches(known.slice(0, -1));
      if (isWaiting) entries.push(...newest.waiting);
      const own = isWaiting ? known.slice(0, -1) : known;
      open = open.filter((buy) => !known.includes(buy));
      const bought = unitsOf(own);
      const rest = need.minus(bought);
      const same = bought.gt(0) && rest.abs().lte(bought.times(SAME));
      let given = new Big(0);
      own.forEach((buy, place) => {
        // The last one takes what rounding left.
        const units = !same ? buy.units.round(UNIT_DECIMALS) : place === own.length - 1 ? need.minus(given) : buy.units.times(need).div(bought).round(UNIT_DECIMALS);
        given = given.plus(units);
        entries.push(...buy.entries(units));
      });
      const left = need.minus(given);
      const paid = new Big(position?.cost ?? 0).minus(cost).minus(sum(own.map((buy) => buy.eur)));
      const worth = (units: Big, on: string) => units.times(last(isin, on) ?? next(isin, on)?.price ?? 0);
      const id = `file:${isin}:${day}`;
      if (left.gt(0)) {
        const euros = paid.gt(0) ? paid : worth(left, day);
        if (index === 0) {
          const start = openingDay(prices.get(isin) ?? [], euros.div(left), [firstBooking ?? day, day].sort()[0]!);
          entries.push({ ...entry(id, `${start}T12:00:00.000Z`, 'deposit', asset(isin), left, HELD_BEFORE_NOTE), quoteChf: Number(euros.times(priceOn(eurInChf, start) ?? eurInChf[0]!.price).toFixed(2)) });
        } else {
          const time = `${day}T16:00:00.000Z`;
          entries.push(entry(`${id}:paid`, time, 'trade', 'EUR', euros.neg(), 'Bought, as the file shows', id), entry(id, time, 'trade', asset(isin), left, 'Bought, as the file shows', id));
        }
      } else if (left.lt(0)) {
        const afterLast = own.length > 0 ? addDays(own.at(-1)!.day, SOLD_AFTER_DAYS) : day;
        const sold = target.eq(0) && afterLast < day ? (next(isin, afterLast)?.day ?? day) : day;
        const time = `${sold}T16:00:00.000Z`;
        entries.push(entry(id, time, 'trade', asset(isin), left, 'Sold, as the file shows; day and price are estimated', id), entry(`${id}:got`, time, 'trade', 'EUR', worth(left.neg(), sold), 'Sold, as the file shows; day and price are estimated', id));
      }
      held = target;
      cost = new Big(position?.cost ?? 0);
    });
    for (const buy of open) entries.push(...buy.entries(buy.units));
  }

  if (cash) {
    const known = sum(entries.filter((item) => item.asset === 'EUR' && item.time.slice(0, 10) <= cash.day).map((item) => new Big(item.amount)));
    const difference = cash.amount.minus(known).round(2);
    // Late, but the same day in Switzerland.
    if (!difference.eq(0)) entries.push(entry('cash', `${cash.day}T21:00:00.000Z`, 'adjustment', 'EUR', difference, CASH_NOTE));
  }
  return entries;
}

/**
 * When something held before the first booking came in: the last day before it on which the market price was the one paid,
 * so neither the value nor the gain makes a jump. Without such a day the closest price.
 */
function openingDay(prices: DayPrice[], paid: Big, before: string): string {
  const distance = (item: DayPrice) => Math.abs(item.price / Number(paid) - 1);
  const earlier = prices.filter((item) => item.day < before);
  const same = earlier.findLast((item) => distance(item) <= Number(SAME));
  const closest = earlier.reduce<DayPrice | null>((best, item) => (best && distance(best) <= distance(item) ? best : item), null);
  return (same ?? closest)?.day ?? addDays(before, -1);
}

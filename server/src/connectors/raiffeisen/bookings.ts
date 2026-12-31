// Raiffeisen (Switzerland) bookings to entries. The bank has no interface for private customers; it gives a CSV file
// per account and a mail per booking. Both name the balance after the booking, which makes a booking recognizable.
import Big from 'big.js';
import { HELD_BEFORE_NOTE, pairHint, swissToUtc, type RawAsset, type RawBalance, type RawEntry } from '@wealthview/shared';

export interface Booking {
  /** Swiss day it was booked (YYYY-MM-DD). */
  day: string;
  text: string;
  /** Signed. */
  amount: Big;
  /** Of the account after it. */
  balance: Big;
}

export interface FundStart {
  valor: string;
  name: string;
  quantity: string;
  /** CHF paid for them. */
  cost: string;
}

/** What the bank's text says a payment buys: "EUR 100.00, Umrechnungskurs 0.9000 Einzug Sparplan mit ISIN IE00..." */
export const isinIn = (text: string) => /sparplan mit isin ([A-Z]{2}[A-Z0-9]{10})\b/i.exec(text)?.[1]?.toUpperCase() ?? null;

/** ISIN of a Swiss security number: the last digit is a check digit (ISO 6166). */
export function isinOf(valor: string): string {
  const base = `CH${valor.padStart(9, '0')}`;
  // Letters count as two digits (A = 10); every second digit from the right counts double.
  const digits = [...[...base].map((char) => Number.parseInt(char, 36)).join('')].reverse().map(Number);
  const sum = digits.reduce((total, digit, index) => total + (index % 2 === 0 ? (digit > 4 ? digit * 2 - 9 : digit * 2) : digit), 0);
  return `${base}${(10 - (sum % 10)) % 10}`;
}

const fundId = (valor: string) => `ISIN:${isinOf(valor)}`;
export const fundAsset = (valor: string, name: string): RawAsset => ({ id: fundId(valor), symbol: name, name, kind: 'fund', decimals: 3 });

/** "1'234.50" */
export const amountOf = (text: string) => new Big(text.replaceAll("'", ''));

const NUMBER = "([\\d']+(?:\\.\\d+)?)";
/** End of the id of the shares a booking paid for. */
const FUND_LEG = ':fund';
/** End of the id of the fee within a booking. */
const FEE_LEG = ':fee';
const FEE = new RegExp(`inkl\\. Gebühr .*?CHF ${NUMBER}`);
/** Without the ending of a part of a booking. */
export const wholeId = (id: string) => id.replace(FUND_LEG, '').replace(FEE_LEG, '');
const FUND_TRADE = new RegExp(`^(Zeichnung|Rücknahme) ${NUMBER}, (.+?)\\s+Valoren-Nr\\. (\\d+)`);
/** The price per share, at the end of the text. */
const FUND_PRICE = new RegExp(`Kurs CHF ${NUMBER}`);
/** More than this share of a purchase is no commission, but a text that says something else. */
const MAX_COMMISSION = 0.05;
const DIVIDEND = new RegExp(`^Bardividende ${NUMBER}, (.+?)\\s+Valoren-Nr\\. (\\d+)`);
const CARD_TIME = /(\d\d)\.(\d\d)\.(\d{4}), (\d\d:\d\d), Visa Debit-Nr\. \w*?(\d{4})\b/;
/** A card payment is booked at most this many days later. */
const BOOKED_WITHIN_DAYS = 10;

/** Where the money went, when it stays with the user: another account at this bank, Revolut, Kraken or the broker. */
function pairOf(accountId: string, text: string, ownIbans: string[]): string | undefined {
  const compact = text.replace(/\s/g, '');
  const other = ownIbans.find((iban) => iban !== accountId && compact.includes(iban));
  if (other) return pairHint('raiffeisen', null, other);
  if (/sparplan mit isin|einzahlung sparplan|baader bank/i.test(text)) return pairHint('finanzeninvest');
  const card = CARD_TIME.exec(text)?.[5] ?? null;
  if (/Revolut\*\*/i.test(text)) return pairHint('revolut', card);
  return /kraken|payward/i.test(text) ? pairHint('kraken', card) : undefined;
}

function kindOf(text: string, amount: Big): RawEntry['kind'] {
  if (/^Gebühr/.test(text)) return 'fee';
  if (/^Bardividende/.test(text)) return 'income';
  // Interest of the year minus the costs of the account.
  if (/^Abschlussbetreffnis/.test(text)) return amount.lt(0) ? 'fee' : 'income';
  return amount.lt(0) ? 'withdrawal' : 'deposit';
}

/** The start of the booked day; a payment to an own account keeps its own time, so it meets the other side. */
function timeOf(booking: Booking, pair: string | undefined): string {
  const start = `${booking.day}T00:00:00.000Z`;
  const card = pair ? CARD_TIME.exec(booking.text) : null;
  const paid = card && swissToUtc(`${card[3]}-${card[2]}-${card[1]}T${card[4]}`);
  if (!paid) return start;
  const days = (Date.parse(start) - Date.parse(paid)) / 86_400_000;
  return days > -1 && days < BOOKED_WITHIN_DAYS ? paid : start;
}

const dayAndAmount = ({ day, amount }: Booking) => `${day}|${amount.toFixed(2)}|`;
export const idOf = (booking: Booking) => `${dayAndAmount(booking)}${booking.balance.toFixed(2)}`;
/** The booked day in an id of idOf. */
export const dayOfId = (id: string) => id.slice(0, 10);

/**
 * The ids of all bookings of a file, or of all mails. The bank may order the bookings of a day differently in the file
 * than in its mails, so both name other balances: a booking known by its day and amount only keeps the id it has. But a
 * mail that goes on from a balance known of that day is about a new booking.
 */
export function idsOf(bookings: Booking[], knownIds: (prefix: string) => string[], mails = false): string[] {
  const given = new Map<string, number>();
  const ids = bookings.map((booking) => {
    const id = idOf(booking);
    const count = (given.get(id) ?? 0) + 1;
    given.set(id, count);
    return count === 1 ? id : `${id}|${count}`;
  });
  const known = bookings.map((booking) => knownIds(dayAndAmount(booking)).filter((id) => id === wholeId(id)));
  const used = new Set(ids.filter((id, index) => known[index]!.includes(id)));
  return ids.map((id, index) => {
    const { day, amount, balance } = bookings[index]!;
    const goesOn = () => mails && knownIds(`${day}|`).some((item) => item.split('|')[2] === balance.minus(amount).toFixed(2));
    const other = used.has(id) || known[index]!.length === 0 || goesOn() ? undefined : known[index]!.find((item) => !used.has(item));
    if (other) used.add(other);
    return other ?? id;
  });
}

export function entriesOf(accountId: string, booking: Booking, id: string, ownIbans: string[], currency = 'CHF'): { entries: RawEntry[]; assets: RawAsset[] } {
  const { day, amount, balance } = booking;
  const text = booking.text.replace(/\s+/g, ' ').trim();
  const pair = pairOf(accountId, text, ownIbans);
  const entry: RawEntry = {
    accountExternalId: accountId,
    externalId: id,
    time: timeOf({ ...booking, text }, pair),
    groupId: id,
    kind: kindOf(text, amount),
    asset: currency,
    amount: amount.toFixed(),
    note: text,
    ...(pair ? { pair } : {}),
    raw: { day, text, amount: amount.toFixed(), balance: balance.toFixed() },
  };
  const trade = FUND_TRADE.exec(text);
  // What reaches the broker, without what the bank keeps.
  const fee = pair === pairHint('finanzeninvest') ? FEE.exec(text)?.[1] : undefined;
  if (fee) {
    const kept = amountOf(fee).neg();
    // What the savings plan buys with it.
    const isin = isinIn(text);
    return { entries: [{ ...entry, amount: amount.minus(kept).toFixed() }, { ...entry, externalId: `${id}${FEE_LEG}`, kind: 'fee', amount: kept.toFixed(), pair: undefined, raw: null, ...(isin ? { ofAsset: `ISIN:${isin}` } : {}) }], assets: [] };
  }
  if (!trade) {
    const dividend = DIVIDEND.exec(text);
    if (!dividend) return { entries: [entry], assets: [] };
    const fund = fundAsset(dividend[3]!, dividend[2]!);
    return { entries: [{ ...entry, ofAsset: fund.id }], assets: [fund] };
  }
  const asset = fundAsset(trade[4]!, trade[3]!);
  const quantity = amountOf(trade[2]!).times(trade[1] === 'Zeichnung' ? 1 : -1);
  // What was paid beyond the price of the shares (or came less than it) is what the bank keeps.
  const price = FUND_PRICE.exec(text)?.[1];
  const kept = price ? amount.plus(quantity.times(amountOf(price)).round(2)) : new Big(0);
  const commission = kept.lt(0) && kept.abs().lt(amount.abs().times(MAX_COMMISSION)) ? kept : new Big(0);
  const entries: RawEntry[] = [
    { ...entry, kind: 'trade', amount: amount.minus(commission).toFixed() },
    { ...entry, externalId: `${id}${FUND_LEG}`, kind: 'trade', asset: asset.id, amount: quantity.toFixed(), raw: null },
  ];
  if (!commission.eq(0)) entries.push({ ...entry, externalId: `${id}${FEE_LEG}`, kind: 'fee', amount: commission.toFixed(), raw: null });
  return { entries, assets: [asset] };
}

/**
 * The days between which bookings are missing in what is stored: what a day starts with is not what the one before ended
 * with. The bank may order a day differently in a mail than in its file, so a day is also right when it ends as it should.
 */
export function gapsIn(ids: string[]): { from: string; to: string }[] {
  const days = new Map<string, { before: string; amount: Big; after: string }[]>();
  for (const id of ids.filter((item) => item === wholeId(item))) {
    const [day, amount, after] = id.split('|') as [string, string, string];
    const bookings = days.get(day) ?? [];
    bookings.push({ before: new Big(after).minus(amount).toFixed(2), amount: new Big(amount), after });
    days.set(day, bookings);
  }
  const gaps: { from: string; to: string }[] = [];
  let last: { day: string; balance: Big } | null = null;
  for (const [day, bookings] of [...days].sort(([a], [b]) => a.localeCompare(b))) {
    const moved = bookings.reduce((sum, booking) => sum.plus(booking.amount), new Big(0));
    const afters = new Set(bookings.map((booking) => booking.after));
    const start = last?.balance.toFixed(2);
    const goesOn = last !== null && (bookings.some((booking) => booking.before === start) || afters.has(last.balance.plus(moved).toFixed(2)));
    if (last && !goesOn) gaps.push({ from: last.day, to: day });
    const from: Big = goesOn ? last!.balance : new Big((bookings.find((booking) => !afters.has(booking.before)) ?? bookings[0]!).before);
    last = { day, balance: from.plus(moved) };
  }
  return gaps;
}

/** Ids of bookings start with their year. */
export const BOOKING_IDS = '2';

/** Something held before the first booking, which was on `firstDay`. */
const held = (accountId: string, firstDay: string, id: string, asset: string, amount: Big): RawEntry => ({
  accountExternalId: accountId,
  externalId: id,
  time: new Date(Date.parse(`${firstDay}T00:00:00Z`) - BOOKED_WITHIN_DAYS * 86_400_000).toISOString(),
  groupId: id,
  kind: 'deposit',
  asset,
  amount: amount.toFixed(),
  note: HELD_BEFORE_NOTE,
  raw: null,
});

export const startOf = (accountId: string, first: Booking, currency: string): RawEntry => held(accountId, first.day, START_ID, currency, first.balance.minus(first.amount));

export const fundStarts = (accountId: string, firstDay: string, funds: FundStart[]): { entries: RawEntry[]; assets: RawAsset[] } => ({
  entries: funds.map(({ valor, quantity, cost }) => ({ ...held(accountId, firstDay, `${START_ID}:${valor}`, fundId(valor), amountOf(quantity)), quoteChf: amountOf(cost).toNumber() })),
  assets: funds.map(({ valor, name }) => fundAsset(valor, name)),
});
export const START_ID = 'start';

/** `time`: when the bank named it, never before its bookings. */
export const balanceOf = (accountId: string, booking: Booking, time: string, currency: string): RawBalance => ({ accountExternalId: accountId, asset: currency, amount: booking.balance.toFixed(), time, aligned: true });

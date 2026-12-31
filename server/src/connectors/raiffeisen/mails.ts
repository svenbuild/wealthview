// The mails of the bank as bookings: which account each is about, and whether one is missing between them. The mail names
// an account only as it is called in the E-Banking; the balance it tells says which one that is.
import Big from 'big.js';
import { addDays, type MailboxStatus, type SyncContext } from '@wealthview/shared';
import { BOOKING_IDS, dayOfId, idOf, wholeId, type Booking } from './bookings';
import { readMail, type MailBooking } from './files';
import type { BankMail, MailCursor } from './mailbox';

/** A checked mail, kept with the source: the bank's key can be another one when it is read again. */
export interface StoredMail {
  to: string;
  account: string;
  day: string;
  text: string;
  amount: string;
  balance: string;
  localTime: string;
}

/** What is known of the mailbox after a sync (part of the source's checkpoint). */
export interface MailState {
  cursor: MailCursor | null;
  mails: StoredMail[];
  /** The days mails in the bank's name came without its signature. */
  refused: string[];
  /** The same of signed ones that no known sentence fits: another language than German. */
  unread: string[];
  problem: 'password' | 'server' | null;
}
export const NO_MAILS: MailState = { cursor: null, mails: [], refused: [], unread: [], problem: null };

/** So long a mail stays, so that every sync sees the same as the one before. */
const KEEP_DAYS = 60;
const MOST_WAITING = 500;
/** So long the page tells about mails that were left out: one forged mail is no worry for ever. */
const TELL_DAYS = 14;

export interface AccountConfig {
  iban: string;
  name: string;
}
/** Which account a mail is about is remembered under this: the same name can come to another address. */
export const keyOf = ({ account, to }: Pick<StoredMail, 'account' | 'to'>) => `${account}|${to}`;
const plainIban = (text: unknown) => String(text ?? '').replace(/\s/g, '').toUpperCase();
/** Only accounts the source still has: a mail of another one is asked about again. */
export function assignedOf({ accounts, mailAccounts }: Record<string, unknown>): Record<string, string> {
  const listed = new Set((Array.isArray(accounts) ? (accounts as AccountConfig[]) : []).map((account) => plainIban(account.iban)));
  return Object.fromEntries(Object.entries((mailAccounts ?? {}) as Record<string, string>).filter(([, iban]) => listed.has(iban)));
}

const bookingOf = (mail: StoredMail): Booking => ({ day: mail.day, text: mail.text, amount: new Big(mail.amount), balance: new Big(mail.balance) });
export const asMailBooking = (mail: StoredMail): MailBooking => ({ account: mail.account, booking: bookingOf(mail), localTime: mail.localTime });
const sameMail = (a: StoredMail, b: StoredMail) => (['to', 'account', 'day', 'text', 'amount', 'balance', 'localTime'] as const).every((key) => a[key] === b[key]);

/** Words of the mails about bookings that are the same in every language the bank writes. */
const ABOUT_MONEY = /\bCHF\b/;
const GERMAN = /\b(Guten Tag|Konto|Buchung|Freundliche Grüsse)\b/;

/** Adds what a checked mail says. The same mail delivered twice is one. */
export function withMail(state: MailState, { to, subject, text }: BankMail, today: string): MailState {
  const notUnderstood = () => ({ ...state, unread: [...state.unread, today] });
  let read: MailBooking | null;
  try {
    read = readMail(subject, text);
  } catch {
    return notUnderstood();
  }
  if (!read) return ABOUT_MONEY.test(text) && !GERMAN.test(text) ? notUnderstood() : state;
  const { account, booking, localTime } = read;
  const mail: StoredMail = { to, account, day: booking.day, text: booking.text, amount: booking.amount.toFixed(), balance: booking.balance.toFixed(), localTime };
  return state.mails.some((item) => sameMail(item, mail)) ? state : { ...state, mails: [...state.mails, mail].sort((a, b) => a.localTime.localeCompare(b.localTime)) };
}

export function withoutOld(state: MailState, assigned: Record<string, string>, today: string): MailState {
  const from = addDays(today, -KEEP_DAYS);
  const waiting = state.mails.filter((mail) => !assigned[keyOf(mail)]).slice(-MOST_WAITING);
  const told = (days: string[]) => days.filter((day) => day >= addDays(today, -TELL_DAYS)).slice(-MOST_WAITING);
  return { ...state, refused: told(state.refused), unread: told(state.unread), mails: state.mails.filter((mail) => (assigned[keyOf(mail)] ? mail.day >= from : waiting.includes(mail))) };
}

const balanceOfId = (id: string) => id.split('|')[2] ?? '';
/** What is stored of an account from some days before `day` on: the ids name day, amount and balance. */
const knownFrom = (ctx: Pick<SyncContext, 'knownIds'>, iban: string, day: string) => ctx.knownIds(iban, BOOKING_IDS).filter((id) => id === wholeId(id) && dayOfId(id) >= day);
const LOOK_BACK_DAYS = 10;
/** What the account held at the end of its last known day up to `day`: the balance no other booking of that day goes on from. */
function lastBalance(known: string[], day: string): string | null {
  const last = known.filter((id) => dayOfId(id) <= day).at(-1);
  if (!last) return null;
  const ofDay = known.filter((id) => dayOfId(id) === dayOfId(last));
  const before = new Set(ofDay.map((id) => new Big(balanceOfId(id)).minus(id.split('|')[1]!).toFixed(2)));
  const ends = [...new Set(ofDay.map(balanceOfId))].filter((balance) => !before.has(balance));
  return ends.length === 1 ? ends[0]! : null;
}

/**
 * The accounts of mails nobody said anything about yet: the only one where that very booking is stored, or whose balance
 * before it is the last one known. Where that fits several or none, the user is asked.
 */
export function assign(ctx: Pick<SyncContext, 'knownIds'>, accounts: AccountConfig[], assigned: Record<string, string>, mails: StoredMail[]): Record<string, string> {
  const found = { ...assigned };
  for (const key of new Set(mails.map(keyOf))) {
    if (found[key]) continue;
    const address = key.slice(key.lastIndexOf('|'));
    const free = accounts.filter(({ iban }) => !Object.entries(found).some(([other, taken]) => taken === iban && other.endsWith(address)));
    for (const mail of mails.filter((item) => keyOf(item) === key)) {
      const booking = bookingOf(mail);
      const before = booking.balance.minus(booking.amount).toFixed(2);
      const fits = free.filter(({ iban }) => {
        const known = knownFrom(ctx, iban, '0');
        return known.includes(idOf(booking)) || lastBalance(known, mail.day) === before;
      });
      if (fits.length !== 1) continue;
      found[key] = fits[0]!.iban;
      break;
    }
  }
  return found;
}

/**
 * The account of each mail: the one its name belongs to. Two accounts can have the same name, so a mail that does not go
 * on from any balance there, but from the last one of exactly one other account, is about that one.
 */
export function accountsOfMails(ctx: Pick<SyncContext, 'knownIds'>, accounts: AccountConfig[], assigned: Record<string, string>, mails: StoredMail[]): Map<StoredMail, string> {
  const known = new Map(accounts.map(({ iban }) => [iban, knownFrom(ctx, iban, '0')]));
  const found = new Map<StoredMail, string>();
  for (const mail of mails) {
    const own = assigned[keyOf(mail)];
    if (!own) continue;
    const booking = bookingOf(mail);
    const id = idOf(booking);
    const before = booking.balance.minus(booking.amount).toFixed(2);
    const fitsOwn = known.get(own)!.some((item) => item === id || balanceOfId(item) === before);
    const others = fitsOwn ? [] : [...known].filter(([, ids]) => ids.includes(id) || lastBalance(ids, mail.day) === before);
    const iban = others.length === 1 ? others[0]![0] : own;
    found.set(mail, iban);
    if (!known.get(iban)!.includes(id)) known.set(iban, [...known.get(iban)!, id].sort());
  }
  return found;
}

/** Between which days bookings of an account are missing: its balance before a mail is one nobody told about. */
function gapsOf(ctx: Pick<SyncContext, 'knownIds'>, accounts: AccountConfig[], assigned: Record<string, string>, mails: StoredMail[]): MailboxStatus['gaps'] {
  const ibans = accountsOfMails(ctx, accounts, assigned, mails);
  return accounts.flatMap(({ iban }) => {
    const own = mails.filter((mail) => ibans.get(mail) === iban);
    if (own.length === 0) return [];
    const known = ctx.knownIds(iban, BOOKING_IDS).filter((id) => id === wholeId(id));
    const balances = new Set([...known.map(balanceOfId), ...own.map((mail) => bookingOf(mail).balance.toFixed(2))]);
    // Before the very first booking stands the balance the account began with.
    const first = known[0];
    if (first) balances.add(new Big(balanceOfId(first)).minus(first.split('|')[1]!).toFixed(2));
    return own.flatMap((mail) => {
      const booking = bookingOf(mail);
      if (balances.has(booking.balance.minus(booking.amount).toFixed(2))) return [];
      const last = known.map(dayOfId).filter((day) => day < mail.day && day >= addDays(mail.day, -400)).at(-1) ?? mail.day;
      return [{ iban, from: last, to: mail.day }];
    });
  });
}

/** For the page: what waits for the user, and what is missing. */
export function statusOf(ctx: Pick<SyncContext, 'knownIds'>, config: Record<string, unknown>, accounts: AccountConfig[], state: MailState): MailboxStatus {
  const assigned = assignedOf(config);
  const waiting = new Map(state.mails.filter((mail) => !assigned[keyOf(mail)]).map((mail) => [keyOf(mail), mail]));
  return {
    address: String(config.mailAddress ?? '') || null,
    lastMail: state.mails.at(-1)?.localTime ?? null,
    waiting: [...waiting].map(([key, { account, balance, day }]) => ({ key, name: account, balance, day })),
    gaps: gapsOf(ctx, accounts, assigned, state.mails),
    refused: state.refused.length,
    unread: state.unread.length,
    problem: state.problem,
  };
}
export { LOOK_BACK_DAYS };

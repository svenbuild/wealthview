// The two ways the bank tells about bookings: the CSV file of an account and the mail after each booking.
import { dayOfCell, rowsOf, TAKE_ORIGINAL, textOf } from '../csv';
import { amountOf, type Booking } from './bookings';

const HEADER = ['IBAN', 'Booked At', 'Text', 'Credit/Debit Amount', 'Balance', 'Valuta Date'];
const AMOUNT = /^[-+]?\d[\d'’]*(\.\d+)?$/;

/** Bookings per IBAN, oldest first. A booking's text can go on in lines without an IBAN. Throws when one is missing. */
export function readCsv(data: Uint8Array): Map<string, Booking[]> {
  const [head = [], ...rows] = rowsOf(textOf(data));
  if (HEADER.some((name, index) => head[index]?.trim() !== name)) throw new Error('This is not a Raiffeisen account file (E-Banking, account, export as CSV)');
  if (rows.length === 0) throw new Error('This file contains no transactions. Select a longer period in E-Banking and export it again');
  const accounts = new Map<string, Booking[]>();
  let last: Booking | undefined;
  for (const cells of rows) {
    // The text is the only column that could hold a separator.
    const text = cells.slice(2, -3).join(';').replace(/\s*[\r\n]+\s*/g, ' ').trim();
    const iban = cells[0]!.replace(/\s/g, '').toUpperCase();
    if (iban === '') {
      if (last) last.text += ` ${text}`;
      continue;
    }
    if (cells.length < HEADER.length) throw new Error('This file is incomplete: it ends in the middle of a line. Export it again');
    const day = dayOfCell(cells[1]!);
    if (!day) throw new Error(`The day "${cells[1]}" in this file cannot be read. ${TAKE_ORIGINAL}`);
    const [amount, balance] = cells.slice(-3, -1).map((cell) => {
      if (!AMOUNT.test(cell.trim())) throw new Error(`The amount "${cell}" in this file cannot be read. ${TAKE_ORIGINAL}`);
      return amountOf(cell.trim().replace('+', '').replaceAll('’', "'"));
    }) as [Booking['amount'], Booking['balance']];
    last = { day, text, amount, balance };
    const bookings = accounts.get(iban) ?? [];
    const before = bookings.at(-1);
    if (before && !before.balance.plus(amount).eq(balance)) throw new Error(`The file is incomplete: the balance on ${day} doesn't match the previous transaction`);
    if (before) bookings.push(last);
    else accounts.set(iban, [last]);
  }
  return accounts;
}

const DAY = /(\d\d)\.(\d\d)\.(\d{4})/;
const dayIn = (text: string) => {
  const day = DAY.exec(text);
  return day && `${day[3]}-${day[2]}-${day[1]}`;
};

export interface MailBooking {
  /** Name of the account in the E-Banking. */
  account: string;
  booking: Booking;
  /** Swiss time of the new balance (YYYY-MM-DDTHH:MM). */
  localTime: string;
}

/** The booking a mail of the bank tells about; null: another mail (a monthly balance, an advertisement). Throws when it is about a booking and cannot be read. */
export function readMail(subject: string, text: string): MailBooking | null {
  const sign = /Belastung wurde ausgelöst/.test(subject) ? '-' : /Gutschrift ist eingetroffen/.test(subject) ? '' : null;
  const line = (name: string) => new RegExp(`^\\s*${name}:\\s*(.+?)\\s*$`, 'm').exec(text)?.[1] ?? '';
  if (sign === null && !line('Buchungsdatum')) return null;
  const account = /"(.+)"/.exec(line('Konto'))?.[1];
  const balance = /^(-?[\d'.]+) CHF \(per (\d\d\.\d\d\.\d{4}) (\d\d:\d\d)\)/.exec(line('Neuer Saldo'));
  const amount = /^([\d'.]+) CHF/.exec(line('Betrag'))?.[1];
  const day = dayIn(line('Buchungsdatum'));
  // The text goes on until an empty line.
  const booked = /^\s*Buchung:\s*([\s\S]+?)(?:\r?\n\s*\r?\n|$(?![\s\S]))/m.exec(text)?.[1];
  if (sign === null || !account || !balance || !amount || !day || !booked) throw new Error('The format of the bank\'s emails has changed');
  return {
    account,
    booking: { day, text: booked, amount: amountOf(sign + amount), balance: amountOf(balance[1]!) },
    localTime: `${dayIn(balance[2]!)}T${balance[3]!}`,
  };
}

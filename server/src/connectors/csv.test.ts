// Files as they really arrive: opened with Excel, in other encodings, cut off. Invented data.
import { describe, expect, it } from 'vitest';
import { readPositions } from './finanzeninvest/positions';
import { rowsOf, textOf } from './csv';
import { readCsv } from './raiffeisen/files';
import { csvOf, IBANS } from './raiffeisen/testing';

const HEAD = 'IBAN;Booked At;Text;Credit/Debit Amount;Balance;Valuta Date';
const BANK = Buffer.from(csvOf(IBANS.private, 100, [{ day: '2026-05-04', text: 'Gebühr Karte', amount: -5 }, { day: '2026-05-05', text: 'Kauf', amount: -10.5, more: 'Zürich' }])).toString('latin1');
const said = (data: Uint8Array) => [...readCsv(data)].map(([iban, bookings]) => [iban, ...bookings.map(({ day, text, amount, balance }) => `${day} ${text} ${amount.toFixed(2)} ${balance.toFixed(2)}`)]);
const RIGHT = [[IBANS.private, '2026-05-04 Gebühr Karte -5.00 95.00', '2026-05-05 Kauf Zürich -10.50 84.50']];

describe('the file of an account', () => {
  it.each([
    ['as the bank writes it', Buffer.from(BANK, 'latin1')],
    ['as UTF-8', Buffer.from(BANK)],
    ['with a mark at the start', Buffer.from(`\uFEFF${BANK}`)],
    ['as UTF-16', Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(BANK, 'utf16le')])],
    ['with commas', Buffer.from(BANK.replaceAll(';', ','))],
    ['saved with Excel in Switzerland', Buffer.from(BANK.replaceAll(/2026-05-(\d\d) 00:00:00\.0/g, '$1.05.2026 00:00'), 'latin1')],
    ['with everything in quotes', Buffer.from(BANK.replaceAll(/[^;\r\n]+/g, '"$&"'))],
  ])('is read %s', (_name, data) => expect(said(data)).toEqual(RIGHT));

  it.each([
    ['nothing in it', '', /not a Raiffeisen account file/],
    ['the file of another bank', 'Datum;Buchungstext;Betrag\n1;2;3', /not a Raiffeisen account file/],
    ['only the head line', `${HEAD}\r\n`, /contains no transactions/],
    ['days Excel made unreadable', BANK.replaceAll(/2026-05-\d\d 00:00:00\.0/g, '00:00.0'), /The day "00:00.0".*Use the file exactly as downloaded/],
    ['a day that does not exist', BANK.replaceAll('2026-05-04', '2026-02-31'), /The day "2026-02-31/],
    ['an amount turned into a month', BANK.replace(';-10.5;', ';Okt 50;'), /The amount "Okt 50"/],
    ['an end in the middle of a line', BANK.slice(0, BANK.indexOf('Kauf') + 2), /ends in the middle of a line/],
    ['an end in the middle of the last number', BANK.slice(0, BANK.indexOf('84.5') + 2), /ends in the middle of a line/],
    ['a booking taken out', BANK.replace(/CH1+;2026-05-05.*\r\n/, `${IBANS.private};2026-05-06 00:00:00.0;Kauf;-1;80;x\r\n`), /is incomplete/],
  ])('says what is wrong with %s', (_name, text, message) => expect(() => readCsv(Buffer.from(text, 'latin1'))).toThrow(message));

  it('keeps separators, quotes and line breaks inside a text', () => {
    const line = (text: string) => Buffer.from(`${HEAD}\n${IBANS.private};2026-05-04 00:00:00.0;${text};-5;95;2026-05-04 00:00:00.0\n`);
    expect(said(line('"Rest. ""Krone""; Zürich\nTisch 4"'))[0]![1]).toBe('2026-05-04 Rest. "Krone"; Zürich Tisch 4 -5.00 95.00');
    // The bank itself writes neither doubled quotes nor quotes around a text.
    expect(said(line('"Krone" Zürich; Tisch 4'))[0]![1]).toBe('2026-05-04 "Krone" Zürich; Tisch 4 -5.00 95.00');
  });

  it('holds several accounts', () => {
    const second = Buffer.from(csvOf(IBANS.savings, 0, [{ day: '2026-05-04', text: 'Zins', amount: 1 }])).toString('latin1').split('\r\n')[1];
    expect(said(Buffer.from(`${BANK}${second}\r\n`, 'latin1')).map(([iban]) => iban)).toEqual([IBANS.private, IBANS.savings]);
  });

  it('of the largest size is read at once', () => {
    let balance = 1_000_000;
    const rows = Array.from({ length: 160_000 }, (_, index) => `${IBANS.private};2026-05-04 00:00:00.0;Kauf Laden ${index} in Musterstadt;-1;${--balance};2026-05-04 00:00:00.0`);
    const start = performance.now();
    expect(readCsv(Buffer.from([HEAD, ...rows].join('\r\n'))).get(IBANS.private)).toHaveLength(160_000);
    // It took minutes when every line copied the ones before.
    expect(performance.now() - start).toBeLessThan(8000);
  });
});

describe('the positions of a depot', () => {
  const COLUMNS = 'Name;ISIN;WKN;Art;Anzahl;Verfügbar;Kaufkurs;Kaufwert;Kurs;Kurszeit;Kursdatum;Wert;Erfolg [%];Erfolg [EUR];Notiz';
  const file = (numbers: string[], day = '30.06.2026', note = '') => `${COLUMNS}\n"ETF; Welt";IE00AAAAAAA1;A1;ETF;${numbers[0]};${numbers[0]};${numbers[1]};${numbers[2]};1;13:58:00;${day};1;0;0;${note}`;

  it('are read in every encoding, with a separator in a name', () => {
    const right = [{ name: 'ETF; Welt', quantity: '4.125', cost: '3250.75' }];
    const text = file(['4,125', '788,06', '3.250,75'], '30.06.2026', '3.50');
    for (const encoding of ['utf8', 'latin1'] as const) expect(readPositions(Buffer.from(text, encoding)).positions).toMatchObject(right);
  });

  it('are refused when Excel changed the numbers: 4.125 shares would be 4125', () => {
    expect(() => readPositions(Buffer.from(file(['4.125', '788.06', '3250.75'])))).toThrow(/The number "788.06".*Use the file exactly as downloaded/);
    expect(() => readPositions(Buffer.from(file(['4,125', '', 'x'])))).toThrow(/The number "x"/);
    expect(() => readPositions(Buffer.from(file(['4,125', '1', '1'], '46203')))).toThrow(/The day "46203"/);
  });
});

it('reads Windows letters and cells of any kind', () => {
  expect(textOf(Buffer.from([0x80, 0x20, 0xfc]))).toBe('€ ü');
  expect(rowsOf('a;b\n\n"";"x""y"\n;')).toEqual([['a', 'b'], ['', 'x"y'], ['', '']]);
});

// What a running demo shows beside the coins of the story (story.ts): three years of a household in Switzerland, as the
// files its bank, Revolut and its broker would give. Every name, number and price is made up. Pure and deterministic.
import { addDays, swissToUtc } from '@wealthview/shared';
import type { FundStart } from '../connectors/raiffeisen/bookings';
import { isinOf } from '../connectors/raiffeisen/bookings';
import { paydayIn } from '../plan/months';
import type { DayPrice } from '../prices/yahoo';
import { isWeekend } from '../prices/util';
import { mulberry32 } from './random';
import { DAYS, DEMO_END_DAY, DEMO_START_DAY, demoPrice, hashSeed, months, round, walk } from './story';

export const IBANS = { everyday: 'CH1100000001111111111', savings: 'CH2200000002222222222', funds: 'CH3300000003333333333' };
export const BANK_ACCOUNTS = [
  { iban: IBANS.everyday, name: 'Everyday', currency: 'CHF' },
  { iban: IBANS.savings, name: 'Savings', currency: 'CHF' },
  { iban: IBANS.funds, name: 'Funds', currency: 'CHF' },
];
export const PAYDAY = 10;
const CARD = '4821';

// ---- Funds ----

const VALOR = '910000001';
export const INCOME_FUND = { isin: isinOf(VALOR), name: 'Seeblick Income Fund', start: 104, end: 121, volatility: 0.004 };
/** Bought by the savings plans, quoted in euros. */
export const ETFS = [
  { isin: 'IE00DEMOWLD1', symbol: 'WLD.DEMO', name: 'Panorama World Equity UCITS ETF', start: 71, end: 104, volatility: 0.009, plan: 200, from: '2023-12' },
  { isin: 'IE00DEMOEMG2', symbol: 'EMG.DEMO', name: 'Panorama Emerging Markets UCITS ETF', start: 29, end: 36, volatility: 0.011, plan: 100, from: '2025-01' },
];

const pricesOf = (fund: { isin: string; start: number; end: number; volatility: number }): DayPrice[] => walk(fund.isin, fund).flatMap((price, index) => (isWeekend(DAYS[index]!) ? [] : [{ day: DAYS[index]!, price: round(price, 4) }]));
/** In their own currency: francs of the income fund, euros of the others. */
export const FUND_PRICES = new Map<string, DayPrice[]>([INCOME_FUND, ...ETFS].map((fund) => [fund.isin, pricesOf(fund)]));
export const EUR_IN_CHF: DayPrice[] = DAYS.filter((day) => !isWeekend(day)).map((day) => ({ day, price: demoPrice('EUR', day)! }));
const on = (prices: DayPrice[], day: string) => prices.findLast((item) => item.day <= day)!.price;
const nextOn = (prices: DayPrice[], day: string) => prices.find((item) => item.day >= day)!.price;

// ---- Shops ----

type Way = 'card' | 'twint';
/** Name, least and most paid, times a month, how, only in these months (1 to 12). */
type Shop = [name: string, least: number, most: number, times: number, way: Way, only?: number[]];
const SHOPS: Shop[] = [
  ['Supermarkt Sonne', 28, 96, 5, 'card'],
  ['Dorfladen Matte', 6, 31, 4, 'twint'],
  ['Bäckerei Morgenrot', 4, 14, 4, 'twint'],
  ['Restaurant Anker', 38, 112, 1.3, 'card'],
  ['Pizzeria Hafen', 24, 58, 0.8, 'card'],
  ['Kantine Lindenhof', 11, 17, 6, 'card'],
  ['Verkehrsbetriebe Seeland', 4, 38, 3, 'twint'],
  ['Tankstelle Ried', 48, 82, 0.8, 'card'],
  ['Parkhaus Altstadt', 4, 16, 1, 'card'],
  ['Apotheke Löwen', 12, 54, 0.6, 'card'],
  ['Boutique Fadenlauf', 35, 140, 0.6, 'card'],
  ['Velo Shop Ritzel', 25, 160, 0.25, 'card'],
  ['Coiffeur Schnittpunkt', 48, 72, 0.45, 'twint'],
  ['Kino Lichtspiel', 18, 42, 0.8, 'twint'],
  ['Therme Quellental', 34, 68, 0.4, 'card'],
  ['Bergbahn Rotspitz', 58, 146, 1.4, 'card', [1, 2, 3, 12]],
  ['Hotel Alpenruh', 210, 420, 1, 'card', [2, 7]],
];
const PEOPLE = ['KELLER, LENA', 'BRUNNER, JONAS', 'WYSS, NORA'];

// ---- The account of every day ----

interface Booking {
  day: string;
  text: string;
  amount: number;
}

const francs = (value: number) => round(value, 2);
const swissDay = (day: string) => day.split('-').reverse().join('.');
const isKnown = ({ day }: { day: string }) => day <= DEMO_END_DAY && day > DEMO_START_DAY;
const inMonth = (month: string, day: number) => `${month}-${String(day).padStart(2, '0')}`;
const isLater = (month: string, ...numbers: string[]) => numbers.includes(month.slice(5));
const paidByCard = (name: string, day: string, time: string, amount: number, online = false) => `${online ? 'Online ' : ''}Einkauf ${name} ${swissDay(day)}, ${time}, Visa Debit-Nr. 462134xxxxxx${CARD} CHF ${amount.toFixed(2)}`;

/** Paid with every bill or standing order; what changes with the year stands under it. */
const RENT = 1580;
const HEALTH: Record<string, number> = { '2023': 351.2, '2024': 372.4, '2025': 391.85, '2026': 408.6 };
const SALARY: Record<string, number> = { '2023': 7000, '2024': 7110, '2025': 7330, '2026': 7540 };
export const BONUS = 7540;
/** Of the 13th salary. */
const BONUS_SAVED: Record<string, number> = { '2023': 4000, '2024': 4000, '2025': 9500 };
const TAXES = 560;
const TO_SAVINGS = 800;
const REVOLUT_TOP_UP = 590;
const FUND_BUY = 1000;
/** Films cost more since this month: Plan shows it. */
const FILMS = (month: string) => (month >= '2026-11' ? 18.9 : 15.9);

/** Top-ups of Revolut, by the time they were made. */
const topUps: { utc: string; amount: number }[] = [];
function topUp(day: string, time: string, amount: number): Booking {
  topUps.push({ utc: swissToUtc(`${day}T${time}`)!, amount });
  return { day: addDays(day, 1), text: `Online Einkauf Revolut**4417* Dublin ${swissDay(day)}, ${time}, Visa Debit-Nr. 462134xxxxxx${CARD} CHF ${amount.toFixed(2)}`, amount: -amount };
}

function monthOf(month: string): Booking[] {
  const random = mulberry32(hashSeed(`household ${month}`));
  const between = (least: number, most: number) => least + random() * (most - least);
  const year = month.slice(0, 4);
  const number = Number(month.slice(5));
  const pay = SALARY[year]!;
  const bill = (day: number, name: string, amount: number): Booking => ({ day: inMonth(month, day), text: `E-Banking Auftrag (eBill) ${name}`, amount: -amount });
  const subscription = (day: number, name: string, amount: number): Booking => ({ day: inMonth(month, day), text: paidByCard(name, inMonth(month, day), '06:12', amount, true), amount: -amount });
  const cash = (): Booking => {
    const [day, amount] = [inMonth(month, 4 + Math.floor(random() * 22)), 50 * (1 + Math.floor(random() * 4))];
    return { day, text: `Bancomat Bezug RB Seedorf ${swissDay(day)}, 17:20, Visa Debit-Nr. 462134xxxxxx${CARD} CHF ${amount}.00`, amount: -amount };
  };
  const list: Booking[] = [
    { day: paydayIn(month, PAYDAY), text: 'Gutschrift Bergstadt Technik AG Werkstrasse 4 3999 Bergstadt CH Lohn/Gehalt', amount: number === 12 ? pay * 2 : pay },
    { day: inMonth(month, 1), text: 'E-Banking Dauerauftrag an Miete Seeweg', amount: -RENT },
    { day: inMonth(month, 28), text: 'E-Banking Dauerauftrag an Gemeinde Seedorf', amount: -TAXES },
    { day: inMonth(month, 27), text: `Übertrag auf ${IBANS.savings}`, amount: -(number === 12 ? TO_SAVINGS + BONUS_SAVED[year]! : TO_SAVINGS) },
    { day: inMonth(month, 3), text: 'E-Banking Auftrag Payward Ltd Kraken', amount: -1500 },
    topUp(inMonth(month, 1), '10:15', REVOLUT_TOP_UP),
    bill(5, 'Krankenkasse Alpina', HEALTH[year]!),
    bill(12, 'Telekom Seeland Internet und Mobile', 84),
    subscription(9, 'Filmabend Abo', FILMS(month)),
    subscription(14, 'Musikstrom Abo', 12.5),
    subscription(17, 'Wolkenspeicher Abo', 3),
    subscription(20, 'Fitness Puls', 59),
    cash(),
  ];
  // The digital paper is new: nobody told the plan yet, so it suggests it.
  if (month >= '2026-07') list.push(subscription(11, 'Musterbote Digital Abo', 9.5));
  if (isLater(month, '01', '07')) list.push(bill(18, 'Elektrizitätswerk Seeland', francs(between(172, 214))));
  if (isLater(month, '03')) list.push(bill(10, 'Haushaltversicherung Talschutz', 286));
  if (isLater(month, '02', '05', '08', '11')) list.push({ day: inMonth(month, 2), text: `Übertrag auf ${IBANS.funds}`, amount: -FUND_BUY });
  if (isLater(month, '03', '06', '09', '12')) list.push({ day: inMonth(month, 30), text: 'Gebührenbelastung Kontopaket', amount: -9 });
  for (const etf of ETFS) {
    if (month < etf.from) continue;
    const day = inMonth(month, 7);
    const rate = on(EUR_IN_CHF, day);
    list.push({ day, text: `SEPA LSV EUR ${etf.plan}.00, Umrechnungskurs ${rate.toFixed(4)} Einzug Sparplan mit ISIN ${etf.isin}`, amount: -francs(etf.plan * rate) });
  }
  for (const [name, least, most, times, way, only] of SHOPS) {
    if (only && !only.includes(number)) continue;
    const count = Math.floor(times) + (random() < times % 1 ? 1 : 0);
    for (let index = 0; index < count; index++) {
      const day = inMonth(month, 1 + Math.floor(random() * 28));
      const amount = Math.round(between(least, most) * 20) / 20;
      const time = `${String(8 + Math.floor(random() * 12)).padStart(2, '0')}:${String(Math.floor(random() * 60)).padStart(2, '0')}`;
      list.push({ day: way === 'card' ? addDays(day, 1) : day, text: way === 'card' ? paidByCard(name, day, time, amount) : `Einkauf TWINT, ${name} CHF ${amount.toFixed(2)}`, amount: -amount });
    }
  }
  const person = PEOPLE[number % PEOPLE.length]!;
  const shared = Math.round(between(18, 64));
  list.push({ day: inMonth(month, 16), text: `Zahlung TWINT ${person} CHF ${shared}.00`, amount: -shared });
  if (random() < 0.5) list.push({ day: inMonth(month, 19), text: `Gutschrift TWINT von ${person} CHF ${Math.round(shared / 2)}.00`, amount: Math.round(shared / 2) });
  return list;
}

const byDay = (list: Booking[]) => list.filter(isKnown).map((item) => ({ ...item, amount: francs(item.amount) })).sort((a, b) => a.day.localeCompare(b.day));

const EVERYDAY = byDay([
  ...months().flatMap(monthOf),
  // What Kraken paid back, and a larger purchase on Revolut X (story.ts).
  { day: '2025-12-16', text: 'Gutschrift Payward Ltd Kraken', amount: 2000 },
  topUp('2024-11-08', '09:40', 1000),
  // Furniture, once.
  { day: '2025-03-22', text: paidByCard('Möbelhaus Nordlicht', '2025-03-21', '14:05', 1290), amount: -1290 },
]);

const SAVINGS = byDay([
  ...EVERYDAY.filter((item) => item.text.endsWith(IBANS.savings)).map((item) => ({ day: item.day, text: `Übertrag von ${IBANS.everyday}`, amount: -item.amount })),
  { day: '2023-12-31', text: 'Abschlussbetreffnis von 01.01.2023 bis 31.12.2023 Habenzins', amount: 46.1 },
  { day: '2024-12-31', text: 'Abschlussbetreffnis von 01.01.2024 bis 31.12.2024 Habenzins', amount: 88.45 },
  { day: '2025-12-31', text: 'Abschlussbetreffnis von 01.01.2025 bis 31.12.2025 Habenzins', amount: 97.3 },
]);

/** Shares are bought with what came that day, in thousandths. */
function fundBookings(): Booking[] {
  const prices = FUND_PRICES.get(INCOME_FUND.isin)!;
  const list: Booking[] = [];
  let shares = Number(FUND_START.quantity);
  for (const { day, amount } of EVERYDAY.filter((item) => item.text.endsWith(IBANS.funds))) {
    const buying = addDays(day, 3);
    const price = francs(on(prices, buying));
    const quantity = Math.floor((-amount / price) * 1000) / 1000;
    shares = round(shares + quantity, 3);
    list.push({ day, text: `Übertrag von ${IBANS.everyday}`, amount: -amount }, { day: buying, text: `Zeichnung ${quantity}, ${INCOME_FUND.name} Valoren-Nr. ${VALOR}, Kurs CHF ${price.toFixed(2)}`, amount: -francs(quantity * price) });
    // Paid out once a year, in May.
    if (day.slice(5, 7) === '05') list.push({ day: addDays(day, 14), text: `Bardividende ${shares}, ${INCOME_FUND.name} Valoren-Nr. ${VALOR}`, amount: francs(shares * DIVIDEND) });
  }
  return byDay(list);
}
/** Per share. */
export const DIVIDEND = 2.15;
export const FUND_START: FundStart = { valor: VALOR, name: INCOME_FUND.name, quantity: '46.5', cost: '4700' };

/** As the E-Banking writes it (connectors/raiffeisen/files.ts). */
function bankFile(iban: string, start: number, bookings: Booking[]): Buffer {
  let balance = start;
  const rows = bookings.map(({ day, text, amount }) => {
    balance = francs(balance + amount);
    if (balance < 0) throw new Error(`The demo household overdraws ${iban} on ${day}`);
    return `${iban};${day} 00:00:00.0;${text};${amount};${balance};${day} 00:00:00.0`;
  });
  return Buffer.from(['IBAN;Booked At;Text;Credit/Debit Amount;Balance;Valuta Date', ...rows, ''].join('\r\n'), 'latin1');
}

export const bankFiles = (): Buffer[] => [bankFile(IBANS.everyday, 8200, EVERYDAY), bankFile(IBANS.savings, 4200, SAVINGS), bankFile(IBANS.funds, 180, fundBookings())];

// ---- Revolut ----

interface CardPayment {
  type: string;
  utc: string;
  text: string;
  amount: number;
  currency: 'CHF' | 'EUR';
}

/** Paid on trips and in shops abroad, in euros. */
const TRIPS: [month: string, shops: [name: string, amount: number][]][] = [
  ['2024-05', [['Hotel Lago Blu', 312], ['Ristorante La Vela', 58.4], ['Gelateria Fragola', 9.2]]],
  ['2024-10', [['Hotel Waldblick', 184], ['Restaurant Krone', 41.7]]],
  ['2025-06', [['Hotel Casa del Sol', 398], ['Restaurante El Faro', 63.8], ['Museum of the Sea', 24]]],
  ['2025-12', [['Hotel Tannenhof', 146], ['Cafe Winterzauber', 17.5]]],
  ['2026-07', [['Hotel Fjordblick', 436], ['Fischrestaurant Kai 7', 71.2], ['Kiosk Leuchtturm', 8.4]]],
  ['2026-10', [['Hotel Rebgarten', 128], ['Restaurant Kelterei', 46.3]]],
];

function revolutPayments(): CardPayment[] {
  const list: CardPayment[] = topUps.map(({ utc, amount }) => ({ type: 'Topup', utc, text: `Top-up by *${CARD}`, amount, currency: 'CHF' }));
  const exchange = (day: string, euros: number) => {
    const utc = `${day}T08:20:00.000Z`;
    list.push({ type: 'Exchange', utc, text: 'Exchanged to EUR', amount: -francs(euros * on(EUR_IN_CHF, day) * 1.002), currency: 'CHF' }, { type: 'Exchange', utc, text: 'Exchanged to EUR', amount: euros, currency: 'EUR' });
  };
  for (const month of months()) {
    const random = mulberry32(hashSeed(`revolut ${month}`));
    const online = Math.round((18 + random() * 60) * 20) / 20;
    list.push({ type: 'Card Payment', utc: `${inMonth(month, 13)}T18:44:00.000Z`, text: random() < 0.5 ? 'Buchhandlung Leselust Onlineshop' : 'Garten Onlineshop Gruenzeug', amount: -online, currency: 'CHF' });
    if (random() < 0.6) list.push({ type: 'Card Payment', utc: `${inMonth(month, 18)}T11:10:00.000Z`, text: 'Kaffeebar Bohne', amount: -Math.round((5 + random() * 14) * 20) / 20, currency: 'CHF' });
    // What goes to Revolut X every month (story.ts).
    if (month >= '2024-02') {
      exchange(inMonth(month, 9), 500);
      list.push({ type: 'Exchange', utc: `${inMonth(month, 10)}T12:00:00.000Z`, text: 'Exchanged to BTC', amount: -500, currency: 'EUR' });
    }
  }
  exchange('2024-11-08', 1001);
  list.push({ type: 'Exchange', utc: '2024-11-08T14:59:00.000Z', text: 'Exchanged to BTC', amount: -1001, currency: 'EUR' });
  for (const [month, shops] of TRIPS) {
    exchange(inMonth(month, 15), Math.ceil(shops.reduce((sum, [, amount]) => sum + amount, 0) / 10) * 10);
    shops.forEach(([name, amount], index) => list.push({ type: 'Card Payment', utc: `${inMonth(month, 16 + index)}T19:05:00.000Z`, text: name, amount: -amount, currency: 'EUR' }));
  }
  return list.filter((item) => isKnown({ day: item.utc.slice(0, 10) })).sort((a, b) => a.utc.localeCompare(b.utc));
}

/** The statement of the app: both currencies in one file. */
export function revolutFile(): Buffer {
  const balances = { CHF: 120, EUR: 0 };
  const rows = revolutPayments().map(({ type, utc, text, amount, currency }) => {
    balances[currency] = francs(balances[currency] + amount);
    if (balances[currency] < 0) throw new Error(`The demo household overdraws Revolut ${currency} at ${utc}`);
    const time = utc.slice(0, 19).replace('T', ' ');
    return [type, 'Current', time, time, text, amount.toFixed(2), '0.00', currency, 'COMPLETED', balances[currency].toFixed(2)].join(',');
  });
  return Buffer.from(['Type,Product,Started Date,Completed Date,Description,Amount,Fee,Currency,State,Balance', ...rows].join('\n'));
}

// ---- The broker ----

/** Day of the file with the positions: after the last purchase. */
const POSITIONS_DAY = '2026-11-13';

export function positionsFile(): Buffer {
  const german = (value: number, decimals: number) => value.toFixed(decimals).replace('.', ',');
  const lines = ETFS.map((etf) => {
    const buys = months().filter((month) => month >= etf.from && inMonth(month, 7) <= POSITIONS_DAY).map((month) => etf.plan / nextOn(FUND_PRICES.get(etf.isin)!, inMonth(month, 7)));
    // The broker buys a little beside the close.
    const units = buys.reduce((sum, item) => sum + item, 0) * 1.0006;
    return `${etf.name};${etf.isin};DEMO;ETF;${german(units, 3)};${german(buys.length * etf.plan, 2)};${POSITIONS_DAY.split('-').reverse().join('.')}`;
  });
  return Buffer.from(['Name;ISIN;WKN;Art;Anzahl;Kaufwert;Kursdatum', ...lines].join('\r\n'));
}

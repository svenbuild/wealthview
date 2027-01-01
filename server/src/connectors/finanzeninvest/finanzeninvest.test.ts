// A depot worked out from the bank's bookings, the savings plans and the file with the positions. Invented data.
import Big from 'big.js';
import { describe, expect, it } from 'vitest';
import type { BankBooking, EntryPage, RawEntry, SyncContext } from '@wealthview/shared';
import { createHttp } from '../../http/index';
import { fakeHttp, jsonResponse } from '../../prices/testSupport';
import { silentLog } from '../../testServer';
import { depotEntries, type DepotFacts } from './depot';
import { finanzenInvestConnector } from './index';
import { readPositions } from './positions';

const WORLD = 'IE00AAAAAAA1';
const OTHER = 'LU00BBBBBBB2';
const HEAD = 'Name;ISIN;WKN;Art;Anzahl;Verfügbar;Kaufkurs;Kaufwert;Kurs;Kurszeit;Kursdatum;Wert;Erfolg [%];Erfolg [EUR];Notiz';
const file = (lines: [name: string, isin: string, kind: string, quantity: string, cost: string][], day = '30.06.2026') =>
  Buffer.from(`\uFEFF${[HEAD, ...lines.map(([name, isin, kind, quantity, cost]) => `${name};${isin};A1;${kind};${quantity};${quantity};1;${cost};1;13:58:00;${day};1;0;0;`)].join('\r\n')}\r\n`);

const days = (from: string, count: number, price: (index: number) => number) =>
  Array.from({ length: count }, (_, index) => ({ day: new Date(Date.parse(from) + index * 86_400_000).toISOString().slice(0, 10), price: price(index) }));
const debit = (day: string, isin: string, euros = 50): BankBooking => ({ externalId: `${day}|x`, account: 'CH11', kind: 'raiffeisen', time: `${day}T00:00:00.000Z`, asset: 'CHF', amount: `-${euros * 0.9}`, text: `SEPA LSV EUR ${euros}.00, Umrechnungskurs 0.9000 Einzug Sparplan mit ISIN ${isin}` });
const paidIn = (day: string): BankBooking => ({ ...debit(day, WORLD, 100), text: 'Zahlung Ausland EUR 100.00, Umrechnungskurs 0.9000, SEPA Einzahlung Sparplan' });

const facts = (more: Partial<DepotFacts>): DepotFacts => ({
  bookings: [],
  plans: [],
  snapshots: [],
  cash: null,
  // 10 EUR until the end of 2025, then 20.
  prices: new Map([[WORLD, days('2025-01-01', 600, (index) => (index < 365 ? 10 : 20))], [OTHER, days('2025-01-01', 600, (index) => 1 + index / 100)]]),
  eurInChf: days('2025-01-01', 600, () => 0.9),
  until: '2026-08-15',
  ...more,
});
const held = (entries: RawEntry[], asset: string, until = '9999') => entries.filter((entry) => entry.asset === asset && entry.time < until).reduce((sum, entry) => sum.plus(entry.amount), new Big(0)).toNumber();
const snapshot = (day: string, quantity: string, cost: string, isin = WORLD) => ({ day, positions: [{ isin, name: 'x', kind: 'fund' as const, quantity, cost }] });

describe('the file with the positions', () => {
  it('is read with its numbers and its day', () => {
    expect(readPositions(file([['Welt ETF', WORLD, 'ETF', '2.040,125', '3.250,75'], ['FIRMA', OTHER, 'AKTIE', '5', '60,20']]))).toEqual({
      day: '2026-06-30',
      positions: [
        { isin: WORLD, name: 'Welt ETF', kind: 'fund', quantity: '2040.125', cost: '3250.75', value: '1' },
        { isin: OTHER, name: 'FIRMA', kind: 'stock', quantity: '5', cost: '60.2', value: '1' },
      ],
    });
  });

  it.each([['another file', 'a;b\n1;2', /not a positions file/], ['an empty one', HEAD, /no positions/], ['a broken line', `${HEAD}\nx;y`, /could not be read/]])('refuses %s', (_name, text, message) => {
    expect(() => readPositions(Buffer.from(text))).toThrow(message);
  });
});

describe('what the bank paid', () => {
  it('is a transfer that buys the fund it names, at the price of the day', () => {
    const entries = depotEntries(facts({ bookings: [debit('2025-03-04', WORLD), debit('2026-03-04', WORLD)] }));
    expect(entries.filter((entry) => entry.kind === 'deposit').map((entry) => [entry.amount, entry.pair])).toEqual([['45', 'raiffeisen::CH11'], ['45', 'raiffeisen::CH11']]);
    expect(held(entries, `ISIN:${WORLD}`)).toBe(7.5);
    expect(held(entries, 'CHF')).toBe(0);
    expect(new Set(entries.map((entry) => entry.externalId)).size).toBe(entries.length);
  });

  it('is worth the euros of the day when a mail names no amount', () => {
    const entries = depotEntries(facts({ bookings: [{ ...paidIn('2026-03-04'), text: 'Baader Bank' }] }));
    expect([held(entries, 'EUR'), held(entries, 'CHF')]).toEqual([100, 0]);
  });

  it('is money in euros when it names none', () => {
    const entries = depotEntries(facts({ bookings: [paidIn('2026-03-04')] }));
    expect([held(entries, 'EUR'), held(entries, 'CHF'), held(entries, `ISIN:${WORLD}`)]).toEqual([100, 0, 0]);
  });
});

describe('a split', () => {
  // One share became ten on 2026-07-01: the closes are all in shares of today.
  const splits = new Map([[WORLD, [{ day: '2026-07-01', ratio: 10 }]]]);
  const plan = { isin: WORLD, amount: new Big(40), dayOfMonth: 7, from: '2026-06-01' };

  it('makes more shares of the same money, and none is bought for it', () => {
    // At 200 before and 20 after it: 0.2 in June, then 2 a month.
    const entries = depotEntries(facts({ plans: [plan], splits, snapshots: [snapshot('2026-06-10', '0.2', '40'), snapshot('2026-07-20', '4', '80')] }));
    expect([held(entries, `ISIN:${WORLD}`, '2026-06-30'), held(entries, `ISIN:${WORLD}`, '2026-07-02'), held(entries, `ISIN:${WORLD}`, '2026-07-31')]).toEqual([0.2, 2, 4]);
    expect(entries.find((entry) => entry.externalId.startsWith('split:'))).toMatchObject({ kind: 'adjustment', amount: '1.8', quoteChf: 0, time: '2026-07-01T00:00:00.000Z' });
    expect(entries.filter((entry) => entry.externalId.startsWith('file:'))).toEqual([]);
    expect(held(entries, 'EUR')).toBe(-120);
  });

  it('is in a file of an older day already when the broker made it later', () => {
    // 2 of 10 EUR at the end of 2025, written in the shares after the split; then 2 a month of 20.
    const later = (more: object) => ({ day: '2026-06-10', positions: [{ ...snapshot('2026-06-10', '2', '40').positions[0]!, ...more }] });
    for (const file of [later({}), later({ cost: '9', value: '40' })]) {
      const entries = depotEntries(facts({ plans: [plan], splits, snapshots: [file, snapshot('2026-07-20', '4', '80')] }));
      expect([held(entries, `ISIN:${WORLD}`, '2026-06-30'), held(entries, `ISIN:${WORLD}`, '2026-07-02'), held(entries, `ISIN:${WORLD}`)]).toEqual([0.2, 2, 6]);
      // Nothing was sold.
      expect(entries.filter((entry) => entry.externalId.startsWith('file:'))).toEqual([]);
    }
  });

  it('is nothing for a share not held then', () => {
    expect(depotEntries(facts({ plans: [{ ...plan, from: '2026-07-05' }], splits })).some((entry) => entry.externalId.startsWith('split:'))).toBe(false);
  });
});

it('takes back what the broker paid out', () => {
  const back = { ...paidIn('2026-04-04'), externalId: 'back', amount: '90' };
  const entries = depotEntries(facts({ bookings: [paidIn('2026-03-04'), back] }));
  expect([held(entries, 'EUR'), held(entries, 'CHF')]).toEqual([0, 0]);
});

describe('a savings plan', () => {
  const plan = { isin: WORLD, amount: new Big(70), dayOfMonth: 7, from: '2026-06-01' };

  it('buys on its day, or on the next one with a price, and never in the future', () => {
    const prices = new Map([[WORLD, days('2026-05-01', 200, () => 20).filter((item) => !['2026-07-07', '2026-07-08'].includes(item.day))]]);
    const entries = depotEntries(facts({ plans: [plan], prices }));
    expect(entries.filter((entry) => entry.asset === 'EUR').map((entry) => [entry.time.slice(0, 10), entry.amount])).toEqual([['2026-06-07', '-70'], ['2026-07-09', '-70'], ['2026-08-07', '-70']]);
    expect(held(entries, `ISIN:${WORLD}`)).toBe(10.5);
    expect(depotEntries(facts({ plans: [plan], until: '2026-06-06' }))).toEqual([]);
  });

  it('leaves out a month the bank was charged for the same fund', () => {
    const entries = depotEntries(facts({ plans: [plan], bookings: [debit('2026-07-03', WORLD, 70)] }));
    expect(entries.filter((entry) => entry.externalId.startsWith('plan') && entry.asset === 'EUR').map((entry) => entry.externalId)).toEqual([`plan:${WORLD}:2026-06:paid`, `plan:${WORLD}:2026-08:paid`]);
  });

  it('changes its amount from the day of the new one', () => {
    const entries = depotEntries(facts({ plans: [{ ...plan, amount: new Big(100), from: '2026-08-01' }, plan], snapshots: [snapshot('2026-08-10', '12', '240')] }));
    expect(entries.filter((entry) => entry.asset === 'EUR').map((entry) => entry.amount)).toEqual(['-70', '-70', '-100']);
    expect(held(entries, `ISIN:${WORLD}`)).toBe(12);
    expect(new Set(entries.map((entry) => entry.externalId)).size).toBe(entries.length);
  });

  it('may buy twice in the month it changes', () => {
    const entries = depotEntries(facts({ plans: [plan, { ...plan, amount: new Big(90), dayOfMonth: 10, from: '2026-07-08' }], until: '2026-07-31' }));
    expect(entries.filter((entry) => entry.asset === 'EUR').map((entry) => [entry.time.slice(0, 10), entry.amount])).toEqual([['2026-06-07', '-70'], ['2026-07-07', '-70'], ['2026-07-10', '-90']]);
    expect(new Set(entries.map((entry) => entry.externalId)).size).toBe(entries.length);
  });

  it('is in a file of its day although the price source left that day out', () => {
    const prices = new Map([[WORLD, days('2026-05-01', 200, () => 20).filter((item) => !['2026-06-07', '2026-06-08', '2026-06-09'].includes(item.day))]]);
    const entries = depotEntries(facts({ plans: [plan], prices, snapshots: [snapshot('2026-06-07', '3.5', '70')], until: '2026-06-30' }));
    expect([held(entries, `ISIN:${WORLD}`), held(entries, 'EUR')]).toEqual([3.5, -70]);
  });

  it('ends with 0 from a day on', () => {
    const entries = depotEntries(facts({ plans: [plan, { ...plan, amount: new Big(0), from: '2026-07-15' }] }));
    expect(entries.filter((entry) => entry.asset === 'EUR').map((entry) => entry.time.slice(0, 7))).toEqual(['2026-06', '2026-07']);
  });

  it('buys on the last day of a short month', () => {
    const entries = depotEntries(facts({ plans: [{ ...plan, dayOfMonth: 31, from: '2026-02-01' }], until: '2026-03-15' }));
    expect(entries[0]!.time.slice(0, 10)).toBe('2026-02-28');
  });
});

describe('the positions of the broker', () => {
  const bookings = [debit('2026-02-04', WORLD), debit('2026-03-04', WORLD)];

  it('make the shares exact without a further purchase', () => {
    const entries = depotEntries(facts({ bookings, snapshots: [snapshot('2026-06-30', '5.013', '100')] }));
    expect(held(entries, `ISIN:${WORLD}`)).toBe(5.013);
    expect(entries.filter((entry) => entry.asset === `ISIN:${WORLD}`)).toHaveLength(2);
  });

  it('show what was held before, from a day on which it cost what was paid', () => {
    // 30 more, paid with 300: 10 each, as in 2025.
    const entries = depotEntries(facts({ bookings, snapshots: [snapshot('2026-06-30', '35', '400')] }));
    const start = entries.find((entry) => entry.externalId.startsWith('file:'))!;
    expect(start).toMatchObject({ kind: 'deposit', amount: '30', quoteChf: 270, time: '2025-12-31T12:00:00.000Z' });
    expect(held(entries, `ISIN:${WORLD}`)).toBe(35);
  });

  it('show that something was sold', () => {
    const gone = depotEntries(facts({ bookings, snapshots: [{ day: '2026-06-30', positions: [] }] }));
    expect(held(gone, `ISIN:${WORLD}`)).toBe(0);
    expect(gone.filter((entry) => entry.asset === 'EUR').map((entry) => [entry.time.slice(0, 10), entry.amount])).toEqual([['2026-03-18', '100']]);
    const part = depotEntries(facts({ bookings, snapshots: [snapshot('2026-05-01', '5', '100'), snapshot('2026-06-30', '3', '60')] }));
    expect([held(part, `ISIN:${WORLD}`), held(part, `ISIN:${WORLD}`, '2026-06-30'), held(part, 'EUR')]).toEqual([3, 5, 40]);
  });

  it('correct the plan from one file to the next, and count a purchase beside it', () => {
    const plans = [{ isin: WORLD, amount: new Big(20), dayOfMonth: 7, from: '2026-05-01' }];
    const first = snapshot('2026-05-01', '5', '100');
    // June and July bought 2 at 20; the broker shows 2.02.
    const small = depotEntries(facts({ bookings, plans, snapshots: [first, snapshot('2026-07-10', '8.03', '160')] }));
    expect([held(small, `ISIN:${WORLD}`, '2026-07-11'), held(small, `ISIN:${WORLD}`)]).toEqual([8.03, 9.03]);
    expect(small.some((entry) => entry.externalId.startsWith('file:'))).toBe(false);
    const extra = depotEntries(facts({ bookings, plans, snapshots: [first, snapshot('2026-07-10', '18', '365')] }));
    expect(held(extra, `ISIN:${WORLD}`, '2026-07-11')).toBe(18);
    expect(extra.find((entry) => entry.externalId.endsWith(':paid') && entry.externalId.startsWith('file:'))!.amount).toBe('-205');
  });

  it('leave the money of a charge waiting when the broker has not bought with it yet, until a file shows it', () => {
    const bookings = ['2026-02-04', '2026-03-04', '2026-04-04'].map((day) => debit(day, WORLD));
    // 2.5 a month at 20 EUR: the file of 10 April has two of them.
    const first = snapshot('2026-04-10', '5.02', '100');
    const entries = depotEntries(facts({ bookings, snapshots: [first] }));
    expect([held(entries, `ISIN:${WORLD}`), held(entries, 'EUR'), held(entries, 'CHF')]).toEqual([5.02, 50, 0]);
    expect(entries.some((entry) => /Sold/.test(entry.note!))).toBe(false);
    const later = depotEntries(facts({ bookings, snapshots: [first, snapshot('2026-05-10', '7.5', '150')] }));
    expect([held(later, `ISIN:${WORLD}`), held(later, 'EUR'), held(later, `ISIN:${WORLD}`, '2026-05-01')]).toEqual([7.5, 0, 5.02]);
    // Weeks later it is no wait any more: something was sold.
    expect(depotEntries(facts({ bookings, snapshots: [snapshot('2026-05-10', '5', '100')] })).some((entry) => /Sold/.test(entry.note!))).toBe(true);
  });

  it('of the day of a purchase may be from before it', () => {
    const plans = [{ isin: WORLD, amount: new Big(20), dayOfMonth: 7, from: '2026-06-01' }];
    for (const quantity of ['5', '6']) {
      const entries = depotEntries(facts({ bookings, plans, snapshots: [snapshot('2026-06-07', quantity, '100')], until: '2026-06-20' }));
      expect([held(entries, `ISIN:${WORLD}`, '2026-06-07'), held(entries, `ISIN:${WORLD}`)], quantity).toEqual([5, 6]);
      expect(entries.some((entry) => entry.externalId.startsWith('file:'))).toBe(false);
    }
  });

  it('go with the money the broker shows', () => {
    const cash = { day: '2026-06-30', amount: new Big('120.25') };
    const entries = depotEntries(facts({ bookings: [paidIn('2026-06-20'), paidIn('2026-07-20')], cash }));
    expect([held(entries, 'EUR', '2026-07-01'), held(entries, 'EUR')]).toEqual([120.25, 220.25]);
  });
});

describe('the connector', () => {
  const { http } = fakeHttp((url) => {
    if (url.pathname.endsWith('/search')) return jsonResponse(url.searchParams.get('q') === OTHER ? { quotes: [] } : { quotes: [{ symbol: 'W.DE', longname: 'Muster Welt UCITS ETF 1C' }] });
    const own = url.pathname.endsWith('W.DE');
    const rows = days('2024-01-01', 1000, () => (own ? 20 : 0.9));
    return jsonResponse({ chart: { result: [{ meta: { currency: own ? 'EUR' : 'CHF', exchangeTimezoneName: 'UTC' }, timestamp: rows.map((row) => Date.parse(`${row.day}T12:00:00Z`) / 1000), indicators: { quote: [{ close: rows.map((row) => row.price) }] } }] } });
  });
  const ctx = (config: Record<string, unknown>, secrets: Record<string, string> = {}): SyncContext => ({
    config,
    deployment: { esploraUrl: null },
    secrets,
    http,
    now: () => new Date('2026-08-16T12:00:00Z'),
    log: silentLog,
    signal: new AbortController().signal,
    isKnown: () => false,
    knownIds: () => [],
    bookingsWith: () => [debit('2026-02-04', WORLD)],
  });
  const config = { cash: '10,50', cashDay: '2026-06-30', plans: [{ isin: ` ${WORLD.toLowerCase()} `, amount: '20', day: '7', from: '2026-07-01' }] };

  it('keeps the files, and every sync says the same as the import', async () => {
    const positions = file([['Welt', WORLD, 'ETF', '2,5', '50']]);
    const imported = await finanzenInvestConnector.importFile!(ctx(config), { name: 'x.csv', data: positions });
    const again = await finanzenInvestConnector.importFile!(ctx(config, imported.secrets), { name: 'x.csv', data: positions });
    expect(again).toEqual(imported);
    expect(imported.assets).toEqual([{ id: `ISIN:${WORLD}`, symbol: 'Muster Welt', name: 'Muster Welt UCITS ETF 1C', kind: 'fund', decimals: 3 }]);
    expect(held(imported.entries, `ISIN:${WORLD}`)).toBe(4.5);
    let page: EntryPage | undefined;
    for await (const next of finanzenInvestConnector.fetchEntries!(ctx(config, imported.secrets), { checkpoint: null, window: null, cursor: null })) page = next;
    expect(page).toMatchObject({ entries: imported.entries, balances: imported.balances, replacesAll: true });
  });

  it('names what every file said, so an older year end stays confirmed', async () => {
    const first = await finanzenInvestConnector.importFile!(ctx(config), { name: 'x.csv', data: file([['Welt', WORLD, 'ETF', '2,5', '50']], '31.03.2026') });
    const { balances } = await finanzenInvestConnector.importFile!(ctx(config, first.secrets), { name: 'y.csv', data: file([['Welt', WORLD, 'ETF', '3', '60']], '30.06.2026') });
    expect(balances!.filter((item) => item.asset !== 'EUR').map((item) => [item.time.slice(0, 10), item.amount])).toEqual([['2026-03-31', '2.5'], ['2026-06-30', '3']]);
  });

  it('changes nothing when a price is missing', async () => {
    const plans = [{ isin: OTHER, amount: '20', day: '7', from: '2026-07-01' }];
    await expect(finanzenInvestConnector.fetchEntries!(ctx({ plans }), { checkpoint: null, window: null, cursor: null })[Symbol.asyncIterator]().next()).rejects.toThrow(/No prices/);
  });

  it('leaves the depot as it is while Yahoo Finance is switched off', async () => {
    const off = { ...ctx(config), http: createHttp({ allowedHosts: ['query1.finance.yahoo.com'], switchedOff: () => 'off' }) };
    const { value } = await finanzenInvestConnector.fetchEntries!(off, { checkpoint: null, window: null, cursor: null })[Symbol.asyncIterator]().next();
    expect(value).toMatchObject({ entries: [], windowDone: true });
    expect(value).not.toHaveProperty('replacesAll');
  });

  it('keeps a purchase when the price source leaves out its day later', async () => {
    const stored = { ...ctx(config), isKnown: (_account: string, id: string) => [`plan:${WORLD}:2026-07:units`, `plan:${WORLD}:2026-08:units`].includes(id), now: () => new Date('2026-08-07T12:00:00Z') };
    const read = (context: SyncContext) => finanzenInvestConnector.fetchEntries!(context, { checkpoint: null, window: null, cursor: null })[Symbol.asyncIterator]().next();
    await expect(read(stored)).rejects.toThrow(/missing days/);
    // Not when the plan was ended since.
    const ended = [...config.plans, { ...config.plans[0], amount: '0', from: '2026-08-01' }];
    for (const plans of [[], ended]) await expect(read({ ...stored, config: { ...config, plans } })).resolves.toBeTruthy();
  });

  it('compares a file from before the purchase of its day with that moment', async () => {
    const positions = file([['Welt', WORLD, 'ETF', '3,5', '70']], '07.08.2026');
    const { balances } = await finanzenInvestConnector.importFile!(ctx(config), { name: 'x.csv', data: positions });
    const timeOf = (list: typeof balances) => list!.find((item) => item.asset === `ISIN:${WORLD}`)!.time;
    expect(timeOf(balances)).toBe('2026-08-07T15:59:59.000Z');
    // The same on the morning itself, when the purchase has no price yet; and later when the file has the purchase.
    const morning = { ...ctx(config), now: () => new Date('2026-08-07T08:00:00Z') };
    expect(timeOf((await finanzenInvestConnector.importFile!(morning, { name: 'x.csv', data: positions })).balances)).toBe('2026-08-07T15:59:59.000Z');
    const after = file([['Welt', WORLD, 'ETF', '4,5', '90']], '07.08.2026');
    expect(timeOf((await finanzenInvestConnector.importFile!(ctx(config), { name: 'x.csv', data: after })).balances)).toBe('2026-08-07T23:59:59.000Z');
  });

  it('checks the settings', () => {
    const check = (value: Record<string, unknown>) => () => finanzenInvestConnector.checkConfig!(value);
    expect(check(config)).not.toThrow();
    expect(check({})).not.toThrow();
    expect(check({ cash: '5' })).toThrow(/date of this cash balance/);
    expect(check({ plans: [{ ...config.plans[0], from: '2026-99-99' }] })).toThrow(/not a valid date/);
    // A year with a digit missing would buy for two thousand years; without a month no page of the fund opened any more.
    for (const from of ['0026-01-01', '2026']) expect(check({ plans: [{ ...config.plans[0], from }] }), from).toThrow(/not a valid date/);
    expect(check({ cash: '5', cashDay: '0026-01-01' })).toThrow(/date of this cash balance/);
  });
});

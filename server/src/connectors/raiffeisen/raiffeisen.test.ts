// Raiffeisen: the file of an account, the mails of the bank, and both telling about the same booking. Invented data.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { EntryPage, ImportResult, RawEntry, SyncContext } from '@wealthview/shared';
import { silentLog } from '../../testServer';
import { gapsIn, isinOf } from './bookings';
import { raiffeisenConnector } from './index';
import { CONFIG, csvOf, IBANS, mailOf, NAMES, type Line } from './testing';

let folder: string;
let stored: Map<string, RawEntry>;
let config: typeof CONFIG;
beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'wv-mails-'));
  stored = new Map();
  config = CONFIG;
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

const ctx = (): SyncContext => ({
  config,
  deployment: { esploraUrl: null, bankMailDir: folder },
  secrets: {},
  http: null as never,
  now: () => new Date('2026-06-10T12:00:00Z'),
  log: silentLog,
  signal: new AbortController().signal,
  bookingsWith: () => [],
  isKnown: (account, id) => stored.has(`${account} ${id}`),
  knownIds: (account, prefix) => [...stored.values()].filter((entry) => entry.accountExternalId === account && entry.externalId.startsWith(prefix)).map((entry) => entry.externalId).sort(),
});
/** Stores like the sync runner; returns the entries that are new. */
function store({ entries }: Pick<ImportResult, 'entries'>): RawEntry[] {
  const added = entries.filter((entry) => !stored.has(`${entry.accountExternalId} ${entry.externalId}`));
  for (const entry of entries) stored.set(`${entry.accountExternalId} ${entry.externalId}`, entry);
  return added;
}
const read = async (iban: string, start: number, lines: Line[]) => {
  const result = await raiffeisenConnector.importFile!(ctx(), { name: 'konto.csv', data: csvOf(iban, start, lines) });
  return { ...result, added: store(result) };
};
const mail = (name: string, content: object) => writeFileSync(join(folder, `${name}.json`), JSON.stringify(content));
async function sync(): Promise<{ added: RawEntry[]; balances: EntryPage['balances']; error: string | null }> {
  let page: EntryPage | undefined;
  let error: string | null = null;
  try {
    for await (const next of raiffeisenConnector.fetchEntries!(ctx(), { checkpoint: null, window: null, cursor: null })) page = next;
  } catch (thrown) {
    error = (thrown as Error).message;
  }
  return { added: page ? store(page) : [], balances: page?.balances, error };
}
const facts = (entries: RawEntry[]) => entries.map((entry) => [entry.time.slice(0, 16), entry.kind, entry.asset, entry.amount, entry.pair]);

const LINES: Line[] = [
  { day: '2026-05-04', text: 'Gutschrift Muster AG', amount: 3000.5 },
  { day: '2026-05-05', text: 'Einkauf TWINT BÄCKEREI', amount: -4.2 },
  { day: '2026-05-05', text: 'Übertrag auf', amount: -500, more: 'CH22 2222 2222 2222 2222 2' },
  { day: '2026-05-08', text: 'Online Einkauf Revolut**1234*, 07.05.2026, 14:30, Visa Debit-Nr. xxxx5555', amount: -103.45 },
  { day: '2026-05-09', text: 'Online Einkauf KRAKEN EXCHANGE, 08.05.2026, 09:00, Visa Debit-Nr. xxxx5555', amount: -50 },
];

describe('days that are missing between bookings', () => {
  it.each([
    ['none', ['2026-05-04|-5.00|95.00', '2026-05-04|-5.00|90.00', '2026-05-06|10.00|100.00'], []],
    ['one', ['2026-05-04|-5.00|95.00', '2026-05-06|10.00|100.00', '2026-05-07|1.00|101.00'], [['2026-05-04', '2026-05-06']]],
    // The mail came first with the order of the bank's mails, the file brought the other booking in its own.
    ['none when mails and files order a day differently', ['2026-05-04|0.00|100.00', '2026-05-05|-10.00|85.00', '2026-05-05|-5.00|85.00', '2026-05-06|1.00|86.00'], []],
    ['none for parts of a booking', ['2026-05-04|-5.00|95.00', '2026-05-04|-5.00|95.00:fee', '2026-05-05|-5.00|90.00'], []],
  ])('are %s', (_name, ids, gaps) => expect(gapsIn(ids).map(({ from, to }) => [from, to])).toEqual(gaps));
});

describe('file of an account', () => {
  it('becomes entries, with what the account held before', async () => {
    const { added, balances } = await read(IBANS.private, 100, LINES);
    expect(facts(added)).toEqual([
      ['2026-04-24T00:00', 'deposit', 'CHF', '100', undefined],
      ['2026-05-04T00:00', 'deposit', 'CHF', '3000.5', undefined],
      ['2026-05-05T00:00', 'withdrawal', 'CHF', '-4.2', undefined],
      ['2026-05-05T00:00', 'withdrawal', 'CHF', '-500', `raiffeisen::${IBANS.savings}`],
      // A card payment to an own account keeps its own time (Swiss), so it meets the other side.
      ['2026-05-07T12:30', 'withdrawal', 'CHF', '-103.45', 'revolut:5555:'],
      ['2026-05-08T07:00', 'withdrawal', 'CHF', '-50', 'kraken:5555:'],
    ]);
    expect(added[2]!.note).toBe('Einkauf TWINT BÄCKEREI');
    expect(balances).toMatchObject([{ accountExternalId: IBANS.private, asset: 'CHF', amount: '2442.85' }]);
  });

  it('adds nothing when read again, and only what is new from a longer one', async () => {
    await read(IBANS.private, 100, LINES.slice(0, 3));
    expect((await read(IBANS.private, 100, LINES.slice(0, 3))).added).toEqual([]);
    expect(facts((await read(IBANS.private, 100, LINES)).added).map((item) => item[3])).toEqual(['-103.45', '-50']);
  });

  it('moves the start when a file reaches further back', async () => {
    await read(IBANS.private, 3096.3, LINES.slice(2));
    await read(IBANS.private, 100, LINES);
    const total = [...stored.values()].reduce((sum, entry) => sum + Number(entry.amount), 0);
    expect(total).toBeCloseTo(2442.85, 6);
    expect(stored.get(`${IBANS.private} start`)).toMatchObject({ amount: '100', time: '2026-04-24T00:00:00.000Z' });
  });

  it('of a few days closes a gap and leaves the start alone', async () => {
    await read(IBANS.private, 100, LINES.slice(0, 2));
    // The mails of the 5th and 8th never came, the one of the 9th did. The file has all three.
    mail('a', mailOf({ account: NAMES.private, day: '09.05.2026', time: '07:00', amount: '50.00', balance: "2'444.95", text: 'KRAKEN', out: true }));
    expect((await sync()).added).toHaveLength(1);
    expect((await read(IBANS.private, 3096.3, LINES.slice(2))).added).toHaveLength(2);
    expect(stored.get(`${IBANS.private} start`)).toMatchObject({ amount: '100' });
    expect([...stored.values()].reduce((sum, entry) => sum + Number(entry.amount), 0)).toBeCloseTo(2442.85, 6);
  });

  it('splits a payment to the broker into what arrives and the fee', async () => {
    const lines = [
      { day: '2026-05-04', text: 'SEPA LSV Anna Muster EUR 70.00, Umrechnungskurs 0.9500', amount: -68.5, more: 'EINZUG SPARPLAN MIT ISIN IE00AAAAAAA1 Weg 1 inkl. Gebühr SEPA Basislastschriftverfahren CHF 2.00 EUR 70.00' },
      { day: '2026-05-05', text: 'Zahlung Ausland Anna Muster EUR 100.00, Umrechnungskurs 0.9500, SEPA Einzahlung Sparplan inkl. Gebühr E-Banking Zahlung SEPA CHF 1.00 EUR 100.00', amount: -96 },
    ];
    const { added } = await read(IBANS.private, 500, lines);
    expect(facts(added).slice(1).map(([, kind, , amount, pair]) => [kind, amount, pair])).toEqual([
      ['withdrawal', '-66.5', 'finanzeninvest::'],
      ['fee', '-2', undefined],
      ['withdrawal', '-95', 'finanzeninvest::'],
      ['fee', '-1', undefined],
    ]);
    // The whole amount stays in the id, so a mail or an older version meant the same booking.
    expect(added[1]!.externalId).toBe('2026-05-04|-68.50|431.50');
    const again = await read(IBANS.private, 500, lines);
    expect(again.added).toEqual([]);
    expect(again.balances![0]!.time).toBe('2026-05-05T23:59:59.000Z');
  });

  it('counts for its whole last day, more than a mail of that morning', async () => {
    mail('a', mailOf({ account: NAMES.private, day: '09.05.2026', time: '07:00', amount: '50.00', balance: "2'444.95", text: 'KRAKEN', out: true }));
    const { balances } = await read(IBANS.private, 100, [...LINES, { day: '2026-05-09', text: 'Kauf', amount: -5 }]);
    expect(balances![0]).toMatchObject({ amount: '2437.85', time: '2026-05-09T23:59:59.000Z' });
    expect((await sync()).balances![0]!.time < balances![0]!.time).toBe(true);
  });

  it('keeps two equal bookings of a day apart', async () => {
    const lines = [{ day: '2026-05-04', text: 'Kauf', amount: -5 }, { day: '2026-05-04', text: 'Storno', amount: 5 }, { day: '2026-05-04', text: 'Kauf', amount: -5 }];
    expect((await read(IBANS.private, 20, lines)).added).toHaveLength(4);
    expect((await read(IBANS.private, 20, lines)).added).toEqual([]);
  });

  it('turns a fund purchase into a trade and knows what was held before', async () => {
    const { added, assets } = await read(IBANS.funds, 200, [
      { day: '2026-05-29', text: 'Zeichnung 0.5, Muster Fonds Valoren-Nr. 1234567, Kurs CHF 110.00', amount: -56 },
      { day: '2026-06-01', text: 'Bardividende 10, Muster Fonds Valoren-Nr. 1234567, Referenz-Nr. 9', amount: 3 },
      { day: '2026-06-02', text: 'Gebühr Depot', amount: -2 },
      { day: '2026-06-03', text: 'Abschlussbetreffnis', amount: 0.4 },
    ]);
    const isin = `ISIN:${isinOf('1234567')}`;
    expect(facts(added)).toEqual([
      ['2026-05-19T00:00', 'deposit', 'CHF', '200', undefined],
      ['2026-05-19T00:00', 'deposit', isin, '10', undefined],
      // 0.5 shares at 110: the franc beyond that is what the bank keeps.
      ['2026-05-29T00:00', 'trade', 'CHF', '-55', undefined],
      ['2026-05-29T00:00', 'trade', isin, '0.5', undefined],
      ['2026-05-29T00:00', 'fee', 'CHF', '-1', undefined],
      ['2026-06-01T00:00', 'income', 'CHF', '3', undefined],
      ['2026-06-02T00:00', 'fee', 'CHF', '-2', undefined],
      ['2026-06-03T00:00', 'income', 'CHF', '0.4', undefined],
    ]);
    expect(added[1]!.quoteChf).toBe(1000);
    // The dividend is the fund's, the interest the account's.
    expect(added.filter((entry) => entry.kind === 'income').map((entry) => entry.ofAsset)).toEqual([isin, undefined]);
    // Known from its dividend alone too.
    expect((await read(IBANS.private, 5, [{ day: '2026-06-01', text: 'Bardividende 10, Anderer Fonds Valoren-Nr. 7654321, Referenz-Nr. 9', amount: 3 }])).assets).toMatchObject([{ id: `ISIN:${isinOf('7654321')}`, name: 'Anderer Fonds', kind: 'fund' }]);
    expect(added[2]!.groupId).toBe(added[3]!.groupId);
    expect(assets![0]).toMatchObject({ id: isin, name: 'Muster Fonds', kind: 'fund' });
  });

  it('read again does not hide a newer mail of its last day', async () => {
    await read(IBANS.private, 100, LINES);
    const noon = (await read(IBANS.private, 100, LINES)).balances![0]!;
    mail('a', mailOf({ account: NAMES.private, day: '09.05.2026', time: '15:00', amount: '5.00', balance: "2'440.15", text: 'x', out: true }));
    const mailed = (await sync()).balances![0]!;
    expect(mailed.time >= noon.time).toBe(true);
    expect((await read(IBANS.private, 100, LINES)).balances![0]!.time < mailed.time).toBe(true);
  });

  it('takes over corrected settings of a fund with the next sync', async () => {
    await read(IBANS.funds, 200, [{ day: '2026-05-29', text: 'Gebühr Depot', amount: -2 }]);
    const start = () => stored.get(`${IBANS.funds} start:1234567`)!;
    expect(start().amount).toBe('10');
    config = { ...CONFIG, funds: [{ ...CONFIG.funds[0]!, quantity: '20' }] };
    await sync();
    expect(start()).toMatchObject({ amount: '20', quoteChf: 1000, time: '2026-05-19T00:00:00.000Z' });
  });

  it.each([
    ['another file', Buffer.from('a;b\r\n1;2'), /not a Raiffeisen account file/],
    ['a missing booking', Buffer.from(Buffer.from(csvOf(IBANS.private, 100, LINES)).toString('latin1').replace(/.*TWINT.*\r\n/, ''), 'latin1'), /is incomplete/],
  ])('refuses %s', async (_name, data, message) => {
    await expect(raiffeisenConnector.importFile!(ctx(), { name: 'x.csv', data })).rejects.toThrow(message);
  });

  it('adds an account that is not listed yet', async () => {
    const { config: changed, accounts } = await read('CH9999999999999999999', 0, LINES);
    expect(accounts.find((account) => account.externalId === 'CH9999999999999999999')).toMatchObject({ name: 'Account 9999' });
    expect(changed).toEqual({ ...CONFIG, accounts: [...CONFIG.accounts, { iban: 'CH9999999999999999999', name: 'Account 9999' }] });
    // One that is listed changes nothing.
    expect((await read(IBANS.private, 0, LINES)).config).toBeUndefined();
  });

  it('calculates the check digit of an ISIN', () => {
    // Nestle and Roche, as listed on the exchange.
    expect(isinOf('3886335')).toBe('CH0038863350');
    expect(isinOf('1203204')).toBe('CH0012032048');
  });
});

describe('mails of the bank', () => {
  const twint = mailOf({ account: NAMES.private, day: '10.05.2026', time: '18:05', amount: "1'200.00", balance: "1'245.15", text: 'Zahlung Vermieter', out: true });
  const wage = mailOf({ account: NAMES.private, day: '11.05.2026', time: '07:00', amount: '50.00', balance: "1'295.15", text: 'Gutschrift TWINT MUSTER;07900\n  Beat Beispiel' });

  it('bring new bookings and the balance, each only once', async () => {
    await read(IBANS.private, 100, LINES);
    mail('b', wage);
    mail('a', twint);
    const { added, balances, error } = await sync();
    expect(error).toBeNull();
    expect(facts(added)).toEqual([
      ['2026-05-10T00:00', 'withdrawal', 'CHF', '-1200', undefined],
      ['2026-05-11T00:00', 'deposit', 'CHF', '50', undefined],
    ]);
    expect(balances).toEqual([{ accountExternalId: IBANS.private, asset: 'CHF', amount: '1295.15', time: '2026-05-11T23:59:59.000Z', aligned: true }]);
    expect((await sync()).added).toEqual([]);
    // The file of the bank brings them again: known.
    const later = [...LINES, { day: '2026-05-10', text: 'Zahlung Vermieter', amount: -1200 }, { day: '2026-05-11', text: 'Gutschrift TWINT', amount: 50 }];
    expect((await read(IBANS.private, 100, later)).added).toEqual([]);
  });

  it('are the same bookings when the file lists the day in another order', async () => {
    await read(IBANS.private, 100, LINES);
    mail('a', mailOf({ account: NAMES.private, day: '10.05.2026', time: '08:00', amount: '20.00', balance: "2'425.15", text: 'Einkauf A', out: true }));
    mail('b', mailOf({ account: NAMES.private, day: '10.05.2026', time: '08:00', amount: '30.00', balance: "2'395.15", text: 'Einkauf B', out: true }));
    const { added, balances } = await sync();
    expect(added).toHaveLength(2);
    expect(balances![0]!.amount).toBe('2395.15');
    const swapped = [...LINES, { day: '2026-05-10', text: 'Einkauf B', amount: -30 }, { day: '2026-05-10', text: 'Einkauf A', amount: -20 }, { day: '2026-05-10', text: 'Einkauf C', amount: -20 }];
    expect(facts((await read(IBANS.private, 100, swapped)).added).map((item) => item[3])).toEqual(['-20']);
    expect((await sync()).added).toEqual([]);
    expect((await read(IBANS.private, 100, swapped)).added).toEqual([]);
  });

  it('are new when they go on from a booking of the same amount, whose own mail never came', async () => {
    await read(IBANS.private, 100, [...LINES, { day: '2026-05-10', text: 'Kaffee', amount: -5 }]);
    mail('a', mailOf({ account: NAMES.private, day: '10.05.2026', time: '15:00', amount: '5.00', balance: "2'432.85", text: 'Kaffee', out: true }));
    expect((await sync()).added).toHaveLength(1);
    expect((await sync()).added).toEqual([]);
  });

  it('wait for the first file, which gives the balance to go on from', async () => {
    mail('a', twint);
    expect(await sync()).toMatchObject({ added: [], error: null });
    await read(IBANS.private, 100, LINES);
    expect((await sync()).added).toHaveLength(1);
  });

  it('say what is missing and still bring the others', async () => {
    await read(IBANS.private, 100, LINES);
    mail('a', twint);
    mail('b', { ...wage, text: wage.text.replace('Neuer Saldo', 'Kontostand') });
    mail('c', { ...wage, subject: 'Raiffeisen E-Banking - Neue Buchung' });
    mail('d', mailOf({ account: 'Ferien', day: '10.05.2026', time: '18:05', amount: '1.00', balance: '1.00', text: 'x' }));
    // A balance of the month and an advertisement are no bookings.
    mail('e', { subject: 'Periodische Saldoinformation', text: 'Der Saldo auf Ihrem Privatkonto "Alltag" beträgt per 01.05.2026 20:01:\n1.00 CHF' });
    const { added, error } = await sync();
    expect(added).toHaveLength(1);
    expect(error).toMatch(/^Transactions are missing\. .*format of the bank's emails has changed.*account "Ferien"/);
    // Read again as soon as it can be read.
    mail('b', wage);
    expect((await sync()).added).toHaveLength(1);
  });

  it('older than the first booking are part of the start', async () => {
    mail('a', mailOf({ account: NAMES.private, day: '01.05.2026', time: '08:00', amount: '30.00', balance: '100.00', text: 'x' }));
    await read(IBANS.private, 100, LINES);
    expect((await sync()).added).toEqual([]);
  });

  it('never replace what a file said about a booking', async () => {
    await read(IBANS.private, 100, [...LINES, { day: '2026-05-10', text: `Übertrag auf ${IBANS.savings}`, amount: -1200 }]);
    mail('a', twint);
    await sync();
    expect([...stored.values()].find((entry) => entry.amount === '-1200')!.pair).toBe(`raiffeisen::${IBANS.savings}`);
  });

  it('are not asked for without a folder, and a missing folder is said', async () => {
    const without = { ...ctx(), deployment: { esploraUrl: null, bankMailDir: null } };
    expect((await raiffeisenConnector.test(without)).ok).toBe(true);
    expect((await raiffeisenConnector.test(ctx())).message).toContain('0 so far');
    mkdirSync(join(folder, 'x'));
    expect((await raiffeisenConnector.test({ ...ctx(), deployment: { esploraUrl: null, bankMailDir: join(folder, 'gone') } })).ok).toBe(false);
  });
});

it('checks the settings', () => {
  const check = (config: Record<string, unknown>) => () => raiffeisenConnector.checkConfig!(config);
  expect(check(CONFIG)).not.toThrow();
  // The accounts come from the first file.
  expect(check({})).not.toThrow();
  expect(check({ accounts: [CONFIG.accounts[1], CONFIG.accounts[1]] })).toThrow(/twice/);
  expect(check({ accounts: [CONFIG.accounts[0], { ...CONFIG.accounts[1], name: NAMES.private }] })).toThrow(/same name/);
  expect(check({ ...CONFIG, funds: [{ ...CONFIG.funds[0], iban: 'CH99' }] })).toThrow(/doesn't belong to any of the accounts/);
});

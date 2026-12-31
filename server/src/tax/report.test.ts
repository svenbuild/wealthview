import Big from 'big.js';
import { describe, expect, it } from 'vitest';
import { DEMO_NOW } from '../config';
import type { Db } from '../db/db';
import { readFlows } from '../db/repo/derived';
import { seedDemo } from '../demo/seed';
import { memoryDb, readPositions } from '../db/testing';
import type { RawEntry } from '@wealthview/shared';
import { upsertAccount } from '../db/repo/accounts';
import { insertMissingAssets, setAssetSettings } from '../db/repo/assets';
import { setOverride, upsertEntries } from '../db/repo/entries';
import { upsertDailyPrices } from '../db/repo/prices';
import { recomputeAll } from '../sync/recompute';
import type { TaxPerson } from '@wealthview/shared';
import { activityByMonth, FOLD_FROM, incomeRows } from './activity';
import { CSV_HEADER, taxCsv } from './csv';
import { chf, exactPrice, printedSum, quantity, roundCents, unitPrice, unitText } from './format';
import { readKursliste } from './kursliste';
import { renderTaxPdf } from './pdf';
import { cell } from '../api/routes/transactions';
import { buildTaxReport, mergeHoldings, type EntryLine, type TaxReport } from './report';
import { pdfText, YEAR_END_TODAY, yearEndDb } from './testing';
import { swissMidnight, swissTime, taxYearBounds } from './year';

const externalIds = (db: Db, report: TaxReport, provider: string) => {
  const ids = report.providers.find((item) => item.name === provider)!.entries.map((entry) => entry.entryId);
  return ids.map((id) => (db.prepare('SELECT external_id AS id FROM entry WHERE id = ?').get(id) as { id: string }).id);
};
const holdings = (report: TaxReport, provider: string) =>
  Object.fromEntries(report.providers.find((item) => item.name === provider)?.holdings.map((line) => [line.symbol, line.quantity]) ?? []);
const nobody: TaxPerson = { lastName: '', firstName: '', address: '', postcodeCity: '', taxId: '' };
const person: TaxPerson = { lastName: 'Muster', firstName: 'Hans', address: 'Musterstrasse 1', postcodeCity: '8000 Zürich', taxId: '756.0000.0000.02' };
/** CSV lines without the byte order mark, split into fields. */
const csvRows = (csv: string) => csv.replace(/^\uFEFF/, '').trim().split('\r\n').map((line) => line.split(';'));

/**
 * The headings and labels of the English document before, and common English words; proper names (Kraken, Revolut X,
 * OneKey, coin names) are allowed. Also no app name in the PDF's metadata (UTF-16 strings there are hex).
 */
const ENGLISH = [
    'WealthView',
    'What to declare',
    'At a glance',
    'Formular 2:',
    'Tax report',
    'Tax year',
    'Per provider',
    'Holdings',
    'Income',
    'Activity',
    'Appendix',
    'Open points',
    'Contents',
    'Created',
    'Page',
    'Provider',
    'Quantity',
    'Value',
    'Fee',
    'Date',
    'Asset',
    'Trade',
    'Buy',
    'Sell',
    'Swap',
    'Deposit',
    'Withdrawal',
    'Transfer',
    'Market',
    'No rate',
    'Cash',
    'entries',
    'receipt',
    'n/a',
    'Kursliste,',
    'the',
    'and',
    'of',
    'to',
    'from',
    'for',
    'with',
    'at',
    'by',
    'on',
    'is',
    'are',
    'per unit',
  ];

function expectGerman(pdf: Buffer): void {
  const text = pdfText(pdf);
  const words = new Set(text.split(/[^A-Za-zÀ-ÿ/]+/));
  for (const word of ENGLISH) {
    if (word.includes(' ') || /[^A-Za-z]/.test(word)) expect(text.toLowerCase(), word).not.toContain(word.toLowerCase());
    else expect(words.has(word) || words.has(word.toLowerCase()) || words.has(word[0]!.toUpperCase() + word.slice(1)), word).toBe(false);
  }
  const raw = pdf.toString('latin1').toLowerCase();
  expect(raw).not.toContain('wealthview');
  expect(raw).not.toContain(Buffer.from('WealthView', 'utf16le').swap16().toString('hex'));
}

describe('the Swiss tax year', () => {
  it('runs from 1.1. 00:00 to 31.12. 24:00 Swiss time', () => {
    expect(new Date(taxYearBounds(2025).start).toISOString()).toBe('2024-12-31T23:00:00.000Z');
    expect(new Date(taxYearBounds(2025).end).toISOString()).toBe('2025-12-31T23:00:00.000Z');
    // Summer time is UTC+2.
    expect(new Date(swissMidnight('2025-07-01')).toISOString()).toBe('2025-06-30T22:00:00.000Z');
    expect(swissTime('2025-12-31T23:30:00.000Z')).toEqual({ date: '01.01.2026', time: '00:30', month: '2026-01' });
    expect(swissTime('2025-06-30T22:15:00.000Z')).toEqual({ date: '01.07.2025', time: '00:15', month: '2025-07' });
  });
});

describe('tax report at the year bounds (Swiss time)', () => {
  const db = yearEndDb();
  const now = new Date(`${YEAR_END_TODAY}T12:00:00Z`);
  const report = buildTaxReport(db, 2025, now, null);

  it('lists exactly the entries from 1.1. 00:00 to 31.12. 23:59:59 Swiss time', () => {
    expect(externalIds(db, report, 'Kraken')).toEqual(['reward-first', 'buy2-btc', 'buy2-chf', 'send', 'reward-last']);
    // The wallet received at 00:30 on 1.1.2026: nothing in 2025.
    expect(externalIds(db, report, 'OneKey')).toEqual([]);
    expect(report.totals.entryCount).toBe(5);
    const before = buildTaxReport(db, 2024, now, null);
    expect(externalIds(db, before, 'Kraken')).toEqual(['deposit', 'buy-btc', 'buy-chf', 'buy-fee']);
    expect(before.totals.incomeChf).toBe(0);
  });

  it('counts the income of the year only, at its value when received', () => {
    const income = report.providers.find((item) => item.name === 'Kraken')!.income;
    expect(income.map((line) => line.quantity)).toEqual(['0.001', '0.002']);
    // The first reward is on UTC day 31.12.2024 (price 50'000), the last on 31.12.2025 (60'000).
    expect(income.map((line) => line.valueChf)).toEqual([50, 120]);
    expect(report.totals.incomeChf).toBe(170);
  });

  it('holds the balances at 31.12. 24:00 Swiss time, the coins on their way in transit', () => {
    expect(holdings(report, 'Kraken')).toEqual({ BTC: '0.133', CHF: '2490' });
    expect(holdings(report, 'OneKey')).toEqual({});
    expect(holdings(report, 'Unterwegs zwischen eigenen Konten')).toEqual({ BTC: '0.02' });
    // The app's own UTC day 31.12. already has the later rewards and the arrival: the difference is exactly them.
    const utc = readPositions(db, 'CHF').filter((row) => row.day === '2025-12-31' && row.assetId === 'BTC');
    expect(utc.map((row) => row.quantity).sort()).toEqual(['0.02', '0.14']);
    expect(report.totals.wealthChf).toBeCloseTo((0.133 + 0.02) * 60_000 + 2490, 6);
  });

  it('shows the transfer as a transfer to the other provider', () => {
    const send = report.providers[0]!.entries.find((entry) => entry.quantity === '-0.02')!;
    expect(send).toMatchObject({ kind: 'transfer_out', counterpart: 'OneKey' });
  });

  it('writes one CSV line per entry and a PDF with the transit position', async () => {
    const rows = csvRows(taxCsv(report));
    expect(rows).toHaveLength(1 + 5);
    expect(rows[1]!.slice(0, 9)).toEqual(['01.01.2025 00:00', 'Kraken', 'Kraken Spot', 'Ertrag', 'BTC', '0.001', '50000.00', '50.00', '']);
    expect(rows.map((row) => row[3])).toEqual(['Art', 'Ertrag', 'Kauf', 'Kauf', 'Übertrag zwischen eigenen Konten', 'Ertrag']);
    const text = pdfText(await renderTaxPdf(report, nobody));
    expect(text).toContain('Unterwegs zwischen eigenen Konten');
    expectGerman(await renderTaxPdf(report, nobody));
  });
});

describe('futures', () => {
  it('names what a contract made a gain, and no income', () => {
    const db = yearEndDb();
    const before = buildTaxReport(db, 2025, new Date(`${YEAR_END_TODAY}T12:00:00Z`), null).totals.incomeChf;
    const { id } = upsertAccount(db, 'kraken', { externalId: 'futures', name: 'Futures', type: 'exchange', chain: null, historyComplete: true });
    upsertEntries(db, id, [{ accountExternalId: 'futures', externalId: 'gain', time: '2025-08-01T10:00:00.000Z', groupId: 'gain', kind: 'income', asset: 'CHF', amount: '70', raw: null }]);
    recomputeAll(db, YEAR_END_TODAY);
    const report = buildTaxReport(db, 2025, new Date(`${YEAR_END_TODAY}T12:00:00Z`), null);
    expect(report.totals.incomeChf).toBe(before);
    const lines = activityByMonth(report.providers.find((item) => item.name === 'Kraken')!.entries).flatMap((month) => month.lines);
    expect(lines.filter((line) => line.account === 'Futures').map((line) => [line.label, line.valueChf])).toEqual([['Gewinn Terminkontrakt', 70]]);
  });
});

describe('trade values and holdings without a rate', () => {
  // The year-end database plus a swap of 0.01 BTC (CHF 600) for an unpriced token MOON that the user hid, and a manual
  // value of CHF 2400 on the buy of June (the market says 2500).
  const db = yearEndDb();
  const spot = (db.prepare("SELECT id FROM account WHERE source_id = 'kraken'").get() as { id: string }).id;
  insertMissingAssets(db, [{ id: 'MOON', symbol: 'MOON', name: 'Moon', kind: 'crypto', decimals: 8 }]);
  setAssetSettings(db, 'MOON', { hidden: true });
  const leg = (externalId: string, asset: string, amount: string): RawEntry => ({
    accountExternalId: 'x',
    externalId,
    time: '2025-08-01T10:00:00.000Z',
    groupId: 'swap',
    kind: 'trade',
    asset,
    amount,
    raw: null,
  });
  upsertEntries(db, spot, [leg('swap-btc', 'BTC', '-0.01'), leg('swap-moon', 'MOON', '1000')]);
  const entryId = (externalId: string) => (db.prepare('SELECT id FROM entry WHERE external_id = ?').get(externalId) as { id: string }).id;
  setOverride(db, { entryId: entryId('buy2-chf'), kindOverride: null, chfValueOverride: 2400, ignored: false });
  // A buy of 0.02 BTC (market CHF 1200) whose CHF leg the user ignored, with a manual value of CHF 1300 on the BTC leg.
  const lone = (externalId: string, asset: string, amount: string) => ({ ...leg(externalId, asset, amount), time: '2025-09-01T10:00:00.000Z', groupId: 'lone' });
  upsertEntries(db, spot, [lone('lone-chf', 'CHF', '-1500'), lone('lone-btc', 'BTC', '0.02')]);
  setOverride(db, { entryId: entryId('lone-chf'), kindOverride: null, chfValueOverride: null, ignored: true });
  setOverride(db, { entryId: entryId('lone-btc'), kindOverride: null, chfValueOverride: 1300, ignored: false });
  // DUST arrives without any price and without a known cost; the last reward of the year has a manual value of CHF 150
  // (the market says 120).
  insertMissingAssets(db, [{ id: 'DUST', symbol: 'DUST', name: 'Dust', kind: 'crypto', decimals: 8 }]);
  upsertEntries(db, spot, [{ ...leg('dust', 'DUST', '10'), kind: 'deposit', groupId: 'dust' }]);
  // OLD was last traded in March: its last close is far from the year end.
  insertMissingAssets(db, [{ id: 'OLD', symbol: 'OLD', name: 'Old', kind: 'crypto', decimals: 8 }]);
  upsertEntries(db, spot, [{ ...leg('old', 'OLD', '100'), kind: 'deposit', groupId: 'old' }]);
  upsertDailyPrices(db, [{ assetId: 'OLD', day: '2025-03-01', chf: 2, provider: 'binance-usd' }]);
  setOverride(db, { entryId: entryId('reward-last'), kindOverride: null, chfValueOverride: 150, ignored: false });
  recomputeAll(db, YEAR_END_TODAY);
  const report = buildTaxReport(db, 2025, new Date(`${YEAR_END_TODAY}T12:00:00Z`), null);
  const kraken = report.providers.find((item) => item.name === 'Kraken')!;

  it("takes the app's value of each trade: the priced side of a swap and a manual value", () => {
    const lines = activityByMonth(kraken.entries).flatMap((month) => month.lines);
    expect(lines.filter((line) => line.counter).map((line) => [line.label, line.symbol, line.valueChf])).toEqual([
      ['Kauf', 'BTC', 2400],
      ['Tausch', 'MOON', 600],
    ]);
  });

  it('gives a trade leg alone its manual value, as the Trades page does', () => {
    const lines = activityByMonth(kraken.entries).flatMap((month) => month.lines);
    expect(lines.filter((line) => line.kind === 'trade').map((line) => [line.label, line.symbol, line.quantity, line.valueChf])).toEqual([['Handel (Gegenseite fehlt)', 'BTC', '0.02', 1300]]);
  });

  it('values a holding without any rate with its purchase price, also when hidden, and names it in the open points', async () => {
    // MOON was bought with 0.01 BTC worth CHF 600.
    expect(kraken.holdings.find((line) => line.symbol === 'MOON')).toMatchObject({ quantity: '1000', unitChf: 0.6, valueChf: 600, rateSource: 'cost' });
    expect(report.kursliste.missing.map((item) => item.symbol)).toContain('MOON');
    expect(report.openPoints).toContain('MOON: kein Kurs per 31.12. (nicht in der Kursliste, kein Marktkurs). Bewertet mit dem durchschnittlichen Kaufpreis der erfassten Zugänge (Zugänge ohne Wert zählen 0); ohne bekannten Kaufpreis fehlt der Steuerwert im Total.');
    const text = pdfText(await renderTaxPdf(report, nobody));
    expect(text).toContain(["Moon (MOON)", "1'000", '0.60', '600.00', 'Kaufpreis'].join('\n'));
    expect(text).toContain('Bewertung mit dem Kaufpreis');
    // A holding without a rate and without a known cost has no value (never "Kaufpreis 0.00").
    expect(kraken.holdings.find((line) => line.symbol === 'DUST')).toMatchObject({ quantity: '10', valueChf: null, rateSource: 'none' });
    expect(text).toContain(['Dust (DUST)', '10', 'kein Kurs', 'kein Kurs'].join('\n'));
    expect(text).toContain('Positionen ohne Kurs');
    expectGerman(await renderTaxPdf(report, nobody));
  });

  it('dates a market price that is not the close of 31.12. and names it in the open points', async () => {
    expect(kraken.holdings.find((line) => line.symbol === 'OLD')).toMatchObject({ valueChf: 200, rateSource: 'app', market: { source: 'Binance', day: '2025-03-01' } });
    expect(report.openPoints).toContain('OLD: der letzte Marktkurs ist vom 01.03.2025, nicht vom 31.12.');
    const text = pdfText(await renderTaxPdf(report, nobody));
    expect(text).toContain(['Old (OLD)', '100', '2.00', '200.00', 'Marktkurs 01.03.2025'].join('\n'));
    expect(text).toContain('OLD, Tagesschlusskurs vom 01.03.2025 (UTC), Quelle: Binance');
  });

  it('values a coin without rate held in several accounts with their purchase prices, in any order', () => {
    const line = (id: string, cost: number, rateSource: 'cost' | 'none') => ({
      assetId: 'X', symbol: 'X', name: 'X', fiat: false, quantity: '5', valor: null, costChf: cost, rateSource,
      unitChf: cost > 0 ? cost / 5 : null, valueChf: cost > 0 ? cost : null, market: null, account: id,
    });
    for (const lines of [[line('a', 0, 'none'), line('b', 500, 'cost')], [line('b', 500, 'cost'), line('a', 0, 'none')]]) {
      expect(mergeHoldings(lines)).toMatchObject([{ quantity: '10', rateSource: 'cost', valueChf: 500, unitChf: 50 }]);
    }
    expect(mergeHoldings([line('a', 0, 'none'), line('c', 0, 'none')])).toMatchObject([{ quantity: '10', rateSource: 'none', valueChf: null }]);
  });
});

describe('tax report of the demo data', async () => {
  const db = memoryDb();
  await seedDemo(db);
  recomputeAll(db, DEMO_NOW.slice(0, 10));

  for (const year of [2024, 2025]) {
    it(`matches the app's own figures of ${year}`, () => {
      const report = buildTaxReport(db, year, new Date(DEMO_NOW), readKursliste(db, year));
      const { start, end } = taxYearBounds(year);
      // Precondition: no entry in the hour between the Swiss and the UTC year bounds, so the app's UTC days compare 1:1.
      const between = db
        .prepare('SELECT COUNT(*) AS n FROM entry WHERE (time >= ? AND time < ?) OR (time >= ? AND time < ?)')
        .get(new Date(start).toISOString(), `${year}-01-01T00:00:00.000Z`, new Date(end).toISOString(), `${year + 1}-01-01T00:00:00.000Z`) as { n: number };
      expect(between.n).toBe(0);

      // Holdings at 31.12. = the app's quantities of that day, per provider and asset.
      const accounts = db.prepare('SELECT id, source_id AS sourceId FROM account').all() as { id: string; sourceId: string }[];
      const app = new Map<string, Big>();
      for (const row of readPositions(db, 'CHF').filter((item) => item.day === `${year}-12-31`)) {
        const key = `${accounts.find((account) => account.id === row.accountId)!.sourceId}|${row.assetId}`;
        app.set(key, (app.get(key) ?? new Big(0)).plus(row.quantity));
      }
      const own = new Map(report.providers.flatMap((provider) => provider.holdings.map((line) => [`${provider.id}|${line.assetId}`, new Big(line.quantity)] as const)));
      expect([...own.keys()].sort()).toEqual([...app.keys()].sort());
      for (const [key, value] of own) expect(value.eq(app.get(key)!), key).toBe(true);

      // Income = the app's income flows of the year.
      const flows = readFlows(db, 'CHF').filter((flow) => flow.day.startsWith(`${year}-`) && flow.kind === 'income');
      // (each receipt to the cent, as printed).
      expect(report.totals.incomeChf).toBe(printedSum(flows.map((flow) => flow.value)));
      expect(report.providers.flatMap((provider) => provider.income).length).toBe(flows.length);

      // Entries per provider = the database.
      for (const provider of report.providers.filter((item) => item.id !== 'transit')) {
        const counted = db
          .prepare('SELECT COUNT(*) AS n FROM entry JOIN account ON account.id = entry.account_id WHERE account.source_id = ? AND entry.time >= ? AND entry.time < ?')
          .get(provider.id, new Date(start).toISOString(), new Date(end).toISOString()) as { n: number };
        expect(provider.totals.entryCount, provider.name).toBe(counted.n);
      }
      expect(report.totals.entryCount).toBeGreaterThan(50);
      // Totals are the sums of their lines; the CSV has every entry once.
      expect(report.totals.wealthChf).toBe(printedSum(report.providers.flatMap((p) => p.holdings).map((line) => line.valueChf)));
      expect(taxCsv(report).trim().split('\n')).toHaveLength(1 + report.totals.entryCount);
    });
  }

  it('values the demo holdings with the Kursliste, ARB with the market price', () => {
    const report = buildTaxReport(db, 2025, new Date(DEMO_NOW), readKursliste(db, 2025));
    expect(report.kursliste.missing.map((item) => item.symbol)).toEqual(['ARB']);
    expect(report.kursliste.matched.map((item) => item.symbol).sort()).toEqual(['ADA', 'BTC', 'DOT', 'ETH', 'EUR', 'LINK', 'SOL', 'USD', 'USDC'].sort());
    expect(report.openPoints[0]).toMatch(/^ARB: Nicht in der Kursliste/);
  });

  it('renders the Steuerauszug in German, with the taxpayer and the totals for Formular 2', async () => {
    const report = buildTaxReport(db, 2025, new Date(DEMO_NOW), readKursliste(db, 2025));
    const pdf = await renderTaxPdf(report, person);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    const pages = pdf.toString('latin1').match(/\/Type \/Page\b/g)!.length;
    const text = pdfText(pdf);
    for (const expected of [
      'Steuerauszug 2025 – Kryptowährungen',
      'Steuerpflichtige Person',
      'Hans Muster',
      '8000 Zürich',
      '756.0000.0000.02',
      'Zusammenfassung',
      'Übertrag ins Wertschriften- und Guthabenverzeichnis (Formular 2)',
      'Vermögen per 31.12.2025',
      'Erträge 2025',
      'Erläuterungen',
      'Anhang: Transaktionen 2025',
      'Valoren-Nr.',
      'ESTV-Kursliste',
      'Marktkurs 31.12.',
      `Seite 1 von ${pages}`,
      `Seite ${pages} von ${pages}`,
      'Erstellt am 21.11.2026',
      chf(report.totals.wealthChf),
      chf(report.totals.incomeChf),
    ]) {
      expect(text, expected).toContain(expected);
    }
    // ARB is valued with the market price and says so on its row.
    expect(text).toMatch(/Arbitrum \(ARB\)\n250\n0\.2513\n62\.83\nMarktkurs 31\.12\./);
  });

  it('is written at once when somebody sent a coin with a name as long as a book', async () => {
    const db = yearEndDb();
    db.prepare("UPDATE asset SET name = ? WHERE id = 'BTC'").run('A'.repeat(20_000));
    const started = performance.now();
    const pdf = await renderTaxPdf(buildTaxReport(db, 2025, new Date(YEAR_END_TODAY), null), nobody);
    expect(pdfText(Buffer.from(pdf))).toContain('AAAA...');
    // It was over a minute.
    expect(performance.now() - started).toBeLessThan(5000);
  });

  it('leaves no English heading, label or app name in the Steuerauszug', async () => {
    expectGerman(await renderTaxPdf(buildTaxReport(db, 2025, new Date(DEMO_NOW), readKursliste(db, 2025)), nobody));
    expectGerman(await renderTaxPdf(buildTaxReport(db, 2025, new Date(DEMO_NOW), readKursliste(db, 2025)), person));
  });

  it('prints totals that are the sums of the rows above them, to the cent', () => {
    const report = buildTaxReport(db, 2025, new Date(DEMO_NOW), readKursliste(db, 2025));
    const printed = (text: string) => new Big(text.replace(/'/g, '') || 0);
    const add = (texts: string[]) => texts.reduce((total, text) => total.plus(printed(text)), new Big(0)).toFixed(2);
    for (const provider of report.providers) {
      expect(add(provider.holdings.map((line) => chf(line.valueChf))), provider.name).toBe(printed(chf(provider.totals.holdingsChf)).toFixed(2));
      const income = incomeRows(provider.income);
      for (const asset of income) expect(add(asset.rows.map((row) => chf(row.valueChf)))).toBe(printed(chf(asset.valueChf)).toFixed(2));
      expect(add(income.map((asset) => chf(asset.valueChf)))).toBe(printed(chf(provider.totals.incomeChf)).toFixed(2));
      const months = activityByMonth(provider.entries);
      for (const month of months) expect(add(month.lines.map((line) => chf(line.feeChf)))).toBe(printed(chf(month.feesChf)).toFixed(2));
    }
    expect(add(report.providers.map((item) => chf(item.totals.holdingsChf)))).toBe(printed(chf(report.totals.wealthChf)).toFixed(2));
    expect(add(report.providers.map((item) => chf(item.totals.incomeChf)))).toBe(printed(chf(report.totals.incomeChf)).toFixed(2));
  });

  it('quotes CSV cells with the separator and guards text that Excel would read as a formula', () => {
    expect(cell('a;b', true, ';')).toBe('"a;b"');
    expect(cell('a,b', true, ';')).toBe('a,b');
    expect(cell('=1+1', true, ';')).toBe("'=1+1");
    expect(cell('  =1+1', true, ';')).toBe("'  =1+1");
    expect(cell('\n=1+1', true, ';')).toBe(`"'\n'=1+1"`);
    expect(cell('-0.05', false, ';')).toBe('-0.05');
  });

  it('guards a formula behind a sign at which a spreadsheet with another separator splits the line', () => {
    expect(cell('Danke;=1+1')).toBe("Danke;'=1+1");
    expect(cell('Danke; "=1+1')).toBe(`"Danke; ""'=1+1"`);
    expect(cell('Danke\n=1+1')).toBe(`"Danke\n'=1+1"`);
    expect(cell('Danke,=1+1', true, ';')).toBe("Danke,'=1+1");
    // Its own separator is inside quotes, and what is no formula stays as it is.
    expect(cell('Danke,=1+1')).toBe('"Danke,=1+1"');
    expect(cell('Kauf A; B - C, 5')).toBe('"Kauf A; B - C, 5"');
    expect(cell('-5;-6', false)).toBe('-5;-6');
  });

  it('writes the CSV for Excel with Swiss settings: German headers, semicolons, CHF with two decimals', () => {
    const csv = taxCsv(buildTaxReport(db, 2025, new Date(DEMO_NOW), readKursliste(db, 2025)));
    expect(csv.startsWith('\uFEFFDatum;Anbieter;Konto;Art;Bezeichnung;Anzahl;Kurs CHF;Wert CHF;Gebühr CHF;')).toBe(true);
    expect(csv).not.toContain('WealthView');
    const rows = csvRows(csv);
    expect(rows[0]).toEqual(CSV_HEADER);
    for (const row of rows.slice(1)) {
      expect(row, row.join(';')).toHaveLength(CSV_HEADER.length);
      expect(row[0]).toMatch(/^\d\d\.\d\d\.2025 \d\d:\d\d$/);
      for (const money of [row[7]!, row[8]!]) expect(money).toMatch(/^(-?\d+\.\d\d)?$/);
    }
    expect(new Set(rows.slice(1).map((row) => row[3]))).toEqual(new Set(['Einzahlung', 'Kauf', 'Verkauf', 'Tausch', 'Ertrag', 'Gebühr', 'Auszahlung', 'Übertrag zwischen eigenen Konten']));
  });
});

describe('the CSV and the PDF count income alike', () => {
  it('writes the app value of an income entry (manual value first), as Bruttoertrag B does', () => {
    const db = yearEndDb();
    const id = (db.prepare("SELECT id FROM entry WHERE external_id = 'reward-last'").get() as { id: string }).id;
    setOverride(db, { entryId: id, kindOverride: null, chfValueOverride: 150, ignored: false });
    recomputeAll(db, YEAR_END_TODAY);
    const report = buildTaxReport(db, 2025, new Date(`${YEAR_END_TODAY}T12:00:00Z`), null);
    const income = report.providers[0]!.income.find((line) => line.entryId === id)!;
    expect(income.valueChf).toBe(150);
    const row = csvRows(taxCsv(report)).find((fields) => fields.at(-1) === id)!;
    expect(row.slice(5, 8)).toEqual(['0.002', '75000.00', '150.00']);
  });
});

describe('activity view', () => {
  const line = (id: string, time: string, kind: EntryLine['kind'], symbol: string, amount: string, value: number | null, groupId = id, extra: Partial<EntryLine> = {}): EntryLine => ({
    entryId: id,
    time,
    groupId,
    kind,
    ignored: false,
    accountName: 'Spot',
    assetId: symbol,
    symbol,
    fiat: symbol === 'CHF',
    quantity: amount,
    priceChf: null,
    valueChf: value,
    transactionValueChf: value === null ? null : Math.abs(value),
    feeChf: kind === 'fee' && value !== null ? Math.abs(value) : 0,
    counterpart: null,
    txHash: null,
    note: null,
    ...extra,
  });
  const buy = (day: number) => [
    line(`b${day}`, `2025-03-${String(day).padStart(2, '0')}T10:00:00Z`, 'trade', 'BTC', '0.001', 60, `g${day}`),
    line(`c${day}`, `2025-03-${String(day).padStart(2, '0')}T10:00:00Z`, 'trade', 'CHF', '-60', -60, `g${day}`),
    line(`f${day}`, `2025-03-${String(day).padStart(2, '0')}T10:00:00Z`, 'fee', 'CHF', '-0.5', -0.5, `g${day}`),
  ];

  it(`folds ${FOLD_FROM} or more alike buys of a month into one line, never transfers`, () => {
    const entries = [
      ...[3, 10, 17, 24].flatMap(buy),
      // 0.00001 BTC did not arrive: the engine books it as a network fee of this transfer.
      line('t1', '2025-03-20T10:00:00Z', 'transfer_out', 'BTC', '-0.002', -120, 't1', { counterpart: 'OneKey', feeChf: 0.6 }),
      line('w1', '2025-03-21T10:00:00Z', 'withdrawal', 'CHF', '-100', -100, 'w1'),
      line('w1f', '2025-03-21T10:00:00Z', 'fee', 'CHF', '-1', -1, 'w1'),
      line('x1', '2025-03-22T10:00:00Z', 'deposit', 'CHF', '5', 5, 'x1', { ignored: true }),
    ];
    const [march] = activityByMonth(entries);
    expect(march!.lines.map((item) => [item.date, item.label, item.symbol, item.quantity, item.valueChf, item.feeChf, item.detail])).toEqual([
      ['03.-24.03.2025', 'Kauf (4×)', 'BTC', '0.004', 240, 2, 'für 240 CHF'],
      ['20.03.2025', 'Übertrag zwischen eigenen Konten', 'BTC', '-0.002', 120, 0.6, 'an OneKey'],
      ['21.03.2025', 'Auszahlung', 'CHF', '-100', 100, 1, ''],
    ]);
    // The month totals are the sums of its lines (the ignored entry is not counted).
    expect(march).toMatchObject({ transactions: 6, feesChf: 3.6, boughtChf: 240, soldChf: 0 });
  });

  it('nets trade legs per asset and leaves out moves within one account that net to nothing', () => {
    const at = '2025-04-02T10:00:00Z';
    const [april] = activityByMonth([
      // A swap with a refund of part of what was given; the report gives every leg the trade's value.
      line('s1', at, 'trade', 'ETH', '-1', -2000, 's', { transactionValueChf: 1810 }),
      line('s2', at, 'trade', 'ETH', '0.1', 200, 's', { transactionValueChf: 1810 }),
      line('s3', at, 'trade', 'ARB', '5000', 1800, 's', { transactionValueChf: 1810 }),
      line('s4', at, 'trade', 'OP', '10', 10, 's', { transactionValueChf: 1810 }),
      // Kraken spot to earn: -x and +x of the same asset.
      line('e1', '2025-04-03T10:00:00Z', 'internal', 'ETH', '-0.5', -1000, 'e'),
      line('e2', '2025-04-03T10:00:00Z', 'internal', 'ETH', '0.5', 1000, 'e'),
    ]);
    expect(april!.lines.map((item) => [item.label, item.symbol, item.quantity, item.valueChf, item.detail])).toEqual([['Tausch', 'ARB', '5000', 1810, 'gegen 0.9 ETH, +10 OP']]);
    expect(april!.transactions).toBe(1);
  });


  it('puts a transaction in the Swiss month of its first entry and keeps known fees when another fee has no price', () => {
    const months = activityByMonth([
      // One internal move whose legs are on both sides of midnight at the end of April (Swiss time).
      line('m1', '2025-04-30T21:59:58Z', 'internal', 'ETH', '-1', -2000, 'm'),
      line('m2', '2025-04-30T22:00:01Z', 'internal', 'ETH', '1', 2000, 'm'),
      line('w', '2025-05-02T10:00:00Z', 'withdrawal', 'BTC', '-0.1', -6000, 'w'),
      line('wf1', '2025-05-02T10:00:00Z', 'fee', 'BTC', '-0.0001', -6, 'w'),
      line('wf2', '2025-05-02T10:00:00Z', 'fee', 'MOON', '-5', null, 'w', { feeChf: null }),
      line('f3', '2025-05-03T10:00:00Z', 'fee', 'MOON', '-5', null, 'f3', { feeChf: null }),
    ]);
    // The move within one account nets to nothing: April has no line and no block.
    expect(months.map((month) => [month.month, month.transactions])).toEqual([['2025-05', 2]]);
    // Both fees of the withdrawal are its fee (the unpriced one counts 0); a fee with no price alone stays unknown.
    expect(months[0]!.lines.map((item) => [item.label, item.feeChf])).toEqual([
      ['Auszahlung', 6],
      ['Gebühr', null],
    ]);
    expect(months[0]!.feesChf).toBe(6);
    // A transaction whose legs lie on both sides of a month end stays whole in its first month, with its fee: the
    // month totals are the sums of the rows printed under them, and the months add up to the year.
    const split = activityByMonth([
      line('n1', '2025-04-30T21:59:58Z', 'trade', 'ETH', '1', 2000, 'n'),
      line('n2', '2025-04-30T22:00:01Z', 'trade', 'CHF', '-2000', -2000, 'n'),
      line('n3', '2025-04-30T22:00:02Z', 'fee', 'CHF', '-2', -2, 'n'),
    ]);
    expect(split.map((month) => [month.month, month.transactions, month.lines.length, month.feesChf])).toEqual([['2025-04', 1, 1, 2]]);
  });

  it('keeps fewer alike lines one by one, and folds income per month', () => {
    expect(activityByMonth([3, 10, 17].flatMap(buy))[0]!.lines.map((item) => item.label)).toEqual(['Kauf', 'Kauf', 'Kauf']);
    const income = (day: number) => ({ entryId: `i${day}`, time: `2025-05-${String(day).padStart(2, '0')}T03:00:00Z`, assetId: 'ETH', symbol: 'ETH', name: 'Ethereum', quantity: '0.01', valueChf: 20 });
    const [eth] = incomeRows([1, 2, 3, 4, 5].map(income));
    expect(eth!.rows).toEqual([{ date: '01.-05.05.2025', quantity: '0.05', valueChf: 100, count: 5 }]);
    expect(incomeRows([1, 2].map(income))[0]!.rows.map((row) => row.date)).toEqual(['01.05.2025', '02.05.2025']);
    // A receipt without a value is never hidden in a folded row: the month stays one row per receipt.
    const mixed = incomeRows([1, 2, 3, 4, 5].map((day) => ({ ...income(day), valueChf: day === 3 ? null : 20 })));
    expect(mixed[0]!.rows).toHaveLength(5);
    expect(mixed[0]!.valueChf).toBe(80);
    // 30 small rewards of CHF 0.004 are one row of CHF 0.12, not 30 times 0.00.
    const small = incomeRows(Array.from({ length: 30 }, (_, index) => ({ ...income(1), entryId: `s${index}`, valueChf: 0.004 })));
    expect(small[0]!.rows.map((row) => [row.count, chf(row.valueChf)])).toEqual([[30, '0.12']]);
    expect(small[0]!.valueChf).toBe(0.12);
    // Added in decimals: 0.01 + 0.01 + 0.01 + 0.005 is 0.035 and prints 0.04.
    const cents = incomeRows([0.01, 0.01, 0.01, 0.005].map((value, index) => ({ ...income(1), entryId: `c${index}`, valueChf: value })));
    expect(chf(cents[0]!.rows[0]!.valueChf)).toBe('0.04');
    // A buy without a value is never folded with the known ones: their value stays in the month total.
    const buys = activityByMonth([3, 10, 17, 24].flatMap((day) => buy(day).map((entry) => (day === 24 && entry.kind === 'trade' ? { ...entry, transactionValueChf: null } : entry))));
    expect(buys[0]!.lines.map((line) => [line.label, line.valueChf])).toEqual([
      ['Kauf', 60],
      ['Kauf', 60],
      ['Kauf', 60],
      ['Kauf', null],
    ]);
    expect(buys[0]!.boughtChf).toBe(180);
    // Folded fees add in decimals too: 0.01 + 0.01 + 0.01 + 0.005 prints 0.04.
    const fees = { 3: 0.01, 10: 0.01, 17: 0.01, 24: 0.005 } as Record<number, number>;
    const smallFees = activityByMonth([3, 10, 17, 24].flatMap((day) => buy(day).map((entry) => (entry.kind === 'fee' ? { ...entry, feeChf: fees[day]! } : entry))));
    expect(smallFees[0]!.lines.map((line) => [line.label, chf(line.feeChf)])).toEqual([['Kauf (4×)', '0.04']]);
  });
});

describe('number formats', () => {
  it("writes CHF Swiss style 1'234.56 and quantities exactly", () => {
    expect(chf(1234.5)).toBe("1'234.50");
    expect(chf(-1234567.891)).toBe("-1'234'567.89");
    expect(chf(null)).toBe('');
    expect(quantity('14411.32428251')).toBe("14'411.32428251");
    expect(quantity('-0.000000015', true)).toBe('-0.000000015');
    expect(quantity('5', true)).toBe('+5');
    // Every stored decimal (wallets have 18).
    expect(quantity('0.000000000000000001')).toBe('0.000000000000000001');
  });
});

describe('price per unit', () => {
  it('never writes an exponent and keeps 4 significant digits below 1 CHF', () => {
    expect(unitPrice(1.234e-10, '1', null)).toBe('0.0000000001234');
    expect(unitPrice(0.00001234, '1', null)).toBe('0.00001234');
    expect(unitPrice(0.2513, '1', null)).toBe('0.2513');
    expect(unitPrice(0.5, '1', null)).toBe('0.50');
    expect(unitPrice(85645.14, '1', null)).toBe("85'645.14");
    expect(unitPrice(null, '1', null)).toBe('');
  });

  it('writes a Kursliste rate as published, the same on every row', () => {
    expect(exactPrice(2218.624)).toBe("2'218.624");
    expect(exactPrice(1)).toBe('1.00');
    expect(exactPrice(0.79225)).toBe('0.79225');
  });

  it('writes as many decimals as rate x quantity needs to give the value of the row, up to the rate itself', () => {
    // The ESTV rate of USD 0.79225: 0.7923 x 1000 would be 792.30 instead of 792.25.
    expect(unitPrice(0.79225, '1', null)).toBe('0.7923');
    expect(unitPrice(0.79225, '1000', null)).toBe('0.79225');
    expect(unitPrice(70000.123456, '0.5', null)).toBe("70'000.12");
    expect(unitPrice(70000.123456, '-200', null)).toBe("70'000.12346");
    expect(unitPrice(70000.123456, '1000000', null)).toBe("70'000.123456");
    for (const [rate, held] of [
      [0.79225, '1000'],
      [0.79225, '12345.67'],
      [70000.123456, '1000000'],
      [0.000012345678, '987654321'],
    ] as const) {
      expect(new Big(unitText(rate, held, null)).times(held).round(2).toFixed(2)).toBe(chf(rate * Number(held)).replace(/'/g, ''));
    }
  });

  it("follows the row's printed value, not the exact product of the rate", () => {
    // 100 USD at 0.79225 is 79.225: one rounding rule for the PDF and the CSV (decimal, half up) prints 79.23, although
    // the floating point product is 79.2249999... (toFixed would give 79.22); 0.7923 x 100 gives the same 79.23.
    expect(chf(0.79225 * 100)).toBe('79.23');
    expect(roundCents(2.675).toFixed(2)).toBe('2.68');
    expect(unitText(0.79225, '100', 0.79225 * 100)).toBe('0.7923');
    // A row printed as 79.22 (another source of the value) needs the full rate.
    expect(unitPrice(0.79225, '100', 79.22)).toBe('0.79225');
    // Where fewer decimals give the printed value, they are enough.
    for (const [rate, held] of [
      [0.79225, '1000'],
      [0.79225, '12345.67'],
      [70000.123456, '0.5'],
      [0.000012345678, '987654321'],
    ] as const) {
      const value = rate * Number(held);
      const printed = unitText(rate, held, value);
      expect(new Big(printed).times(held).round(2).toFixed(2)).toBe(roundCents(value).toFixed(2));
    }
  });

  it('writes the full rate in the CSV when the value needs it', () => {
    const report = buildTaxReport(yearEndDb(), 2025, new Date(`${YEAR_END_TODAY}T12:00:00Z`), {
      year: 2025,
      source: 'test',
      importedAt: '2026-01-10T00:00:00Z',
      coins: [],
      currencies: [],
      securities: {},
    });
    // A trade leg: the CSV shows its market value (another entry shows the app's value of it).
    const entry = { ...report.providers[0]!.entries.find((item) => item.kind === 'trade')!, priceChf: 0.79225, quantity: '1000', valueChf: 792.25 };
    const csv = taxCsv({ ...report, providers: [{ ...report.providers[0]!, entries: [entry] }] });
    expect(csv.split('\r\n')[1]).toContain(';1000;0.79225;');
  });
});

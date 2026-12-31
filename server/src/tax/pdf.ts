// The Steuerauszug (docs/TAX-EXPORT.md): a German tax statement for cryptocurrencies in the print layout of a Swiss
// bank's statement. A4, Helvetica, black and grey only, no branding: the taxpayer issues it about their own holdings.
// Page 1 holds the head, the summary and the totals for the form; then the holdings at 31.12., the income of the year,
// the notes and the transactions by month. Every total is the sum of the rows above it as printed (to the cent).
// Tables continue on the next page with their title and column titles repeated.
import type PDFDocument from 'pdfkit';
import { MANUAL_SOURCE_ID, TRANSIT_SOURCE_ID, type SourceKind, type TaxPerson } from '@wealthview/shared';
import { activityByMonth, incomeRows } from './activity';
import { chf, exactPrice, isPrintable, printedSum, quantity, unitPrice } from './format';
import { swissTime } from './year';
import type { HoldingLine, ProviderReport, RateSource, TaxReport } from './report';

const PAGE = { width: 595.28, height: 841.89 };
const LEFT = 56.7;
const RIGHT = PAGE.width - 56.7;
const WIDTH = RIGHT - LEFT;
/** More characters than fit into a line in the smallest font. */
const MOST_IN_LINE = 300;
const TOP = 84;
const BOTTOM = PAGE.height - 66;

const INK = '#000000';
const GREY = '#555555';
const RULE = '#9a9a9a';
const HAIR = '#d6d6d6';
const SHADE = '#f0f0f0';

type FontName = 'regular' | 'bold';
const FONTS: Record<FontName, string> = { regular: 'Helvetica', bold: 'Helvetica-Bold' };

const MONTHS = ['Januar', 'Februar', 'März', 'April', 'Mai', 'Juni', 'Juli', 'August', 'September', 'Oktober', 'November', 'Dezember'];
const monthName = (month: string) => `${MONTHS[Number(month.slice(5)) - 1]} ${month.slice(0, 4)}`;

/**
 * Text the standard fonts can print; any other character is written as its code ("U+5E01"), so a ticker in another
 * script stays identifiable (the taxpayer form refuses such characters).
 */
const printable = (text: string) =>
  [...text.normalize('NFC')].map((char) => (isPrintable(char) ? char : `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`)).join('');

const documentTitle = (year: number) => `Steuerauszug ${year} – Kryptowährungen`;
const yearEnd = (year: number) => `31.12.${year}`;
const dateText = (day: string) => `${day.slice(8, 10)}.${day.slice(5, 7)}.${day.slice(0, 4)}`;
const NO_RATE = 'kein Kurs';
const amount = (value: number | null) => (value === null ? NO_RATE : chf(value));
const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;

/** "Kraken, OneKey und Revolut X". */
const list = (items: string[]) => new Intl.ListFormat('de').format(items);

// ---- Tables ----

interface Column {
  /** Column title; "\n" splits it over two lines. */
  title: string;
  width: number;
  align?: 'left' | 'right';
}

interface Row {
  cells: string[];
  /** group: a title row (month, coin); subtotal: shaded; total: bold under a rule. */
  kind?: 'normal' | 'group' | 'subtotal' | 'total';
}

class Writer {
  readonly doc: PDFKit.PDFDocument;
  y = TOP;
  /** Where the contents go (page 1 after the summary, or the top of page 2 when page 1 is full). */
  contentsAt = { page: 1, y: 0 };
  /** Page of each contents entry. */
  readonly contents: { title: string; page: number }[] = [];
  private pages = 1;

  constructor(
    Document: typeof PDFDocument,
    readonly report: TaxReport,
    readonly person: TaxPerson,
  ) {
    this.doc = new Document({
      size: 'A4',
      margin: 0,
      bufferPages: true,
      info: {
        Title: documentTitle(report.year),
        Author: personName(person),
        Subject: `Vermögen per ${yearEnd(report.year)} und Erträge ${report.year}`,
        // A neutral document: no producing program named, created when the statement says.
        Producer: '',
        Creator: '',
        CreationDate: new Date(report.createdAt),
      },
      lang: 'de-CH',
    });
  }

  get page(): number {
    return this.pages;
  }

  font(name: FontName, size: number, color = INK): this {
    this.doc.font(FONTS[name]).fontSize(size).fillColor(color);
    return this;
  }

  newPage(): void {
    this.doc.addPage();
    this.pages++;
    this.y = TOP;
  }

  /** Starts a section on a new page, with its title, and lists it in the contents. */
  startSection(title: string): void {
    this.newPage();
    this.contents.push({ title, page: this.pages });
    this.heading(title);
  }

  /** Makes sure `height` fits on the page; else continues on a new one. Returns true when a page was added. */
  ensure(height: number): boolean {
    if (this.y + height <= BOTTOM) return false;
    this.newPage();
    return true;
  }

  /** One line of text, never wrapped; `width` and `align` place it in a box of that width. */
  text(text: string, x: number, y: number, options: { width?: number; align?: 'left' | 'right' } = {}): void {
    const clean = printable(text);
    let left = x;
    if (options.width !== undefined && options.align === 'right') left = x + options.width - this.doc.widthOfString(clean);
    this.doc.text(clean, left, y, { lineBreak: false });
  }

  width(text: string): number {
    return this.doc.widthOfString(printable(text));
  }

  /** Smaller font, down to `smallest`, until the text fits `width`; cut with an ellipsis only below that. */
  shrink(text: string, width: number, size: number, smallest: number): string {
    const start = text.slice(0, MOST_IN_LINE);
    for (let next = size; next >= smallest && this.width(start) > width; next -= 0.5) this.doc.fontSize(next);
    return this.fit(text, width);
  }

  /** Text cut to fit `width` (with an ellipsis). */
  fit(text: string, width: number): string {
    // Never measured in full: anybody can send a coin with a name as long as a book.
    let cut = text.slice(0, MOST_IN_LINE);
    if (cut === text && this.width(text) <= width) return text;
    while (cut.length > 1 && this.width(`${cut}...`) > width) cut = cut.slice(0, -1);
    return `${cut.trimEnd()}...`;
  }

  paragraph(text: string, options: { size?: number; color?: string; gap?: number } = {}): void {
    this.font('regular', options.size ?? 9, options.color ?? INK);
    const clean = printable(text);
    const height = this.doc.heightOfString(clean, { width: WIDTH, lineGap: 2 });
    this.ensure(height);
    this.doc.text(clean, LEFT, this.y, { width: WIDTH, lineGap: 2 });
    this.y += height + (options.gap ?? 7);
  }

  heading(text: string): void {
    this.font('bold', 13);
    this.text(text, LEFT, this.y);
    this.y += 26;
  }

  /** A title above a table, with room for the start of the table on the same page. */
  subheading(text: string, note?: string): void {
    this.ensure(110);
    this.y += 4;
    this.font('bold', 10);
    this.text(text, LEFT, this.y);
    if (note) {
      const used = this.width(text);
      this.font('regular', 8.5, GREY);
      this.text(note, LEFT + used + 8, this.y + 1);
    }
    this.y += 17;
  }

  rule(color = HAIR, width = 0.5, y = this.y): void {
    this.doc.moveTo(LEFT, y).lineTo(RIGHT, y).lineWidth(width).strokeColor(color).stroke();
  }

  private headerRow(columns: Column[]): void {
    const lines = Math.max(...columns.map((column) => column.title.split('\n').length));
    this.font('bold', 7.5);
    let x = LEFT;
    for (const column of columns) {
      const parts = column.title.split('\n');
      // Titles sit on the bottom line, like a bank statement's.
      parts.forEach((part, index) => {
        this.text(this.fit(part, column.width - 6), x + 3, this.y + (lines - parts.length + index) * 9.5, { width: column.width - 6, align: column.align ?? 'left' });
      });
      x += column.width;
    }
    this.y += lines * 9.5 + 3;
    this.rule(INK, 0.7);
  }

  private groupRow(text: string): void {
    this.font('bold', 8);
    this.text(text, LEFT + 3, this.y + 8);
    this.y += 20;
    this.rule();
  }

  /**
   * A table. When it runs over the page end, it goes on with `title` and the current group marked "(Fortsetzung)" and
   * the column titles repeated. Without `titles` (a grand total under the tables above) no column titles are drawn.
   */
  table(columns: Column[], rows: Row[], options: { title?: string; titles?: boolean } = {}): void {
    const titles = options.titles ?? true;
    // The column titles never stand alone at the end of a page.
    this.ensure(titles ? 24 + 20 + 3 * 14 : 20);
    if (titles) this.headerRow(columns);
    let group = '';
    for (const row of rows) {
      const kind = row.kind ?? 'normal';
      const height = kind === 'group' ? 20 : kind === 'total' ? 18 : 14;
      // A group title never stands alone at the bottom of a page.
      if (this.ensure(kind === 'group' ? height + 28 : height) && titles) {
        if (options.title) {
          this.font('bold', 9);
          this.text(`${options.title} (Fortsetzung)`, LEFT, this.y);
          this.y += 15;
        }
        this.headerRow(columns);
        if (kind !== 'group' && group) this.groupRow(`${group} (Fortsetzung)`);
      }
      if (kind === 'group') {
        group = row.cells[0]!;
        this.groupRow(group);
        continue;
      }
      if (kind === 'total') this.rule(INK, 0.7, this.y + 1);
      if (kind === 'subtotal') this.doc.rect(LEFT, this.y, WIDTH, height).fill(SHADE);
      let x = LEFT;
      row.cells.forEach((value, index) => {
        const column = columns[index]!;
        // A left-aligned text may run on over the empty cells that follow it (month totals).
        let width = column.width;
        if (column.align !== 'right') for (let next = index + 1; next < row.cells.length && row.cells[next] === ''; next++) width += columns[next]!.width;
        this.drawCell(value, kind === 'normal' ? 'regular' : 'bold', x, { ...column, width }, kind === 'total' ? 5.5 : 4);
        x += column.width;
      });
      this.y += height;
      if (kind === 'normal') this.rule();
      if (kind === 'total') this.rule(INK, 0.7);
    }
    this.y += 12;
  }

  private drawCell(value: string, font: FontName, x: number, column: Column, top: number): void {
    const width = column.width - 6;
    this.font(font, 8);
    // A cell gets a smaller font before it is cut; a number (right-aligned) even smaller, so it is never cut.
    const text = this.shrink(value, width, 7.5, column.align === 'right' ? 4.5 : 6);
    this.text(text, x + 3, this.y + top, { width, align: column.align ?? 'left' });
  }

  /** Label and value rows (the head of page 1); an empty value is a line to write on. */
  facts(rows: [string, string][], x: number, labelWidth: number, valueWidth: number): void {
    for (const [label, value] of rows) {
      this.font('regular', 8, GREY);
      this.text(label, x, this.y);
      this.font('regular', 8.5);
      if (value) this.text(this.shrink(value, valueWidth, 8, 6), x + labelWidth, this.y - 0.5);
      else this.blank(x + labelWidth, this.y + 9, valueWidth);
      this.y += 14;
    }
  }

  /** A line to write on by hand. */
  blank(x: number, y: number, width: number): void {
    this.doc.moveTo(x, y).lineTo(x + width, y).lineWidth(0.5).strokeColor(RULE).stroke();
  }

  /** Running head (from page 2) and foot on every page; the contents. */
  finish(): void {
    const range = this.doc.bufferedPageRange();
    const total = range.count;
    const { report, person } = this;
    for (let index = 0; index < total; index++) {
      this.doc.switchToPage(range.start + index);
      if (index > 0) {
        this.font('bold', 8);
        this.text(documentTitle(report.year), LEFT, 40);
        this.font('regular', 8);
        this.text(this.shrink(personName(person), WIDTH / 2, 7.5, 6), LEFT, 40, { width: WIDTH, align: 'right' });
        this.font('regular', 7.5, GREY);
        this.text(`Steuerjahr ${report.year}, Stichtag ${yearEnd(report.year)}`, LEFT, 51);
        if (person.taxId) this.text(`${taxIdLabel(person)} ${person.taxId}`, LEFT, 51, { width: WIDTH, align: 'right' });
        this.rule(INK, 0.5, 63);
      }
      this.rule(RULE, 0.5, PAGE.height - 50);
      this.font('regular', 7.5, GREY);
      this.text(`Erstellt am ${dateOf(report.createdAt)}`, LEFT, PAGE.height - 42);
      this.text(`Seite ${index + 1} von ${total}`, LEFT, PAGE.height - 42, { width: WIDTH, align: 'right' });
    }
    this.doc.switchToPage(range.start + this.contentsAt.page - 1);
    this.drawContents();
  }

  private drawContents(): void {
    let y = this.contentsAt.y;
    this.font('bold', 10);
    this.text('Inhalt', LEFT, y);
    y += 17;
    for (const item of this.contents) {
      this.font('regular', 8.5);
      this.text(item.title, LEFT, y);
      this.text(`Seite ${item.page}`, LEFT, y, { width: WIDTH, align: 'right' });
      this.rule(HAIR, 0.5, y + 12);
      y += 16;
    }
  }
}

const personName = (person: TaxPerson) => [person.firstName, person.lastName].filter(Boolean).join(' ');
/** An AHV number starts with 756 (the Swiss country code); anything else is the canton's taxpayer number. */
const taxIdLabel = (person: TaxPerson) => (/^756/.test(person.taxId) ? 'AHV-Nr.' : person.taxId ? 'Steuer-Nr.' : 'AHV-Nr. / Steuer-Nr.');
const dateOf = (time: string) => swissTime(time).date;

/** Providers shown in the document: those with anything in the year, and coins in transit at its end. */
const shown = (report: TaxReport) => report.providers.filter((item) => item.holdings.length + item.income.length + item.entries.length > 0);
const real = (report: TaxReport) => report.providers.filter((item) => item.id !== TRANSIT_SOURCE_ID);

const PROVIDER_KIND: Record<SourceKind | 'transit', string> = {
  kraken: 'Handelsplattform',
  revolutx: 'Handelsplattform',
  onekey: 'Wallet',
  revolut: 'Bank',
  raiffeisen: 'Bank',
  finanzeninvest: 'Depot',
  transit: 'Übertrag am Stichtag',
};
/** The built-in source of manual entries (not a SourceKind). */
const MANUAL_KIND = 'Manuell erfasst';
const MANUAL_TEXT = 'Buchungen, die der Steuerpflichtige von Hand erfasst hat';
const providerKind = (provider: ProviderReport) => (provider.kind === MANUAL_SOURCE_ID ? MANUAL_KIND : (PROVIDER_KIND[provider.kind as SourceKind] ?? ''));

/** Income per asset of a provider (CHF), the sums of its printed rows. */
function incomeByAsset(provider: ProviderReport): Map<string, number | null> {
  return new Map(incomeRows(provider.income).map((asset) => [asset.assetId, asset.valueChf]));
}

/** "Bitcoin (BTC)", "Guthaben USD". */
const assetName = (line: { symbol: string; name: string; fiat: boolean }) =>
  line.fiat ? `Guthaben ${line.symbol}` : line.name && line.name !== line.symbol ? `${line.name} (${line.symbol})` : line.symbol;

const RATE_SOURCE: Record<RateSource, string> = { kursliste: 'ESTV-Kursliste', app: 'Marktkurs 31.12.', chf: '', cost: 'Kaufpreis', none: NO_RATE };

/** "Marktkurs 31.12.", or the day of the close when it is older (a coin without trading at the year end). */
function rateSourceText(line: HoldingLine, year: number): string {
  if (line.rateSource !== 'app' || !line.market || line.market.day === `${year}-12-31`) return RATE_SOURCE[line.rateSource];
  return `Marktkurs ${dateText(line.market.day)}`;
}

/** The rate as printed: a Kursliste rate as published (the same on every row), others with the decimals their row needs. */
function rateText(line: HoldingLine): string {
  if (line.unitChf === null) return '';
  return line.rateSource === 'kursliste' ? exactPrice(line.unitChf) : unitPrice(line.unitChf, line.quantity, line.valueChf);
}

// ---- Pages ----

function firstPage(w: Writer): void {
  const { report, person } = w;
  // Head: the taxpayer on the left (like the address of a letter), the statement's facts on the right.
  const factsX = LEFT + WIDTH - 220;
  const addressWidth = factsX - LEFT - 20;
  w.y = 56;
  w.font('regular', 8, GREY);
  w.text('Steuerpflichtige Person', LEFT, w.y);
  w.y += 15;
  for (const line of [personName(person), person.address, person.postcodeCity]) {
    w.font('regular', 10);
    if (line) w.text(w.shrink(line, addressWidth, 9.5, 7), LEFT, w.y);
    else w.blank(LEFT, w.y + 11, 200);
    w.y += 15;
  }
  const headEnd = w.y;
  w.y = 56;
  w.facts(
    [
      ['Steuerjahr', String(report.year)],
      ['Stichtag', yearEnd(report.year)],
      ['Steuerperiode', `01.01.${report.year} – ${yearEnd(report.year)}`],
      ['Erstellt am', dateOf(report.createdAt)],
      [taxIdLabel(person), person.taxId],
      ['Währung', 'CHF'],
    ],
    factsX,
    95,
    125,
  );
  w.y = Math.max(headEnd, w.y) + 34;

  w.font('bold', 17);
  w.text(documentTitle(report.year), LEFT, w.y);
  w.y += 25;
  w.font('regular', 9.5, GREY);
  w.text(w.shrink(`Vermögen per ${yearEnd(report.year)} und Erträge ${report.year} bei ${list(real(report).map((item) => item.name))}`, WIDTH, 9, 7), LEFT, w.y);
  w.y += 18;
  w.rule(INK, 0.7);
  w.y += 18;

  w.contents.push({ title: 'Zusammenfassung', page: 1 });
  w.subheading('Zusammenfassung');
  w.table(
    [
      { title: 'Depot / Wallet', width: 150 },
      { title: 'Art', width: 104 },
      { title: `Steuerwert\nper ${yearEnd(report.year)} CHF`, width: 84, align: 'right' },
      { title: 'Bruttoertrag A\nCHF', width: 72, align: 'right' },
      { title: 'Bruttoertrag B\nCHF', width: WIDTH - 410, align: 'right' },
    ],
    [
      ...shown(report).map((item) => ({ cells: [item.name, providerKind(item), chf(item.totals.holdingsChf), chf(0), chf(item.totals.incomeChf)] })),
      { kind: 'total' as const, cells: ['Total', '', chf(report.totals.wealthChf), chf(0), chf(report.totals.incomeChf)] },
    ],
    { title: 'Zusammenfassung' },
  );

  // The columns of the cantonal list of securities (docs/TAX-EXPORT.md).
  w.subheading('Übertrag ins Wertschriften- und Guthabenverzeichnis (Formular 2)');
  w.table(
    [
      { title: 'Spalte im Formular 2', width: 250 },
      { title: 'Eintrag', width: WIDTH - 250 - 90 },
      { title: 'Betrag CHF', width: 90, align: 'right' },
    ],
    [
      { cells: ['Bezeichnung der Vermögenswerte', `Kryptowährungen gemäss Steuerauszug ${report.year}`, ''] },
      { cells: [`Steuerwert am 31. Dezember ${report.year}, Total`, '', chf(report.totals.wealthChf)] },
      { cells: [`Bruttoertrag ${report.year}, A Werte mit Verrechnungssteuerabzug`, '', chf(0)] },
      { cells: [`Bruttoertrag ${report.year}, B Werte ohne Verrechnungssteuerabzug`, '', chf(report.totals.incomeChf)] },
    ],
  );
  w.paragraph(
    `Die Totale des Formulars 2 gehen in die Steuererklärung: Steuerwert auf Seite 4, Ziffer 30.1 «Wertschriften und Guthaben»; Bruttoertrag auf Seite 2, Ziffer 4.1 «aus Wertschriften und Guthaben». Die Erträge je Währung stehen im Abschnitt «Vermögen per ${yearEnd(report.year)}» in der Spalte Bruttoertrag B.`,
    { size: 8, color: GREY },
  );
  // The contents need their room; on a full page 1 they start page 2.
  w.ensure(30 + 5 * 16);
  w.contentsAt = { page: w.page, y: w.y + 8 };
}

function holdingsSection(w: Writer): void {
  const { report } = w;
  w.startSection(`Vermögen per ${yearEnd(report.year)}`);
  const columns: Column[] = [
    { title: 'Valoren-Nr.', width: 54 },
    { title: 'Bezeichnung', width: 98 },
    { title: 'Anzahl', width: 80, align: 'right' },
    { title: 'Steuerwert\npro Stück CHF', width: 60, align: 'right' },
    { title: 'Steuerwert\nTotal CHF', width: 62, align: 'right' },
    { title: 'Bruttoertrag B\nCHF', width: 58, align: 'right' },
    { title: 'Kursquelle', width: WIDTH - 412 },
  ];
  for (const provider of shown(report)) {
    if (provider.holdings.length === 0 && provider.income.length === 0) continue;
    w.subheading(provider.name, providerKind(provider));
    const income = incomeByAsset(provider);
    const held = provider.holdings.map((line) => line.assetId);
    const rows: Row[] = provider.holdings.map((line) => ({
      cells: [
        line.valor ?? '',
        assetName(line),
        quantity(line.quantity, false, line.fiat),
        rateText(line),
        amount(line.valueChf),
        income.has(line.assetId) ? amount(income.get(line.assetId)!) : '',
        rateSourceText(line, report.year),
      ],
    }));
    // Coins with income but sold or moved away before the year end: their income still belongs to this depot.
    for (const assetId of [...income.keys()].filter((id) => !held.includes(id))) {
      const line = provider.income.find((item) => item.assetId === assetId)!;
      rows.push({ cells: ['', assetName({ ...line, fiat: false }), '0', '', chf(0), amount(income.get(assetId)!), ''] });
    }
    rows.push({ kind: 'subtotal', cells: [`Total ${provider.name}`, '', '', '', chf(provider.totals.holdingsChf), provider.income.length > 0 ? chf(provider.totals.incomeChf) : '', ''] });
    w.table(columns, rows, { title: provider.name });
  }
  w.table(
    [{ title: '', width: columns.slice(0, 4).reduce((total, column) => total + column.width, 0) }, ...columns.slice(4)],
    [{ kind: 'total', cells: ['Total Steuerwert und Bruttoertrag B', chf(report.totals.wealthChf), chf(report.totals.incomeChf), ''] }],
    { titles: false },
  );
  const sources = new Set(report.providers.flatMap((item) => item.holdings).map((line) => line.rateSource));
  const legend = [`«ESTV-Kursliste» = Kurs der Kursliste ${report.year} der Eidgenössischen Steuerverwaltung per ${yearEnd(report.year)}`];
  if (sources.has('app')) legend.push(`«Marktkurs 31.12.» = Marktwert per ${yearEnd(report.year)} (bei einem älteren Kurs steht dessen Datum), Quelle in den Erläuterungen`);
  if (sources.has('cost')) legend.push('«Kaufpreis» = durchschnittlicher Kaufpreis in CHF, da kein Kurs ermittelbar');
  if (sources.has('none')) legend.push(`«${NO_RATE}» = weder Kurs noch Kaufpreis bekannt, nicht im Total`);
  w.paragraph(`Kursquelle: ${legend.join('; ')}. Valoren-Nr. gemäss ESTV-Kursliste.`, { size: 7.5, color: GREY });
}

function incomeSection(w: Writer): void {
  const { report } = w;
  w.startSection(`Erträge ${report.year}`);
  const providers = real(report).filter((item) => item.income.length > 0);
  if (providers.length === 0) {
    w.paragraph(`Im Steuerjahr ${report.year} sind keine Erträge angefallen.`);
    return;
  }
  const columns: Column[] = [
    { title: 'Datum', width: 78 },
    { title: 'Art', width: 150 },
    { title: 'Anzahl', width: 96, align: 'right' },
    { title: 'Kurs CHF', width: 70, align: 'right' },
    { title: 'Bruttoertrag B\nCHF', width: WIDTH - 394, align: 'right' },
  ];
  for (const provider of providers) {
    w.subheading(provider.name, providerKind(provider));
    const rows: Row[] = [];
    for (const asset of incomeRows(provider.income)) {
      rows.push({ kind: 'group', cells: [assetName({ ...asset, fiat: false })] });
      for (const row of asset.rows) {
        rows.push({
          cells: [
            row.date,
            row.count > 1 ? `Ertrag (${row.count} Zuflüsse)` : 'Ertrag',
            quantity(row.quantity),
            row.count === 1 && row.valueChf !== null ? unitPrice(row.valueChf / Number(row.quantity), row.quantity, row.valueChf) : '',
            amount(row.valueChf),
          ],
        });
      }
      rows.push({ kind: 'subtotal', cells: [`Total ${asset.symbol}`, '', quantity(asset.quantity), '', amount(asset.valueChf)] });
    }
    rows.push({ kind: 'total', cells: [`Total ${provider.name}`, '', '', '', chf(provider.totals.incomeChf)] });
    w.table(columns, rows, { title: provider.name });
  }
  w.table(
    [
      { title: '', width: 394 },
      { title: '', width: WIDTH - 394, align: 'right' },
    ],
    [{ kind: 'total', cells: [`Total Bruttoertrag B ${report.year}`, chf(report.totals.incomeChf)] }],
    { titles: false },
  );
  w.paragraph('Bewertet mit dem Kurs in CHF im Zeitpunkt des Zuflusses. Ohne Abzug der eidgenössischen Verrechnungssteuer.', { size: 7.5, color: GREY });
}

const SOURCE_TEXT: Record<SourceKind, string> = {
  kraken: 'Kontobewegungen und Abschlüsse, über die Programmierschnittstelle (API) des Anbieters bezogen',
  revolutx: 'Abschlüsse und Kontobewegungen, über die Programmierschnittstelle (API) des Anbieters bezogen',
  onekey: 'Transaktionen der Blockchains zu den Adressen der Wallet (öffentliche Blockchain-Daten)',
  revolut: 'Kontobewegungen der Bank',
  raiffeisen: 'Kontobewegungen der Bank',
  finanzeninvest: 'Bestand des Depots',
};

function notesSection(w: Writer): void {
  const { report } = w;
  const end = yearEnd(report.year);
  w.startSection('Erläuterungen');
  const holdings = report.providers.flatMap((item) => item.holdings);
  const unique = (lines: HoldingLine[]) => [...new Map(lines.map((line) => [line.assetId, line])).values()];
  const market = unique(holdings.filter((line) => line.rateSource === 'app'));
  const cost = unique(holdings.filter((line) => line.rateSource === 'cost'));
  const none = unique(holdings.filter((line) => line.rateSource === 'none'));
  // A currency's stored rate is the reference rate of the ECB; a coin's is a daily close.
  const marketText = (line: HoldingLine) =>
    line.market
      ? `${line.symbol}, ${line.fiat ? 'Referenzkurs' : 'Tagesschlusskurs'} vom ${dateText(line.market.day)}${line.fiat ? '' : ' (UTC)'}, Quelle: ${line.market.source}`
      : `${line.symbol}, Marktwert per ${end}`;
  const kursliste = report.kursliste.source
    ? `Die Steuerwerte entsprechen den Kursen der Kursliste ${report.year} der Eidgenössischen Steuerverwaltung (ESTV) per Stichtag ${end}, bezogen am ${dateOf(report.kursliste.importedAt!)}. Guthaben in Fremdwährungen sind zum Devisenkurs der ESTV-Kursliste per ${end} umgerechnet.`
    : `Die ESTV-Kursliste ${report.year} lag bei der Erstellung nicht vor. Die Steuerwerte entsprechen dem Marktkurs per ${end}.`;
  const sections: [string, string][] = [
    [
      'Gegenstand',
      `Dieser Steuerauszug weist die Kryptowährungen und Guthaben der steuerpflichtigen Person bei ${list(real(report).map((item) => item.name))} per Stichtag ${end} sowie die Erträge des Steuerjahres ${report.year} aus. Er dient als Beleg zum Wertschriften- und Guthabenverzeichnis. Er wurde von der steuerpflichtigen Person aus den Daten der Anbieter erstellt.`,
    ],
    ['Bewertung per Stichtag', kursliste],
  ];
  if (market.length > 0) {
    sections.push([
      'Bewertung mit dem Marktkurs',
      `Folgende Positionen haben keinen verwendbaren Kurs in der ESTV-Kursliste. Sie sind mit dem Marktwert per ${end} bewertet, in CHF umgerechnet (Spalte Kursquelle «Marktkurs 31.12.»): ${market.map(marketText).join('; ')}.`,
    ]);
  }
  if (cost.length > 0) {
    sections.push([
      'Bewertung mit dem Kaufpreis',
      `Für ${list(cost.map((line) => line.symbol))} ist weder ein Kurs der ESTV-Kursliste noch ein Marktkurs per ${end} ermittelbar. Diese Positionen sind zum Kaufpreis in CHF aufgeführt (Spalte Kursquelle «Kaufpreis»): durchschnittlicher Einstandswert der erfassten Zugänge; Zugänge ohne bekannten Wert zählen dabei mit 0.`,
    ]);
  }
  if (none.length > 0) {
    sections.push([
      'Positionen ohne Kurs',
      `Für ${list(none.map((line) => line.symbol))} ist weder ein Kurs per ${end} noch ein Kaufpreis bekannt. Diese Positionen sind ohne Steuerwert aufgeführt («${NO_RATE}») und im Total nicht enthalten.`,
    ]);
  }
  sections.push(
    [
      'Erträge',
      'Erträge aus Staking und übrige Erträge sind mit dem Kurs in CHF im Zeitpunkt des Zuflusses bewertet. Sie unterliegen nicht der eidgenössischen Verrechnungssteuer und sind je Währung als Bruttoertrag B ausgewiesen. Bruttoerträge A (mit Verrechnungssteuerabzug) fallen nicht an.',
    ],
    [
      'Kapitalgewinne',
      'Kapitalgewinne aus der Veräusserung von beweglichem Privatvermögen sind steuerfrei, Verluste nicht abziehbar (Art. 16 Abs. 3 DBG, Art. 7 Abs. 4 lit. b StHG). Gewinne und Verluste aus Käufen und Verkäufen sind deshalb nicht ausgewiesen; die Transaktionen des Jahres stehen im Anhang.',
    ],
    [
      'Rundung',
      'Beträge in CHF sind je gedruckte Zeile auf den Rappen gerundet (eine zusammengefasste Zeile einmal, nach dem Addieren); jedes Total ist die Summe der gerundeten Zeilen.',
    ],
    [
      'Zeitangaben',
      `Alle Daten und Zeiten in Schweizer Zeit (MEZ/MESZ). Das Steuerjahr umfasst die Zeit vom 01.01.${report.year} 00:00 bis ${end} 24:00 Uhr; die Bestände per Stichtag sind die Bestände am ${end} um 24:00 Uhr.`,
    ],
    ['Datenquellen', real(report).map((item) => `${item.name}: ${item.kind === MANUAL_SOURCE_ID ? MANUAL_TEXT : (SOURCE_TEXT[item.kind as SourceKind] ?? 'Transaktionsdaten des Anbieters')}.`).join(' ')],
  );
  if (report.providers.some((item) => item.entries.some((entry) => entry.note?.startsWith('Manuell erfasst')))) {
    sections.push([
      'Manuell erfasste Buchungen',
      'Buchungen mit dem Vermerk «Manuell erfasst» hat der Steuerpflichtige von Hand erfasst. In der CSV-Datei stehen sie mit diesem Vermerk.',
    ]);
  }
  if (report.providers.some((item) => item.id === TRANSIT_SOURCE_ID)) {
    sections.push([
      'Übertrag am Stichtag',
      `Kryptowährungen, die am ${end} zwischen zwei eigenen Konten unterwegs waren (abgesandt, aber erst nach dem Stichtag gutgeschrieben), sind als eigene Position «Unterwegs zwischen eigenen Konten» aufgeführt.`,
    ]);
  }
  sections.push([
    'Anhang und CSV-Datei',
    `Der Anhang zeigt die Transaktionen ${report.year} je Anbieter und Monat: Käufe, Verkäufe und Tausch je Transaktion mit ihrem Gegenwert und den Gebühren, vier und mehr gleichartige Transaktionen eines Monats zusammengefasst. Jede einzelne Buchung steht in der CSV-Datei «Transaktionen_Krypto_${report.year}.csv», dort jede Buchung einzeln auf den Rappen gerundet und ein Handel je Buchung zum Marktwert; Summen daraus können deshalb von den zusammengefassten Zeilen und vom Gegenwert eines Handels im Anhang um Rappen bzw. die Handelsmarge abweichen.`,
  ]);
  for (const [title, text] of sections) {
    w.ensure(50);
    w.font('bold', 9);
    w.text(title, LEFT, w.y);
    w.y += 13;
    w.paragraph(text, { gap: 12 });
  }
}

/** "von Kraken, Konto Bitcoin": the line's detail and its account, without the provider's name in front of account names. */
function withAccount(detail: string, account: string, providerName: string): string {
  const short = (text: string) => text.split(`${providerName} `).join('');
  return [short(detail), `Konto ${short(account)}`].filter(Boolean).join(', ');
}

function transactionsSection(w: Writer): void {
  const { report } = w;
  w.startSection(`Anhang: Transaktionen ${report.year}`);
  const columns: Column[] = [
    { title: 'Datum', width: 54 },
    { title: 'Art', width: 130 },
    { title: 'Währung', width: 40 },
    { title: 'Anzahl', width: 72, align: 'right' },
    { title: 'Gegenwert /\nKonto', width: 90 },
    { title: 'Wert\nCHF', width: 52, align: 'right' },
    { title: 'Gebühr\nCHF', width: WIDTH - 438, align: 'right' },
  ];
  for (const provider of real(report)) {
    const months = activityByMonth(provider.entries);
    if (months.length === 0) continue;
    // With several accounts (a wallet's chains), each line names its account.
    const accounts = provider.accounts.length > 1;
    w.subheading(provider.name, providerKind(provider));
    const rows: Row[] = [];
    for (const month of months) {
      rows.push({ kind: 'group', cells: [monthName(month.month)] });
      for (const line of month.lines) {
        rows.push({
          cells: [
            line.date,
            line.label,
            line.symbol,
            quantity(line.quantity, true, line.fiat),
            accounts ? withAccount(line.detail, line.account, provider.name) : line.detail,
            line.kind === 'fee' ? '' : amount(line.valueChf),
            line.feeChf === 0 ? '' : amount(line.feeChf),
          ],
        });
      }
      const parts = [count(month.transactions, 'Transaktion', 'Transaktionen')];
      if (month.boughtChf > 0) parts.push(`Käufe ${chf(month.boughtChf)}`);
      if (month.soldChf > 0) parts.push(`Verkäufe ${chf(month.soldChf)}`);
      rows.push({ kind: 'subtotal', cells: [`Total ${MONTHS[Number(month.month.slice(5)) - 1]}: ${parts.join(', ')}`, '', '', '', '', '', month.feesChf > 0 ? chf(month.feesChf) : ''] });
    }
    const transactions = months.reduce((total, month) => total + month.transactions, 0);
    rows.push({
      kind: 'total',
      cells: [`Total ${provider.name} ${report.year}: ${count(transactions, 'Transaktion', 'Transaktionen')}`, '', '', '', '', '', chf(printedSum(months.map((month) => month.feesChf)))],
    });
    w.table(columns, rows, { title: provider.name });
    const ignored = provider.entries.filter((entry) => entry.ignored).length;
    if (ignored > 0) w.paragraph(`${count(ignored, 'Buchung ist', 'Buchungen sind')} als nicht zu berücksichtigen markiert und hier nicht aufgeführt (CSV-Datei, Spalte «Berücksichtigt»: Nein).`, { size: 7.5, color: GREY });
  }
}

/** Renders the Steuerauszug as a PDF file. The PDF library is loaded on the first one, not at every server start. */
export async function renderTaxPdf(report: TaxReport, person: TaxPerson): Promise<Buffer> {
  const { default: Document } = await import('pdfkit');
  const w = new Writer(Document, report, person);
  const chunks: Buffer[] = [];
  w.doc.on('data', (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<Buffer>((resolve, reject) => {
    w.doc.on('end', () => resolve(Buffer.concat(chunks)));
    w.doc.on('error', reject);
  });
  firstPage(w);
  holdingsSection(w);
  incomeSection(w);
  notesSection(w);
  transactionsSection(w);
  w.finish();
  w.doc.end();
  return done;
}

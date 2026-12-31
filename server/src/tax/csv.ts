// The transactions of the tax year as CSV (docs/TAX-EXPORT.md): every entry, one per line, in German, for Excel with
// Swiss settings: semicolons, a byte order mark (UTF-8 umlauts), plain numbers with a point, CHF with two decimals,
// dates as TT.MM.JJJJ HH:MM in Swiss time.
import type { TaxBankList } from '@wealthview/shared';
import { cell } from '../api/routes/transactions';
import { KIND_LABELS, tradeKind } from './activity';
import { roundCents, unitText } from './format';
import type { EntryLine, TaxReport } from './report';
import { swissTime } from './year';

export const CSV_HEADER = [
  'Datum',
  'Anbieter',
  'Konto',
  'Art',
  'Bezeichnung',
  'Anzahl',
  'Kurs CHF',
  'Wert CHF',
  'Gebühr CHF',
  'Gegenkonto',
  'Berücksichtigt',
  'Transaktions-Hash',
  'Bemerkung',
  'Buchungs-ID',
];

const SEPARATOR = ';';
/** Byte order mark: Excel then reads the file as UTF-8 (umlauts). */
const BOM = String.fromCharCode(0xfeff);
const money = (value: number | null) => (value === null ? null : roundCents(value).toFixed(2));

/** German kind of every entry; a trade leg by its transaction (Kauf, Verkauf, Tausch), found once per group. */
function kindTexts(entries: EntryLine[]): Map<string, string> {
  // The counted legs of each transaction (an ignored leg is left out of the figures, so also of its kind).
  const groups = new Map<string, EntryLine[]>();
  for (const entry of entries.filter((item) => !item.ignored)) groups.set(entry.groupId, [...(groups.get(entry.groupId) ?? []), entry]);
  const trades = new Map([...groups].map(([groupId, legs]) => [groupId, KIND_LABELS[tradeKind(legs) ?? 'trade']]));
  return new Map(entries.map((entry) => [entry.entryId, entry.kind === 'trade' ? (trades.get(entry.groupId) ?? KIND_LABELS.trade) : KIND_LABELS[entry.kind]]));
}

/**
 * Value (signed like the quantity) and rate per unit of an entry, as the PDF counts it: a trade leg at its market value
 * (the PDF shows the whole trade's value on one line); any other entry at the app's value of it (manual or reported
 * value first, as the engine books income), the rate then being that value per unit.
 */
function entryValue(entry: EntryLine): { value: number | null; rate: number | null } {
  if (entry.kind === 'trade' || entry.kind === 'fee' || entry.transactionValueChf === null || Number(entry.quantity) === 0) return { value: entry.valueChf, rate: entry.priceChf };
  const sign = Number(entry.quantity) < 0 ? -1 : 1;
  return { value: sign * entry.transactionValueChf, rate: entry.transactionValueChf / Math.abs(Number(entry.quantity)) };
}

export function taxCsv(report: TaxReport): string {
  const field = (value: string | null, text = true) => cell(value, text, SEPARATOR);
  const lines = [CSV_HEADER.join(SEPARATOR)];
  for (const provider of report.providers) {
    const kinds = kindTexts(provider.entries);
    for (const entry of provider.entries) {
      const local = swissTime(entry.time);
      const fee = entry.kind === 'fee';
      const { value, rate } = entryValue(entry);
      lines.push(
        [
          field(`${local.date} ${local.time}`),
          field(provider.name),
          field(entry.accountName),
          field(kinds.get(entry.entryId)!),
          field(entry.symbol),
          field(entry.quantity, false),
          field(rate === null ? null : unitText(rate, entry.quantity, fee ? null : value), false),
          field(fee ? null : money(value), false),
          field(entry.feeChf === 0 ? null : money(entry.feeChf), false),
          field(entry.counterpart),
          field(entry.ignored ? 'Nein' : 'Ja'),
          field(entry.txHash),
          field(entry.note),
          field(entry.entryId),
        ].join(SEPARATOR),
      );
    }
  }
  return `${BOM}${lines.join('\r\n')}\r\n`;
}

/** The list "Fonds, Aktien und Konten" of the page, for the zip of the year. */
export function bankCsv({ securities, accounts }: TaxBankList): string {
  const text = (value: string | null) => cell(value, true, SEPARATOR);
  const number = (value: string | null) => cell(value, false, SEPARATOR);
  const lines = [
    ['Bezeichnung', 'ISIN', 'Konto oder Anbieter', 'Währung', 'Stück oder Saldo', 'Wert CHF', 'Steuerbarer Ertrag CHF', 'Ausbezahlt CHF', 'Prämie CHF', 'Verrechnungssteuer', 'Bemerkung'],
    ...securities.map((row) => [text(row.name), text(row.isin), text(row.accountName), '', number(row.units), number(money(row.value)), number(money(row.income)), number(money(row.received)), '', row.withheld ? 'Ja' : row.income === null ? 'Unbekannt' : 'Nein', row.estimated ? 'geschätzt' : row.source === 'market' ? 'Marktkurs' : 'Kursliste']),
    ...accounts.map((row) => [text(row.name), '', text(row.sourceName), text(row.currency), number(row.balance), number(money(row.value)), number(money(row.interest)), '', number(money(row.bonus)), '', row.estimated ? 'geschätzt' : '']),
  ];
  return `${BOM}${lines.map((line) => line.join(SEPARATOR)).join('\r\n')}\r\n`;
}

// The readable view of a provider's year for the tax PDF: one line per transaction (a trade with its fee is one line),
// grouped by month, with many alike lines of a month (e.g. a savings plan's small buys) folded into one. The full
// line-by-line list stays in the appendix and the CSV.
import Big from 'big.js';
import { sumQuantity } from '../api/routes/portfolio';
import { addTo, pushTo } from '../sync/maps';
import { printedSum, quantity } from './format';
import type { EntryLine, IncomeLine, LineKind } from './report';
import { swissTime } from './year';

/** Alike lines of one month are folded into one from this many on. */
export const FOLD_FROM = 4;

interface ActivityLine {
  /** Swiss local date "07.03.2025" or a span "03.-28.03.2025" for folded lines. */
  date: string;
  label: string;
  symbol: string;
  assetId: string;
  /** Signed quantity of `symbol`. */
  quantity: string;
  /** CHF value of the transaction (positive); null without a price. */
  valueChf: number | null;
  /** Fees paid with it (CHF, positive); null without a price; 0 when none. */
  feeChf: number | null;
  /** E.g. "für 500 EUR", "an OneKey". */
  detail: string;
  /** The other side of a trade (what was paid, got or swapped from). */
  counter: { word: 'für' | 'gegen'; quantity: string; symbol: string } | null;
  /** Lines folded into this one (1 = a single transaction). */
  count: number;
  kind: TransactionKind;
  /** Account of the entry (shown when a provider has several). */
  account: string;
  /** The asset is cash (quantities with 2 decimals). */
  fiat: boolean;
}

/** One month: its lines and their totals, each total the sum of the rows as printed (to the cent). */
interface MonthBlock {
  /** "2025-03". */
  month: string;
  lines: ActivityLine[];
  transactions: number;
  feesChf: number;
  boughtChf: number;
  soldChf: number;
}

/** A trade by what it exchanged (buy: fiat for a coin, sell: a coin for fiat, swap: coin for coin), else the entry's kind. */
type TransactionKind = 'buy' | 'sell' | 'swap' | LineKind;

/** German name of each kind (PDF and CSV). A trade entry alone is a trade whose other side is missing. */
export const KIND_LABELS: Record<TransactionKind, string> = {
  buy: 'Kauf',
  sell: 'Verkauf',
  swap: 'Tausch',
  deposit: 'Einzahlung',
  withdrawal: 'Auszahlung',
  transfer_in: 'Übertrag zwischen eigenen Konten',
  transfer_out: 'Übertrag zwischen eigenen Konten',
  income: 'Ertrag',
  futures_gain: 'Gewinn Terminkontrakt',
  fee: 'Gebühr',
  adjustment: 'Korrektur',
  internal: 'Interne Umbuchung',
  trade: 'Handel (Gegenseite fehlt)',
};

export const abs = (value: number | null) => (value === null ? null : Math.abs(value));
/** Sum in decimals (0.01 + 0.01 + 0.01 + 0.005 is 0.035, which prints 0.04); null when either is unknown. */
const addNullable = (a: number | null, b: number | null) => (a === null || b === null ? null : new Big(a).plus(b).toNumber());
/** Sum of known values in decimals: unknown ones (no price) count 0, like the totals; null only when every one is unknown. */
const knownFee = (values: (number | null)[]): number | null => {
  const fees = values.filter((value) => value !== 0);
  return fees.length > 0 && fees.every((value) => value === null) ? null : fees.reduce((total, value) => total.plus(value ?? 0), new Big(0)).toNumber();
};
/** Fees the engine booked for these entries. */
const feeOf = (entries: EntryLine[]) => knownFee(entries.map((entry) => entry.feeChf));

/** "1'000.49 EUR": an exact amount (without sign) for a detail text. */
const amountText = (value: string, symbol: string) => `${quantity(new Big(value).abs().toFixed())} ${symbol}`;

interface Move {
  leg: EntryLine;
  quantity: Big;
  valueChf: number | null;
}

/** Legs netted per asset, like the engine books a trade: a same-asset refund only reduces what moved. Zero nets drop. */
function netByAsset(legs: EntryLine[]): Move[] {
  const moves = new Map<string, Move>();
  for (const leg of legs) {
    const known = moves.get(leg.assetId);
    if (known) {
      known.quantity = known.quantity.plus(leg.quantity);
      known.valueChf = addNullable(known.valueChf, leg.valueChf);
    } else moves.set(leg.assetId, { leg, quantity: new Big(leg.quantity), valueChf: leg.valueChf });
  }
  return [...moves.values()].filter((move) => !move.quantity.eq(0));
}

/** The trade legs of one transaction netted per asset, split into what came in and what went out. */
function tradeSides(group: EntryLine[]) {
  const moves = netByAsset(group.filter((entry) => entry.kind === 'trade'));
  return { received: moves.filter((move) => move.quantity.gt(0)), given: moves.filter((move) => move.quantity.lt(0)) };
}

/** Buy, sell or swap for the legs of one transaction; null when one side is missing. */
export function tradeKind(group: EntryLine[]): 'buy' | 'sell' | 'swap' | null {
  return kindOfSides(tradeSides(group));
}

function kindOfSides({ received, given }: ReturnType<typeof tradeSides>): 'buy' | 'sell' | 'swap' | null {
  if (received.length === 0 || given.length === 0) return null;
  const fiatIn = received.every((move) => move.leg.fiat);
  const fiatOut = given.every((move) => move.leg.fiat);
  return fiatOut && !fiatIn ? 'buy' : fiatIn && !fiatOut ? 'sell' : 'swap';
}

/** One line per transaction of one entry group. */
function groupLines(group: EntryLine[]): Omit<ActivityLine, 'date'>[] {
  const trades = group.filter((entry) => entry.kind === 'trade');
  const fees = group.filter((entry) => entry.kind === 'fee');
  const sides = tradeSides(group);
  const { received, given } = sides;
  const type = kindOfSides(sides);
  const lines: Omit<ActivityLine, 'date'>[] = [];
  let rest = group;
  if (type) {
    const [main, ...moreMain] = type === 'sell' ? given : received;
    const [counter, ...moreCounter] = type === 'sell' ? received : given;
    // Rare multi-asset trades: the other assets follow in the detail text.
    const extra = [...moreMain, ...moreCounter].map((move) => `, ${move.quantity.gt(0) ? '+' : '-'}${amountText(move.quantity.toFixed(), move.leg.symbol)}`).join('');
    lines.push({
      label: KIND_LABELS[type],
      symbol: main!.leg.symbol,
      assetId: main!.leg.assetId,
      quantity: main!.quantity.toFixed(),
      // The app's value of the trade (manual value first), the same on every leg.
      valueChf: main!.leg.transactionValueChf,
      feeChf: feeOf([...trades, ...fees]),
      detail: extra,
      counter: { word: type === 'swap' ? 'gegen' : 'für', quantity: counter!.quantity.toFixed(), symbol: counter!.leg.symbol },
      count: 1,
      kind: type,
      account: main!.leg.accountName,
      fiat: main!.leg.fiat,
    });
    rest = group.filter((entry) => !trades.includes(entry) && !fees.includes(entry));
  }
  // Moves within one account (e.g. Kraken spot to earn and back) net to nothing and are left out; a residual stays.
  const internal = rest.filter((entry) => entry.kind === 'internal');
  for (const move of netByAsset(internal)) {
    lines.push({ ...single(move.leg, []), quantity: move.quantity.toFixed(), valueChf: abs(move.valueChf) });
  }
  rest = rest.filter((entry) => entry.kind !== 'internal');
  const others = rest.filter((entry) => entry.kind !== 'fee');
  // A fee next to exactly one other entry (a withdrawal fee) is that line's fee; otherwise fees stand alone.
  const attachFees = lines.length === 0 && others.length === 1;
  for (const entry of attachFees ? others : rest) lines.push(single(entry, attachFees ? rest.filter((item) => item.kind === 'fee') : []));
  return lines;
}

/** The line of one entry, with the fee entries that belong to it. */
function single(entry: EntryLine, fees: EntryLine[]): Omit<ActivityLine, 'date'> {
  const isFee = entry.kind === 'fee';
  return {
    label: KIND_LABELS[entry.kind],
    symbol: entry.symbol,
    assetId: entry.assetId,
    quantity: entry.quantity,
    // The app's value, also for a trade leg alone (the other side missing or ignored): as on the Trades page.
    valueChf: isFee ? 0 : entry.transactionValueChf,
    feeChf: feeOf([entry, ...fees]),
    detail: entry.kind === 'transfer_in' ? `von ${entry.counterpart ?? 'eigenem Konto'}` : entry.kind === 'transfer_out' ? `an ${entry.counterpart ?? 'eigenes Konto'}` : '',
    counter: null,
    count: 1,
    kind: entry.kind,
    account: entry.accountName,
    fiat: entry.fiat,
  };
}

const dayOf = (time: string) => swissTime(time).date;
/** "03.-28.03.2025", or one date when both are the same day. */
const span = (first: string, last: string) => (dayOf(first) === dayOf(last) ? dayOf(first) : `${dayOf(first).slice(0, 3)}-${dayOf(last)}`);

/**
 * Months of the provider's year (entries counted in the app, ignored ones left out), oldest first. A transaction is in
 * the month of its first entry; the month totals are sums of the month's printed lines.
 */
export function activityByMonth(entries: EntryLine[]): MonthBlock[] {
  const counted = entries.filter((entry) => !entry.ignored);
  const groups = new Map<string, EntryLine[]>();
  for (const entry of counted) pushTo(groups, entry.groupId, entry);
  const months = new Map<string, { time: string; line: Omit<ActivityLine, 'date'> }[]>();
  for (const group of groups.values()) {
    const time = group.map((entry) => entry.time).sort()[0]!;
    const month = swissTime(time).month;
    for (const line of groupLines(group)) pushTo(months, month, { time, line });
  }
  return [...months]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, items]) => {
      items.sort((a, b) => a.time.localeCompare(b.time));
      const lines = fold(items);
      const values = (kind: TransactionKind) => lines.filter((line) => line.kind === kind).map((line) => line.valueChf);
      return {
        month,
        lines,
        transactions: lines.reduce((total, line) => total + line.count, 0),
        feesChf: printedSum(lines.map((line) => line.feeChf)),
        boughtChf: printedSum(values('buy')),
        soldChf: printedSum(values('sell')),
      };
    });
}

/** Folds alike lines of a month (same label, asset and counter currency; never transfers) from FOLD_FROM on. */
function fold(items: { time: string; line: Omit<ActivityLine, 'date'> }[]): ActivityLine[] {
  const keyOf = (line: Omit<ActivityLine, 'date'>) =>
    // Transfers, trades with more assets (their detail lists them) and lines without a value stay one by one.
    line.kind === 'transfer_in' || line.kind === 'transfer_out' || (line.counter && line.detail) || line.valueChf === null ? null : `${line.kind}|${line.account}|${line.assetId}|${line.counter?.symbol ?? ''}`;
  const counts = new Map<string, number>();
  for (const { line } of items) {
    const key = keyOf(line);
    if (key) addTo(counts, key, 1);
  }
  const result: ActivityLine[] = [];
  const folded = new Map<string, { line: ActivityLine; first: string; last: string }>();
  for (const { time, line } of items) {
    const key = keyOf(line);
    if (!key || (counts.get(key) ?? 0) < FOLD_FROM) {
      result.push({ ...line, date: dayOf(time) });
      continue;
    }
    const known = folded.get(key);
    if (!known) {
      const first: ActivityLine = { ...line, date: '', counter: line.counter && { ...line.counter } };
      folded.set(key, { line: first, first: time, last: time });
      result.push(first);
      continue;
    }
    known.last = time;
    known.line.count += 1;
    known.line.quantity = new Big(known.line.quantity).plus(line.quantity).toFixed();
    known.line.valueChf = addNullable(known.line.valueChf, line.valueChf);
    known.line.feeChf = knownFee([known.line.feeChf, line.feeChf]);
    if (known.line.counter && line.counter) known.line.counter.quantity = new Big(known.line.counter.quantity).plus(line.counter.quantity).toFixed();
  }
  for (const { line, first, last } of folded.values()) {
    line.date = span(first, last);
    line.label = `${line.label} (${line.count}×)`;
  }
  for (const line of result) if (line.counter) line.detail = `${line.counter.word} ${amountText(line.counter.quantity, line.counter.symbol)}${line.detail}`;
  return result;
}

/** Sum of the printed values (each to the cent); null when none is known. */
function knownSum(values: (number | null)[]): number | null {
  return values.every((value) => value === null) ? null : printedSum(values);
}

interface IncomeRow {
  date: string;
  quantity: string;
  valueChf: number | null;
  /** Receipts this row stands for. */
  count: number;
}

/**
 * Income per asset: one row per receipt, or per month when an asset had FOLD_FROM or more receipts in it, all with a
 * value (a receipt without one keeps its own row). The asset's total is the sum of its printed rows.
 */
export function incomeRows(lines: IncomeLine[]): { assetId: string; symbol: string; name: string; rows: IncomeRow[]; quantity: string; valueChf: number | null }[] {
  const byAsset = new Map<string, IncomeLine[]>();
  for (const line of lines) pushTo(byAsset, line.assetId, line);
  return [...byAsset.values()].map((assetLines) => {
    const months = new Map<string, IncomeLine[]>();
    for (const line of assetLines) pushTo(months, swissTime(line.time).month, line);
    const rows = [...months.values()].flatMap((monthLines): IncomeRow[] => {
      const row = (items: IncomeLine[], date: string): IncomeRow => ({
        date,
        quantity: sumQuantity(items.map((item) => item.quantity)),
        // Exact values added, rounded once when printed (many small rewards do not round away one by one).
        valueChf: items.length === 1 ? items[0]!.valueChf : items.reduce((total, item) => total.plus(item.valueChf!), new Big(0)).toNumber(),
        count: items.length,
      });
      if (monthLines.length < FOLD_FROM || monthLines.some((line) => line.valueChf === null)) return monthLines.map((line) => row([line], dayOf(line.time)));
      return [row(monthLines, span(monthLines[0]!.time, monthLines.at(-1)!.time))];
    });
    return {
      assetId: assetLines[0]!.assetId,
      symbol: assetLines[0]!.symbol,
      name: assetLines[0]!.name,
      rows,
      quantity: sumQuantity(assetLines.map((item) => item.quantity)),
      valueChf: knownSum(rows.map((row) => row.valueChf)),
    };
  });
}

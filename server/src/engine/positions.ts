// The daily positions of one display currency, packed: hundreds of thousands of rows over a few years, so no object per
// row. Rows are ordered like the table's primary key (day, account, asset); a line is shared by all days it stays the same.
import type { DailyPosition, DisplayCurrency } from '@wealthview/shared';

/** What an account holds of an asset, the same on every day until the quantity changes. */
export interface HeldLine {
  accountId: string;
  assetId: string;
  quantity: string;
}

export interface PositionTable {
  /** Days with at least one row, oldest first. The rows of days[i] are starts[i] up to (not including) starts[i + 1]. */
  days: string[];
  starts: number[];
  lines: HeldLine[];
  /** NaN: the asset has no price that day (null in the database). */
  values: number[];
  costs: number[];
}

const WIDE = /[\ud800-\uffff]/;

/** Order of text in SQLite (by its UTF-8 bytes); differs from `<` only beyond the first 55 000 characters of Unicode. */
function compareStored(a: string, b: string): number {
  if (a === b) return 0;
  if (WIDE.test(a) || WIDE.test(b)) return Buffer.compare(Buffer.from(a), Buffer.from(b));
  return a < b ? -1 : 1;
}

export const compareLines = (a: HeldLine, b: HeldLine) => compareStored(a.accountId, b.accountId) || compareStored(a.assetId, b.assetId);

export function emptyPositions(): PositionTable {
  return { days: [], starts: [0], lines: [], values: [], costs: [] };
}

/** The rows of the days before `day`, as a table of its own. */
export function firstDays(table: PositionTable, day: string): PositionTable {
  const later = table.days.findIndex((item) => item >= day);
  const days = later < 0 ? table.days.length : later;
  const rows = table.starts[days]!;
  return { days: table.days.slice(0, days), starts: table.starts.slice(0, days + 1), lines: table.lines.slice(0, rows), values: table.values.slice(0, rows), costs: table.costs.slice(0, rows) };
}

/** Row range [from, to) of a day; empty when nothing was held. */
export function rowsOfDay(table: PositionTable, day: string): [from: number, to: number] {
  let low = 0;
  let high = table.days.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const found = table.days[middle]!;
    if (found === day) return [table.starts[middle]!, table.starts[middle + 1]!];
    if (found < day) low = middle + 1;
    else high = middle - 1;
  }
  return [0, 0];
}

export function positionAt(table: PositionTable, currency: DisplayCurrency, day: string, row: number): DailyPosition {
  const { accountId, assetId, quantity } = table.lines[row]!;
  const value = table.values[row]!;
  return { currency, day, accountId, assetId, quantity, value: Number.isNaN(value) ? null : value, cost: table.costs[row]! };
}

/** One object per row, as the table is read by day. */
export function unpackPositions(table: PositionTable, currency: DisplayCurrency): DailyPosition[] {
  return table.days.flatMap((day, index) => {
    const rows: DailyPosition[] = [];
    for (let row = table.starts[index]!; row < table.starts[index + 1]!; row++) rows.push(positionAt(table, currency, day, row));
    return rows;
  });
}

/** Packs rows in any order. */
export function packPositions(rows: Pick<DailyPosition, 'day' | 'accountId' | 'assetId' | 'quantity' | 'value' | 'cost'>[]): PositionTable {
  const table = emptyPositions();
  const sorted = [...rows].sort((a, b) => compareStored(a.day, b.day) || compareLines(a, b));
  for (const { day, accountId, assetId, quantity, value, cost } of sorted) addRow(table, day, { accountId, assetId, quantity }, value ?? NaN, cost);
  return table;
}

/** Appends a row; rows must come in order. */
export function addRow(table: PositionTable, day: string, line: HeldLine, value: number, cost: number): void {
  if (table.days.at(-1) !== day) {
    table.days.push(day);
    table.starts.push(table.lines.length);
  }
  table.lines.push(line);
  table.values.push(value);
  table.costs.push(cost);
  table.starts[table.starts.length - 1] = table.lines.length;
}

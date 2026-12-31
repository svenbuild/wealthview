// The file with the positions of a depot (web portal, Positionen, arrow down): what is held on one day, not how it was
// bought.
import Big from 'big.js';
import { dayOfCell, rowsOf, TAKE_ORIGINAL, textOf } from '../csv';

export interface Position {
  isin: string;
  name: string;
  kind: 'fund' | 'stock';
  /** Decimal strings; the cost in EUR. */
  quantity: string;
  cost: string;
  /** Worth on that day in EUR; missing in files read before 1.3.1. */
  value?: string;
}

/** The positions of one day. */
export interface Snapshot {
  day: string;
  positions: Position[];
}

/** "1.234,50" */
const NUMBER = /^-?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$/;
const numberOf = (text: string) => new Big(text.replaceAll('.', '').replace(',', '.')).toFixed();
const changed = (what: string) => new Error(`${what} in this file cannot be read. ${TAKE_ORIGINAL}`);

/** By the names in its head line. */
export function isPositionsFile(data: Uint8Array): boolean {
  const [head = ''] = Buffer.from(data.subarray(0, 2000)).toString('latin1').split(/\r?\n/);
  return ['ISIN', 'Anzahl', 'Kaufwert', 'Kursdatum'].every((name) => head.includes(name));
}

export function readPositions(data: Uint8Array): Snapshot {
  const [columns = [], ...rows] = rowsOf(textOf(data));
  const at = (name: string) => {
    const index = columns.indexOf(name);
    if (index < 0) throw new Error('This is no file with the positions of a depot (web portal, Positionen, arrow down)');
    return index;
  };
  const [name, isin, kind, quantity, cost, day] = ['Name', 'ISIN', 'Art', 'Anzahl', 'Kaufwert', 'Kursdatum'].map(at) as [number, number, number, number, number, number];
  // "2.662" is 2662 in the broker's file and 2.662 in one Excel saved in Switzerland: one number that only fits the second says which it is.
  const wrong = rows.flatMap((cells) => cells.filter((_cell, index) => columns[index] !== 'Notiz')).find((cell) => /^-?\d+\.\d+$/.test(cell) && !NUMBER.test(cell));
  if (wrong) throw changed(`The number "${wrong}"`);
  const worth = columns.indexOf('Wert');
  const days: string[] = [];
  const positions = rows.map((cells): Position => {
    if (!/^[A-Z]{2}[A-Z0-9]{10}$/.test(cells[isin] ?? '')) throw new Error(`A line of the file was not understood, it has no ISIN: "${(cells[name] ?? '').slice(0, 40)}"`);
    const priced = dayOfCell(cells[day] ?? '');
    if (!priced) throw changed(`The day "${cells[day] ?? ''}"`);
    const [held, paid] = [quantity, cost].map((column) => {
      if (!NUMBER.test(cells[column]!)) throw changed(`The number "${cells[column]}"`);
      return numberOf(cells[column]!);
    }) as [string, string];
    days.push(priced);
    return { isin: cells[isin]!, name: cells[name]!, kind: cells[kind] === 'AKTIE' ? 'stock' : 'fund', quantity: held, cost: paid, ...(NUMBER.test(cells[worth] ?? '') ? { value: numberOf(cells[worth]!) } : {}) };
  });
  const newest = days.sort().at(-1);
  if (!newest) throw new Error('The file has no positions');
  return { day: newest, positions };
}

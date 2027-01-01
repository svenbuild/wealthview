// Amount and time of an entry, parsed once: the engine reads each of them hundreds of times.
import Big from 'big.js';

const amounts = new WeakMap<{ amount: string }, Big>();
/** A Big never changes, so every caller can share it. */
export function amountOf(entry: { amount: string }): Big {
  let amount = amounts.get(entry);
  if (!amount) amounts.set(entry, (amount = new Big(entry.amount)));
  return amount;
}

const sizes = new WeakMap<{ amount: string }, Big>();
export function sizeOf(entry: { amount: string }): Big {
  let size = sizes.get(entry);
  if (!size) sizes.set(entry, (size = amountOf(entry).abs()));
  return size;
}

const times = new WeakMap<{ time: string }, number>();
export function timeOf(entry: { time: string }): number {
  let time = times.get(entry);
  if (time === undefined) times.set(entry, (time = Date.parse(entry.time)));
  return time;
}

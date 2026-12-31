// Number formats of the Steuerauszug (PDF) and the CSV: Swiss style 1'234.56, quantities exact, rates per unit with as
// many decimals as the row's value needs. One rounding rule everywhere: CHF to the cent, half up (roundCents).
import Big from 'big.js';

/** Thousands with an apostrophe: 1'234'567. */
function group(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

/** A CHF amount rounded to the cent, half up, from the number's shortest decimal text (2.675 is 2.68). */
export function roundCents(value: number): Big {
  return new Big(value).round(2, Big.roundHalfUp);
}

/** Sum of amounts as printed (each rounded to the cent first), so a total is always the sum of its rows. */
export function printedSum(values: (number | null)[]): number {
  return values.reduce((total, value) => total.plus(value === null ? 0 : roundCents(value)), new Big(0)).toNumber();
}

/** CHF amount with two decimals and groups; an empty text without a value. */
export function chf(value: number | null): string {
  if (value === null) return '';
  const rounded = roundCents(value);
  const [integer, decimals] = rounded.abs().toFixed(2).split('.');
  return `${rounded.lt(0) ? '-' : ''}${group(integer!)}.${decimals}`;
}

/** A quantity as stored (exact, every decimal), with groups, no trailing zeros; cash (`fiat`) with at least 2. */
export function quantity(value: string, signed = false, fiat = false): string {
  const number = new Big(value);
  const [integer, decimals = ''] = number.abs().toFixed().split('.');
  const trimmed = decimals.replace(/0+$/, '');
  const fraction = fiat ? trimmed.padEnd(2, '0') : trimmed;
  const sign = number.lt(0) ? '-' : signed && number.gt(0) ? '+' : '';
  return `${sign}${group(integer!)}${fraction ? `.${fraction}` : ''}`;
}

/**
 * CHF per unit as plain text (the CSV; the PDF adds groups): as many decimals as it takes for rate x quantity to round
 * to the row's printed value (`rowValue`; without one, to the value of the full rate), up to the rate's own precision
 * (0.79225 stays 0.79225). At least 2 decimals from 1 CHF on, below that at least 4 significant digits; never an
 * exponent.
 */
export function unitText(value: number, quantityOfRow: string, rowValue: number | null): string {
  const rate = new Big(value);
  const own = rate.toFixed().split('.')[1]?.length ?? 0;
  const least = Math.abs(value) >= 1 || value === 0 ? 2 : Math.max(2, 3 - Math.floor(Math.log10(Math.abs(value))));
  const product = (decimals: number) => rate.round(decimals).times(quantityOfRow).abs().round(2, Big.roundHalfUp);
  const target = rowValue === null ? product(own) : roundCents(Math.abs(rowValue));
  let decimals = Math.min(least, own);
  while (decimals < own && !product(decimals).eq(target)) decimals++;
  const [integer, fraction = ''] = rate.toFixed(decimals).split('.');
  return `${integer}.${fraction.replace(/0+$/, '').padEnd(2, '0')}`;
}

/** Price per unit with groups (unitText); an empty text without a value. */
export function unitPrice(value: number | null, quantityOfRow: string, rowValue: number | null): string {
  if (value === null) return '';
  const [integer, fraction] = unitText(value, quantityOfRow, rowValue).split('.');
  return `${group(integer!)}.${fraction}`;
}

/** A rate as published (the ESTV Kursliste's own decimals, at least 2), with groups. */
export function exactPrice(value: number): string {
  const [integer, fraction = ''] = new Big(value).toFixed().split('.');
  return `${group(integer!)}.${fraction.padEnd(2, '0')}`;
}

/** Characters the standard PDF fonts print (WinAnsi): Latin-1 and a few more. */
const WIN_ANSI_EXTRA = new Set('€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ');
export const isPrintable = (char: string) => (char >= ' ' && char <= '~') || (char >= ' ' && char <= 'ÿ') || WIN_ANSI_EXTRA.has(char);

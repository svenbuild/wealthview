// Number and date formatting: Swiss grouping (1'234.56) and Swiss time everywhere. Percent values are fractions (0.05 = 5 %).
// Money and quantities are masked while privacy mode is on (privacy.ts); percent, price, count and text never are.
// In the mixed display mode (two currencies on one screen) every money value and price carries its currency code.
import { utcToSwiss, type DisplayCurrency } from '@wealthview/shared';
import { amountsHidden, MASK } from './privacy';

/**
 * money: an amount of the user's (hidden in privacy mode). number: a quantity of an asset (hidden too).
 * price: a market price per unit (public, always shown). count: how many of something (always shown).
 * percent: a return or change, two decimals. share: a part of a whole (allocation), one decimal everywhere.
 */
export type ValueFormat = 'money' | 'percent' | 'share' | 'number' | 'price' | 'count' | 'text';

/** Formats that privacy mode hides. */
export function isPrivate(format: ValueFormat): boolean {
  return format === 'money' || format === 'number';
}

/** Shown for null ("not available"). */
export const NOT_AVAILABLE = 'n/a';

let codesShown = false;

/**
 * On in the mixed display mode (set by the currency provider before any page renders): prices and amounts are then in
 * different currencies, so the formatters write the code after each one ("61'420.00 USD", "1'234.56 CHF").
 */
export function setCurrencyCodes(shown: boolean): void {
  codesShown = shown;
}

export function currencyCodesShown(): boolean {
  return codesShown;
}

/**
 * The currency code to print after a value, or null: only while codes are shown, for money and prices; not for
 * "n/a", a masked amount or a quantity of cash (its symbol names it).
 */
export function currencyCode(value: number | string | null, format: ValueFormat, currency: DisplayCurrency, cash = false): DisplayCurrency | null {
  if (!codesShown || value === null || cash) return null;
  if (format === 'price' || (format === 'money' && !amountsHidden())) return currency;
  return null;
}

export const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function group(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, "'");
}

export function formatDecimal(value: number, decimals: number): string {
  const fixed = Math.abs(value).toFixed(decimals);
  const [integer, fraction] = fixed.split('.');
  const sign = value < 0 && Number(fixed) !== 0 ? '-' : '';
  return `${sign}${group(integer!)}${fraction ? `.${fraction}` : ''}`;
}

export function formatMoney(value: number): string {
  return amountsHidden() ? MASK : formatDecimal(value, 2);
}

/** Market price per unit: public data, shown also in privacy mode. */
function formatPrice(value: number): string {
  return formatDecimal(value, 2);
}

/** A count ("1'500 entries"): grouped, never hidden. */
export function formatCount(value: number): string {
  return formatDecimal(value, 0);
}

export function formatPercent(value: number, decimals = 2): string {
  return `${formatDecimal(value * 100, decimals)}%`;
}

/** Plain number: integers as they are, fractions with up to 8 decimals for small values (quantities), zeros cut. */
export function formatNumber(value: number): string {
  if (amountsHidden()) return MASK;
  if (Number.isInteger(value)) return formatDecimal(value, 0);
  const size = Math.abs(value);
  const text = formatDecimal(value, size >= 1000 ? 2 : size >= 1 ? 4 : 8);
  return text.replace(/\.?0+$/, '');
}

/** Decimal string quantity, integer part grouped, decimals kept as they are. */
export function formatQuantity(quantity: string): string {
  if (amountsHidden()) return MASK;
  const negative = quantity.startsWith('-');
  const [integer, fraction] = quantity.replace('-', '').split('.');
  return `${negative ? '-' : ''}${group(integer!)}${fraction ? `.${fraction}` : ''}`;
}

/**
 * `cash`: a quantity of fiat money (USD 496.10), always with two decimals like money; other quantities keep theirs.
 * `withCode`: false leaves out the currency code (for a caller that shows it itself, see currencyCode).
 */
export function formatValue(value: number | string | null, format: ValueFormat, currency: DisplayCurrency = 'CHF', cash = false, withCode = true): string {
  const text = formatPlain(value, format, cash);
  const code = withCode ? currencyCode(value, format, currency, cash) : null;
  return code ? `${text} ${code}` : text;
}

function formatPlain(value: number | string | null, format: ValueFormat, cash: boolean): string {
  if (value === null) return NOT_AVAILABLE;
  if (cash && format === 'number') return formatMoney(Number(value));
  if (typeof value === 'string') return format === 'text' ? value : formatQuantity(value);
  if (format === 'money') return formatMoney(value);
  if (format === 'percent') return formatPercent(value, 2);
  if (format === 'share') return formatPercent(value, 1);
  if (format === 'number') return formatNumber(value);
  if (format === 'price') return formatPrice(value);
  if (format === 'count') return formatCount(value);
  return String(value);
}

/** Like formatValue, with a "+" in front of positive numbers (changes, P/L). */
export function formatSigned(value: number | string | null, format: ValueFormat, currency: DisplayCurrency = 'CHF', cash = false, withCode = true): string {
  const text = formatValue(value, format, currency, cash, withCode);
  const positive = typeof value === 'number' ? value > 0 : typeof value === 'string' && Number(value) > 0;
  return positive && text !== NOT_AVAILABLE && text !== MASK && format !== 'text' ? `+${text}` : text;
}

/** Short number for chart axes: 950, 1.25k, 12.5k, 1.25M. Percent fractions as 25%. */
export function formatCompact(value: number, format: ValueFormat): string {
  if (format === 'percent' || format === 'share') {
    const percent = value * 100;
    return `${formatDecimal(percent, Math.abs(percent) < 10 && !Number.isInteger(percent) ? 1 : 0)}%`;
  }
  const size = Math.abs(value);
  // Two decimals keep the axis steps of 250 apart (1.25k, 1.5k, 1.75k).
  if (size >= 1e6) return `${trim(value / 1e6, 2)}M`;
  if (size >= 1000) return `${trim(value / 1e3, 2)}k`;
  if (size === 0 || size >= 10) return trim(value);
  if (size >= 1) return trim(value, 2);
  // Small quantities (0.001 BTC): two significant digits, never rounded to 0, never "1e-7".
  const decimals = Math.min(12, 1 - Math.floor(Math.log10(size)));
  return value.toFixed(decimals).replace(/\.?0+$/, '');
}

function trim(value: number, decimals = 1): string {
  return String(Number(value.toFixed(decimals)));
}

/** CSS class for signed values. */
export function toneClass(value: number | null): string {
  if (value === null || value === 0) return '';
  return value > 0 ? 'positive' : 'negative';
}

/** The Swiss day (YYYY-MM-DD) of a timestamp; a day stays as it is. */
export function swissDay(time: string): string {
  return time.length > 10 ? utcToSwiss(time).slice(0, 10) : time;
}

/** "07:00", Swiss time. */
export function formatClock(time: string): string {
  return utcToSwiss(time).slice(11, 16);
}

/** "20 Nov" for a day or timestamp of these weeks. */
export function formatShortDay(time: string): string {
  return formatLongDay(time).slice(0, -5);
}

/** "20 Nov 2026" for a day or timestamp. */
export function formatLongDay(time: string): string {
  const [year, month, day] = swissDay(time).split('-');
  return `${Number(day)} ${MONTH_NAMES[Number(month) - 1]} ${year}`;
}

/** "May 2024" for YYYY-MM. */
export function formatMonth(month: string): string {
  const [year, number] = month.split('-');
  return `${MONTH_NAMES[Number(number) - 1]} ${year}`;
}

/** "20 Nov 2026, 07:00" for a timestamp. */
export function formatTime(time: string): string {
  return `${formatLongDay(time)}, ${formatClock(time)}`;
}

import type { DisplayCurrency } from '@wealthview/shared';
import { isFiat } from './coins';
import { currencyCode, formatShortDay, formatSigned, formatValue, isPrivate, toneClass, type ValueFormat } from './format';
import { useAmountsHidden } from './privacy';

interface ValueProps {
  value: number | string | null;
  format: ValueFormat;
  currency?: DisplayCurrency;
  /** Color positive green and negative red, with a "+" in front of positive numbers. */
  signed?: boolean;
  /** With `signed`: keep the sign but not the gain/loss color (quantities moving in or out are no gain). */
  colored?: boolean;
  /** For a quantity: the asset's symbol. Fiat money (USD, EUR) then shows two decimals like money. */
  symbol?: string;
}

/**
 * The change of a price; in the mixed mode with the currency of that price, as it stands beside amounts in another one.
 * `day`: the one it is of when that is not today.
 */
export function PriceChange({ value, of, currency, day = null }: { value: number | null; of: DisplayCurrency; currency: DisplayCurrency; day?: string | null }) {
  return (
    <span className="price-change">
      {day && value !== null ? <small className="unit">{formatShortDay(day)} </small> : null}
      <Value value={value} format="percent" signed />
      {of === currency || value === null ? null : <small className="unit"> {of}</small>}
    </span>
  );
}

/**
 * One formatted number (tabular figures). In privacy mode amounts are dots in the muted color (no gain/loss color).
 * In the mixed display mode money and prices end with their currency code in small type.
 */
export function Value({ value, format, currency = 'CHF', signed = false, colored = true, symbol }: ValueProps) {
  const hidden = useAmountsHidden() && isPrivate(format) && value !== null;
  const cash = symbol !== undefined && isFiat(symbol);
  const text = signed ? formatSigned(value, format, currency, cash, false) : formatValue(value, format, currency, cash, false);
  // What shows as zero has no color either.
  const tone = signed && colored && typeof value === 'number' && !hidden && /[1-9]/.test(text) ? toneClass(value) : '';
  const code = currencyCode(value, format, currency, cash);
  return (
    <span className={`num ${hidden ? 'masked' : tone}`.trim()}>
      {text}
      {code ? <small className="currency-code"> {code}</small> : null}
    </span>
  );
}

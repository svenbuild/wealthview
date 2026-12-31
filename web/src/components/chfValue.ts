// CHF amounts typed into a field.

/** Largest CHF value accepted (keeps far away from float overflow). */
const MAX_CHF_VALUE = 1e15;

/** Parses "1250.5" or "1'250.50"; empty = automatic (null). Returns undefined when it is not a valid amount. */
export function parseChfValue(text: string): number | null | undefined {
  const cleaned = text.replace(/['\s]/g, '');
  if (cleaned === '') return null;
  if (!/^\d+(\.\d+)?$/.test(cleaned)) return undefined;
  const value = Number(cleaned);
  return value < MAX_CHF_VALUE ? value : undefined;
}

/** A stored CHF value as plain digits for the input (never "1e-7"), so it parses again unchanged. */
export function chfValueText(value: number | null | undefined): string {
  return value == null ? '' : value.toLocaleString('en-US', { useGrouping: false, maximumSignificantDigits: 21 });
}

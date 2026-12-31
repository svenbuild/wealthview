// Small presentation helpers for the numbers of the API.

/**
 * The percent to print beside an amount: only when it is known and agrees in sign with the amount (a gain is never
 * shown with a negative percent). Otherwise null, and the amount stands alone.
 */
export function matchingPct(value: number | null, pct: number | null | undefined): number | null {
  if (value === null || pct === null || pct === undefined) return null;
  return Math.sign(value) === Math.sign(pct) || pct === 0 ? pct : null;
}

/**
 * Whether the decimal string `amount` is larger than `parts` together, signs ignored, compared exactly (numbers round
 * 1.000000000000000001 to 1). Amounts the server sends are plain decimals; anything else falls back to numbers.
 */
export function isLargerAmount(amount: string, parts: string[]): boolean {
  const plain = /^[-+]?\d+(\.\d+)?$/;
  if (![amount, ...parts].every((value) => plain.test(value))) return Math.abs(Number(amount)) > parts.reduce((sum, part) => sum + Math.abs(Number(part)), 0);
  const digits = Math.max(...[amount, ...parts].map((value) => (value.split('.')[1] ?? '').length));
  const units = (value: string) => {
    const [whole, part = ''] = value.replace(/^[-+]/, '').split('.');
    return BigInt(whole! + part.padEnd(digits, '0'));
  };
  return units(amount) > parts.reduce((sum, part) => sum + units(part), BigInt(0));
}

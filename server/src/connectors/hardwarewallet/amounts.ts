// Exact conversion of integer base units (satoshi, wei, token units) to decimal strings.

/** formatUnits(-150000000n, 8) = "-1.5". No exponent notation, no trailing zeros. */
export function formatUnits(value: bigint, decimals: number): string {
  const sign = value < 0n ? '-' : '';
  const digits = (value < 0n ? -value : value).toString().padStart(decimals + 1, '0');
  const whole = digits.slice(0, digits.length - decimals);
  const fraction = digits.slice(digits.length - decimals).replace(/0+$/, '');
  return `${sign}${whole}${fraction ? `.${fraction}` : ''}`;
}

/** Unix seconds (number or decimal string) to ISO UTC. */
export function isoFromSeconds(seconds: number | string): string {
  return new Date(Number(seconds) * 1000).toISOString();
}

/** parseUnits("-1.5", 8) = -150000000n; digits beyond `decimals` are cut (a stored sum never has more). */
export function parseUnits(text: string, decimals: number): bigint {
  const negative = text.trim().startsWith('-');
  const [whole = '0', fraction = ''] = text.trim().replace(/^[-+]/, '').split('.');
  const units = BigInt(whole || '0') * 10n ** BigInt(decimals) + BigInt((fraction + '0'.repeat(decimals)).slice(0, decimals) || '0');
  return negative ? -units : units;
}

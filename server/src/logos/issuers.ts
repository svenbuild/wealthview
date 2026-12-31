// The mark of a fund, a share or a contract, by its name: the web app draws it (web/src/components/issuers.ts).
import { isFuturesPosition, type Asset } from '@wealthview/shared';

/** Who issues a fund or share, by its name, and has a logo in the web app (web/src/assets/issuers). A later one of the same is known at once. */
const ISSUERS: [string, RegExp][] = [
  ['raiffeisen', /\braiffeisen\b|\bfutura\b/i],
  ['swisscanto', /\bswisscanto\b/i],
  ['ubs', /\bubs\b/i],
  ['amundi', /\bamundi\b/i],
  ['ishares', /\bishares\b/i],
  ['xtrackers', /\bxtrackers\b/i],
  ['vanguard', /\bvanguard\b/i],
  ['invesco', /\binvesco\b/i],
  ['spdr', /\bspdr\b|\bstate street\b/i],
  ['wisdomtree', /\bwisdomtree\b/i],
  ['abb', /\babb\b/i],
  ['alphabet', /\balphabet\b/i],
  ['amazon', /\bamazon\b/i],
  ['apple', /\bapple\b/i],
  ['logitech', /\blogitech\b/i],
  ['netflix', /\bnetflix\b/i],
  ['nvidia', /\bnvidia\b/i],
  ['roche', /\broche\b/i],
  ['spotify', /\bspotify\b/i],
];

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * "issuer:fund:ubs:gold" for a fund or share: the logo of the operator (`own`, own.ts) whose name is a word in its name, else
 * its issuer; "issuer:fund:" for an unknown one. "futures:BTC" for a contract on a coin, null for anything else.
 */
export function issuerMark({ id, kind, symbol, name }: Pick<Asset, 'id' | 'kind' | 'symbol' | 'name'>, own: string[] = []): string | null {
  if (isFuturesPosition(id)) return `futures:${symbol.split(' ')[0]}`;
  if (kind !== 'fund' && kind !== 'stock') return null;
  const text = `${symbol} ${name}`;
  // The longest says most: "raiffeisen futura" before "raiffeisen".
  const issuer = own.toSorted((a, b) => b.length - a.length).find((word) => new RegExp(`(?<![\\p{L}\\p{N}])${escaped(word)}(?![\\p{L}\\p{N}])`, 'iu').test(text)) ?? ISSUERS.find(([, pattern]) => pattern.test(text))?.[0] ?? '';
  return ['issuer', kind, issuer, ...(/\bgold\b/i.test(text) ? ['gold'] : [])].join(':');
}

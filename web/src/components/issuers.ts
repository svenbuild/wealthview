// Marks of funds and shares: a logo of the operator (server/src/logos/own.ts), else the one of who issues them, else an icon of
// their kind. The server says
// which one belongs to a symbol (server/src/logos/issuers.ts), so it is the same on every page.
import { serverLogoOf } from './logos';

const FILES = import.meta.glob<string>(['../assets/issuers/*.{svg,webp}', '../assets/sources/raiffeisen.svg'], { eager: true, query: '?no-inline', import: 'default' });

export interface Mark {
  /** Null: no logo, only the kind. */
  logo: string | null;
  kind: 'fund' | 'stock';
  issuer: string;
  gold: boolean;
}

/** The coin a futures contract is on; null: no contract. */
export function contractOf(symbol: string): string | null {
  const [tag, coin] = (serverLogoOf(symbol) ?? '').split(':');
  return tag === 'futures' && coin ? coin : null;
}

/** "issuer:fund:ubs:gold" of the server's list; null: a coin or money. */
export function markOf(symbol: string): Mark | null {
  const [tag, kind, issuer = '', extra] = (serverLogoOf(symbol) ?? '').split(':');
  if (tag !== 'issuer' || (kind !== 'fund' && kind !== 'stock')) return null;
  const file = Object.keys(FILES).find((path) => path.split('/').at(-1)!.split('.')[0] === issuer);
  return { logo: (issuer ? serverLogoOf(`own:${issuer}`) : undefined) ?? (file ? FILES[file]! : null), kind, issuer, gold: extra === 'gold' };
}

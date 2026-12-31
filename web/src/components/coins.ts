// Asset identity: the logo (see assetLogos) and one color per asset, used for its letter circle, its allocation slice and
// its chart line. Brand colors that vanish on the dark page are replaced by lighter ones.

import { FIAT_CURRENCIES, LOGO_SIZES } from '@wealthview/shared';
import { contractOf, markOf } from './issuers';

// The bundled logos are separate files under /coins/, so only the logos on screen are loaded. The script holds only
// their names (web/coinLogos.ts). Sources and licenses: assets/coins/README.md.
const OFFICIAL_LOGOS = new Set(__COIN_LOGOS__.official.split(' '));
const CC0_LOGOS = new Set(__COIN_LOGOS__.cc0.split(' '));

/** Chart colors of known assets (brand color, lightened where the brand color is too dark for the dark page). */
const ASSET_COLORS: Record<string, string> = {
  BTC: '#f7931a',
  ETH: '#8c9eff',
  SOL: '#b084ff',
  ADA: '#3f6fe0',
  LINK: '#4fd0e6',
  DOT: '#ff4fa3',
  USDC: '#3f8fe0',
  USDT: '#3db58e',
  XRP: '#c9ced6',
  DOGE: '#d4b84a',
  AVAX: '#ff9f68',
  MATIC: '#9b6cf0',
  POL: '#9b6cf0',
  ATOM: '#9aa0e6',
  LTC: '#c0c4cc',
  BCH: '#8dc351',
  XLM: '#d9dde3',
  UNI: '#ff4fa3',
  AAVE: '#58c6cf',
  DAI: '#f4b731',
  TRX: '#ff5a6e',
  ALGO: '#d9dde3',
  XTZ: '#a6e000',
  FIL: '#42c1ca',
  ETC: '#5cbf5c',
  BNB: '#f3ba2f',
  ICP: '#e9a23b',
  GRT: '#8b78f0',
  MKR: '#3cc4b0',
  COMP: '#00d395',
  CRV: '#6c8fd6',
  SNX: '#5fcdf9',
  ARB: '#4aa8f0',
};

/** Who issues a fund or share, or keeps an account: the color of its logo, bright enough for the dark page. */
const BRAND_COLORS: Record<string, string> = {
  abb: '#ff4f5e',
  alphabet: '#5b93f5',
  amazon: '#ff8a3d',
  amundi: '#1fa3e0',
  apple: '#c9ced6',
  finanzeninvest: '#4d74ff',
  invesco: '#6f7dff',
  ishares: '#c9ced6',
  kraken: '#8f6bff',
  logitech: '#22e0cf',
  netflix: '#f0454b',
  nvidia: '#76b900',
  onekey: '#44d62c',
  raiffeisen: '#f0454b',
  revolut: '#d9dde3',
  revolutx: '#d9dde3',
  roche: '#4d86e8',
  spdr: '#5f9f86',
  spotify: '#1ed760',
  swisscanto: '#5a86ff',
  ubs: '#e0524a',
  vanguard: '#e0524a',
  wisdomtree: '#4a86d8',
  xtrackers: '#ee8449',
};
export const brandColor = (name: string | null | undefined): string | undefined => (name ? BRAND_COLORS[name] : undefined);

/** Fiat money: no logo, a quiet slate color, so cash never competes with the coins. */
const FIAT_COLORS: Record<string, string> = {
  CHF: '#a3acb9',
  USD: '#8a96a8',
  EUR: '#b5bcc7',
  GBP: '#97a2b3',
};
/** Other fiat money (see FIAT_CURRENCIES). */
const FIAT_COLOR = '#9aa4b4';

/** Colors for unknown assets, picked by the symbol so an asset keeps its color everywhere. */
const FALLBACK_COLORS = ['#7fc8f8', '#f6a37a', '#c7a4f5', '#9fd18b', '#f0c66e', '#f59ac0', '#76d6c8', '#b8c47a'];

/** The logo size (LOGO_SIZES) that fills an icon of `size` CSS pixels on this screen. */
function logoSize(size: number): number {
  const needed = size * (globalThis.devicePixelRatio || 1);
  return LOGO_SIZES.find((pixels) => pixels >= needed) ?? LOGO_SIZES.at(-1)!;
}

/**
 * Addresses of the logos of a symbol for an icon of `size` CSS pixels, best first; the icon shows the first that
 * loads, else a letter circle. The one the server fetched for a held coin (`serverLogos`, symbol to address) stands
 * alone: it knows the coin's CoinGecko id, so if it does not load, a bundled logo of another coin with that ticker
 * must not stand in. Without it: the project's current official logo bundled with the app, then the open CC0 set
 * (older artwork, covers many coins). An empty address from the server means two held coins share the symbol: no
 * logo. Never for fiat money (the CC0 set has USD and EUR icons too).
 */
export function assetLogos(symbol: string, size: number, serverLogos: Record<string, string> = {}): string[] {
  if (isFiat(symbol)) return [];
  const ending = `.${logoSize(size)}.webp`;
  const server = serverLogos[symbol.toUpperCase()];
  if (server !== undefined) return server ? [server + ending] : [];
  const name = symbol.toLowerCase();
  const version = `?v=${__COIN_LOGOS__.version}`;
  return [
    ...(OFFICIAL_LOGOS.has(name) ? [`/coins/official/${name}${ending}${version}`] : []),
    ...(CC0_LOGOS.has(name) ? [`/coins/cc0/${name}.svg${version}`] : []),
  ];
}

export function isFiat(symbol: string): boolean {
  return FIAT_CURRENCIES.has(symbol.toUpperCase());
}

/** The color of an asset (same symbol, same color on every page). */
export function assetColor(symbol: string): string {
  const key = (contractOf(symbol) ?? symbol).toUpperCase();
  const known = brandColor(markOf(symbol)?.issuer) ?? ASSET_COLORS[key] ?? FIAT_COLORS[key] ?? (isFiat(key) ? FIAT_COLOR : undefined);
  if (known) return known;
  const hash = [...key].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 9973, 7);
  return FALLBACK_COLORS[hash % FALLBACK_COLORS.length]!;
}

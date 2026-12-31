import type { CoinLogoCatalog } from '../coinLogos';

declare global {
  /** The bundled coin logos, set at build time (web/coinLogos.ts). */
  const __COIN_LOGOS__: CoinLogoCatalog;
}

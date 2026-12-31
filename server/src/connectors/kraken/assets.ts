// Kraken asset codes to WealthView asset ids (DESIGN.md 3.1).
import type { RawAsset } from '@wealthview/shared';
import { assetName } from '../../prices/names';

/** Legacy four-letter codes (X = crypto, Z = fiat) and old names, mapped to the common code. */
const LEGACY_CODES: Record<string, string> = {
  XXBT: 'BTC',
  XBT: 'BTC',
  XETH: 'ETH',
  XXDG: 'DOGE',
  XDG: 'DOGE',
  XLTC: 'LTC',
  XXRP: 'XRP',
  XXLM: 'XLM',
  XXMR: 'XMR',
  XETC: 'ETC',
  XZEC: 'ZEC',
  XREP: 'REP',
  XMLN: 'MLN',
  // Delisted coins that an old ledger can still hold.
  XICN: 'ICN',
  XDAO: 'DAO',
  XNMC: 'NMC',
  XXVN: 'VEN',
  // Old staking codes of the same coin: ETH2 and bonded staking with a lock period (DOT28.S, SOL03.S).
  ETH2: 'ETH',
  DOT28: 'DOT',
  SOL03: 'SOL',
  KSM07: 'KSM',
  ATOM21: 'ATOM',
  FLOW14: 'FLOW',
  GRT28: 'GRT',
  KAVA21: 'KAVA',
  MATIC04: 'MATIC',
  SCRT21: 'SCRT',
};

/** Shares as tokens (xStocks): "AAPLx", in balances also "AAPLx.T". The small x keeps them apart from every coin. */
const TOKENIZED = /^([A-Z0-9]+x)(\.T)?$/;

/** The fiat currencies Kraken trades (not FIAT_CURRENCIES: Kraken's RON is the coin Ronin). */
const KRAKEN_FIAT = new Set(['CHF', 'EUR', 'USD', 'GBP', 'JPY', 'CAD', 'AUD', 'ARS', 'CLP', 'COP', 'DKK', 'GEL', 'GHS', 'KRW', 'LKR', 'MXN', 'PLN', 'SEK', 'UGX', 'VND', 'XOF']);
/** "ZEUR": money, with a Z before its code. */
const MONEY = /^Z([A-Z]{3})$/;

/** Fee credits: not an asset with a value. */
const IGNORED = new Set(['KFEE']);

/**
 * Maps a Kraken asset code to an asset id; null for codes that are ignored (KFEE). What follows a point is a variant of
 * the same asset: staked (.S), opt-in rewards (.M), yield-bearing (.B), auto rewards (.F), parachain (.P), money held for
 * an instant buy (.HOLD, with aclass currency) or another network (ETH.INK, USDC.CORE).
 */
export function mapAsset(code: string): string | null {
  const upper = code.trim().toUpperCase();
  if (IGNORED.has(upper)) return null;
  const token = TOKENIZED.exec(code.trim());
  if (token) return token[1]!;
  const base = upper.split('.')[0]!;
  const money = MONEY.exec(base)?.[1];
  return money && KRAKEN_FIAT.has(money) ? money : (LEGACY_CODES[base] ?? base);
}

/** Metadata the sync runner needs to insert an asset it does not know yet. */
export function assetInfo(id: string): RawAsset {
  if (KRAKEN_FIAT.has(id)) return { id, symbol: id, name: assetName(id, true), kind: 'fiat', decimals: 2 };
  if (TOKENIZED.test(id)) return { id, symbol: id, name: `${id.slice(0, -1)} (tokenized share)`, kind: 'crypto', decimals: 8 };
  return { id, symbol: id, name: assetName(id, false), kind: 'crypto', decimals: 8 };
}

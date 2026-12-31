// Names for people: coins and currencies an exchange only knows by their code, and where a stored price comes from.
import type { Db } from '../db/db';
import { KNOWN_COINS } from './assets';

/** Names of further coins the exchanges trade; the biggest ones are in KNOWN_COINS. */
const COIN_NAMES: Record<string, string> = {
  AAVE: 'Aave',
  ALGO: 'Algorand',
  APE: 'ApeCoin',
  APT: 'Aptos',
  BAT: 'Basic Attention Token',
  BONK: 'Bonk',
  COMP: 'Compound',
  CRV: 'Curve DAO',
  DASH: 'Dash',
  ENA: 'Ethena',
  ENS: 'Ethereum Name Service',
  ETC: 'Ethereum Classic',
  EURC: 'Euro Coin',
  FET: 'Artificial Superintelligence Alliance',
  FIL: 'Filecoin',
  FLOKI: 'Floki',
  FLOW: 'Flow',
  GRT: 'The Graph',
  HBAR: 'Hedera',
  ICP: 'Internet Computer',
  IMX: 'Immutable',
  INJ: 'Injective',
  JUP: 'Jupiter',
  KAS: 'Kaspa',
  KAVA: 'Kava',
  KSM: 'Kusama',
  LDO: 'Lido DAO',
  MANA: 'Decentraland',
  MINA: 'Mina',
  ONDO: 'Ondo',
  PAXG: 'PAX Gold',
  PENGU: 'Pudgy Penguins',
  PEPE: 'Pepe',
  PYTH: 'Pyth Network',
  RENDER: 'Render',
  RON: 'Ronin',
  RUNE: 'THORChain',
  SAND: 'The Sandbox',
  SEI: 'Sei',
  SHIB: 'Shiba Inu',
  STX: 'Stacks',
  TIA: 'Celestia',
  TON: 'Toncoin',
  TRUMP: 'Official Trump',
  UNI: 'Uniswap',
  WIF: 'dogwifhat',
  XTZ: 'Tezos',
  ZEC: 'Zcash',
};

const CURRENCY_NAMES = new Intl.DisplayNames('en', { type: 'currency' });

/** "Bitcoin" for BTC, "Swiss Franc" for CHF; the code itself when nobody knows it. */
export function assetName(id: string, fiat: boolean): string {
  return (fiat ? /^[A-Z]{3}$/.test(id) && CURRENCY_NAMES.of(id) : (KNOWN_COINS[id]?.name ?? COIN_NAMES[id])) || id;
}

/** Gives stored coins and currencies that are only named by their code their name; any other name stays. */
export function nameStoredAssets(db: Db): void {
  const unnamed = db.prepare("SELECT id, kind FROM asset WHERE name = id AND kind IN ('crypto', 'fiat') AND id NOT LIKE '%:%'").all() as { id: string; kind: string }[];
  const rename = db.prepare('UPDATE asset SET name = ? WHERE id = ?');
  for (const { id, kind } of unnamed) {
    const name = assetName(id, kind === 'fiat');
    if (name !== id) rename.run(name, id);
  }
}

/** Price sources by the name stored with each price; one that is no source of its own (the demo, a fixed 1 USD) is not in it. */
export const PRICE_SOURCE_NAMES: Record<string, string> = {
  'binance-usd': 'Binance',
  'kraken-usd': 'Kraken',
  'revolutx-usd': 'Revolut X',
  'kraken-futures': 'Kraken Futures',
  coingecko: 'CoinGecko',
  yahoo: 'Yahoo Finance',
  ecb: 'ECB',
};

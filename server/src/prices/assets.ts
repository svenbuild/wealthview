// The price reference of an asset (DESIGN.md 2.4): the user's mapping wins, else what the server found by itself
// (auto_price_json), plus a small registry for special cases.
import { ECB_CURRENCIES, isFuturesPosition, type Asset, type PriceRef, type PriceVenue } from '@wealthview/shared';

interface KnownCoin {
  name: string;
  decimals: number;
  /**
   * The CoinGecko id, so the biggest coins never depend on a symbol lookup (CoinGecko lists many tokens named "BTC" or
   * "ETH"). Exchange pairs are found automatically for every coin (resolve.ts).
   */
  coingeckoId: string;
  /** A USD stablecoin: priced as 1 USD where CoinGecko has no price, never from an exchange pair. */
  usdPeg?: boolean;
}

const coin = (name: string, decimals: number, coingeckoId: string): KnownCoin => ({ name, decimals, coingeckoId });
const stablecoin = (name: string, decimals: number, coingeckoId: string): KnownCoin => ({ name, decimals, coingeckoId, usdPeg: true });

/** Canonical asset code (the `asset.id` of a known coin) to its name, decimals and CoinGecko id. */
export const KNOWN_COINS: Record<string, KnownCoin> = {
  BTC: coin('Bitcoin', 8, 'bitcoin'),
  ETH: coin('Ethereum', 18, 'ethereum'),
  SOL: coin('Solana', 9, 'solana'),
  XRP: coin('XRP', 6, 'ripple'),
  BNB: coin('BNB', 18, 'binancecoin'),
  ADA: coin('Cardano', 6, 'cardano'),
  DOGE: coin('Dogecoin', 8, 'dogecoin'),
  TRX: coin('TRON', 6, 'tron'),
  AVAX: coin('Avalanche', 18, 'avalanche-2'),
  DOT: coin('Polkadot', 10, 'polkadot'),
  LINK: coin('Chainlink', 18, 'chainlink'),
  LTC: coin('Litecoin', 8, 'litecoin'),
  BCH: coin('Bitcoin Cash', 8, 'bitcoin-cash'),
  XLM: coin('Stellar', 7, 'stellar'),
  SUI: coin('Sui', 9, 'sui'),
  TON: coin('Toncoin', 9, 'the-open-network'),
  HBAR: coin('Hedera', 8, 'hedera-hashgraph'),
  SHIB: coin('Shiba Inu', 18, 'shiba-inu'),
  UNI: coin('Uniswap', 18, 'uniswap'),
  AAVE: coin('Aave', 18, 'aave'),
  APT: coin('Aptos', 8, 'aptos'),
  ICP: coin('Internet Computer', 8, 'internet-computer'),
  ETC: coin('Ethereum Classic', 18, 'ethereum-classic'),
  FIL: coin('Filecoin', 18, 'filecoin'),
  ALGO: coin('Algorand', 6, 'algorand'),
  VET: coin('VeChain', 18, 'vechain'),
  KAS: coin('Kaspa', 8, 'kaspa'),
  INJ: coin('Injective', 18, 'injective-protocol'),
  TAO: coin('Bittensor', 9, 'bittensor'),
  BABY: coin('Babylon', 6, 'babylon'),
  ATOM: coin('Cosmos', 6, 'cosmos'),
  NEAR: coin('NEAR Protocol', 24, 'near'),
  ARB: coin('Arbitrum', 18, 'arbitrum'),
  OP: coin('Optimism', 18, 'optimism'),
  XMR: coin('Monero', 12, 'monero'),
  // Renamed: MATIC became POL in 2024; both codes stay their own asset (the pairs of MATIC keep its history).
  POL: coin('POL (ex MATIC)', 18, 'polygon-ecosystem-token'),
  MATIC: coin('Polygon', 18, 'matic-network'),
  USDT: stablecoin('Tether', 6, 'tether'),
  USDC: stablecoin('USD Coin', 6, 'usd-coin'),
  DAI: stablecoin('Dai', 18, 'dai'),
  XDAI: stablecoin('xDai', 18, 'xdai'),
  USDS: stablecoin('USDS', 18, 'usds'),
  FDUSD: stablecoin('First Digital USD', 18, 'first-digital-usd'),
  PYUSD: stablecoin('PayPal USD', 6, 'paypal-usd'),
  TUSD: stablecoin('TrueUSD', 18, 'true-usd'),
  USDP: stablecoin('Pax Dollar', 18, 'paxos-standard'),
};

/** Start of the id of a fund or share. */
const ISIN = 'ISIN:';

const hasSource = (ref: PriceRef) => Boolean(ref.coingeckoId || ref.markets?.length || ref.usdPeg);

/**
 * Where to look up the price of an asset: the user's mapping from Settings wins on its own; else what the server found
 * (it includes the registry's CoinGecko id, and is null when the ticker is unclear, which the registry cannot undo);
 * else the registry (stablecoins, and coins not searched yet). Fiat uses its ISO code, a fund or share its ISIN. null =
 * nobody can price it.
 */
export function resolvePriceRef(asset: Asset): PriceRef | null {
  if (asset.kind === 'fiat') return { fiat: asset.priceRef?.fiat ?? asset.id };
  if (asset.kind === 'fund' || asset.kind === 'stock') return asset.id.startsWith(ISIN) ? { isin: asset.id.slice(ISIN.length) } : null;
  if (asset.priceRef) return hasSource(asset.priceRef) ? asset.priceRef : null;
  if (asset.autoPrice) return asset.autoPrice.ref && hasSource(asset.autoPrice.ref) ? asset.autoPrice.ref : null;
  const known = KNOWN_COINS[asset.id];
  if (!known) return null;
  return known.usdPeg ? { coingeckoId: known.coingeckoId, usdPeg: true } : { coingeckoId: known.coingeckoId };
}

/**
 * The price source as text: stored prices belong to one source; another key means other prices. Without a user
 * mapping, a registry coin is its fixed CoinGecko id whatever pairs were found, and a CoinGecko id found next to
 * exchange pairs is the same coin (it had to agree with them), so adding or losing a pair or that id is no new source.
 */
export function priceSourceKey(asset: Asset): string {
  const ref = resolvePriceRef(asset);
  const registry = asset.kind === 'fiat' ? undefined : KNOWN_COINS[asset.id];
  if (ref && !asset.priceRef && registry) return JSON.stringify({ coingeckoId: registry.coingeckoId });
  if (ref && !asset.priceRef && ref.markets?.length) {
    // A pair that stopped or started trading again is the same source.
    const { coingeckoId: _sameCoin, ...pairs } = ref;
    return JSON.stringify({ ...pairs, markets: ref.markets.map(({ venue, symbol, quote }) => ({ venue, symbol, quote })) });
  }
  return JSON.stringify(ref);
}

/** The note for a user mapping to a CoinGecko id while no key is set: CoinGecko is not asked, so it has no price. */
export function mappingWithoutKeyNote(asset: Asset, coingeckoUsable: boolean): string | null {
  const id = asset.kind === 'fiat' ? undefined : asset.priceRef?.coingeckoId;
  return id && !coingeckoUsable ? `It is mapped to CoinGecko ${id}, but no CoinGecko key is set, so nothing prices it. Enter a free key in Settings, or remove the mapping.` : null;
}

/** The exchange pair of a crypto asset on one venue, if its price reference has one. */
export function marketOf(asset: Asset, venue: PriceVenue) {
  return asset.kind === 'crypto' ? resolvePriceRef(asset)?.markets?.find((market) => market.venue === venue) : undefined;
}

export const VENUE_NAMES: Record<PriceVenue, string> = { binance: 'Binance', kraken: 'Kraken', revolutx: 'Revolut X' };

/** Readable sources in the order the price service asks them, e.g. ["CoinGecko sui", "Binance SUIUSDT"]. */
export function priceSourceLabels(asset: Asset, coingeckoUsable: boolean): string[] {
  if (isFuturesPosition(asset.id)) return ['Kraken Futures'];
  const ref = resolvePriceRef(asset);
  if (!ref) return [];
  if (ref.fiat) return ref.fiat === 'CHF' ? [] : [`${ECB_CURRENCIES.has(ref.fiat) ? 'ECB' : 'Central banks'} ${ref.fiat}`];
  if (ref.isin) return [`Yahoo Finance ${ref.isin}`];
  return [
    ...(ref.coingeckoId && coingeckoUsable ? [`CoinGecko ${ref.coingeckoId}`] : []),
    ...(ref.markets ?? []).map((market) => `${VENUE_NAMES[market.venue]} ${market.symbol}`),
    ...(ref.usdPeg ? ['1 USD (stablecoin)'] : []),
  ];
}

// Finds a price source for an asset without a user mapping (DESIGN.md 2.4). A wrong match would silently corrupt the net
// worth, so the rules are strict: the exchange the asset is held on decides what the ticker means, every other source
// must agree with its current price, and anything unclear stays unpriced with a note.
import { PRICE_VENUES, type AutoPrice, type Market, type PriceRef, type PriceVenue } from '@wealthview/shared';
import { VENUE_NAMES } from './assets';
import type { CoinMarket } from './coingecko';
import type { CoinListItem, Listings } from './listings';

/** Quote assets per exchange, best first. USD stablecoins count as 1 USD; BTC goes through BTCUSDT of the same day. */
const QUOTES: Record<PriceVenue, string[]> = {
  binance: ['USDT', 'USDC', 'FDUSD', 'BTC'],
  kraken: ['USD', 'USDC', 'USDT'],
  revolutx: ['USD', 'USDC', 'USDT'],
};

/**
 * Largest price difference between two sources of the same coin. The last trade of
 * a thin pair can be 7 % off. A different coin under the same ticker practically never lands this close.
 */
const AGREEMENT = 0.1;

/** The same limit as the notes name it. */
const AGREEMENT_TEXT = `${AGREEMENT * 100} %`;

/** An exchange pair found for an asset, with its current price in USD (undefined: no current price). */
export interface Candidate {
  market: Market;
  active: boolean;
  usd?: number;
}

/** The best pair of the asset on each exchange (trading pairs first, then by quote), in the order of PRICE_VENUES. */
export function candidateMarkets(assetId: string, listings: Listings): Omit<Candidate, 'usd'>[] {
  return PRICE_VENUES.flatMap((venue) => {
    const quotes = QUOTES[venue];
    const best = listings.markets[venue]
      .filter((item) => item.base === assetId && quotes.includes(item.quote))
      .sort((a, b) => Number(b.active) - Number(a.active) || quotes.indexOf(a.quote) - quotes.indexOf(b.quote))[0];
    return best ? [{ market: { venue, symbol: best.symbol, quote: best.quote }, active: best.active }] : [];
  });
}

/** CoinGecko coins whose symbol is the asset's (case does not matter). */
export function coingeckoCandidates(symbol: string, coins: CoinListItem[]): string[] {
  const wanted = symbol.toLowerCase();
  return coins.filter((coin) => coin.symbol.toLowerCase() === wanted).map((coin) => coin.id);
}

const agrees = (price: number | null | undefined, anchor: number) => price != null && price > 0 && Math.abs(price / anchor - 1) <= AGREEMENT;
const label = (candidate: Candidate) => `${VENUE_NAMES[candidate.market.venue]} ${candidate.market.symbol}`;

interface ResolveInput {
  symbol: string;
  /** Exchanges with listings the asset is held on (its Kraken or Revolut X source). */
  heldOn: PriceVenue[];
  candidates: Candidate[];
  /** CoinGecko coins with the asset's symbol: rank and USD price now (null if CoinGecko has none). null = no key. */
  coingecko: Map<string, CoinMarket> | null;
  /** A CoinGecko key is configured (CoinGecko may still have failed: then `coingecko` is null and `complete` false). */
  withCoingecko: boolean;
  /** Every listing and CoinGecko could be read. */
  complete: boolean;
  /** Exchanges whose listing is older than a day: their trading state may be out of date. */
  stale?: PriceVenue[];
  /** The registry's CoinGecko id (a fixed identity): used instead of a lookup by symbol, unless the ticker is unclear. */
  registryCoingeckoId?: string;
  now: Date;
}

/**
 * The rules, in order:
 * 1. Held on exchanges with listings: each of them must list it, and the first one's pair is the anchor. Not listed there: unpriced.
 *    Held on two such exchanges whose prices disagree: two coins under one ticker, unpriced.
 * 2. Held elsewhere (a wallet): the first exchange in the order Binance, Kraken, Revolut X with a current price is the anchor.
 * 3. Every other pair is used only if it trades and its price is within 10 % of the anchor's.
 * 4. CoinGecko (with a key): exactly one ranked coin with that symbol whose price agrees with the anchor (without an
 *    anchor: exactly one ranked coin). Several: none is used.
 * 5. No anchor at all: a single delisted pair (history only) is used; several are ambiguous.
 */
export function resolvePrice(input: ResolveInput): AutoPrice {
  const { symbol, heldOn, candidates, coingecko } = input;
  const notes: string[] = [];
  let settled = input.complete;
  const result = (ref: PriceRef | null): AutoPrice => ({
    ref,
    note: notes.length > 0 ? notes.join(' ') : null,
    resolvedAt: input.now.toISOString(),
    withCoingecko: input.withCoingecko,
    heldOn,
    settled,
  });

  let anchor: Candidate | undefined;
  let kept: Candidate[] = [];
  if (heldOn.length > 0) {
    const own = candidates.filter((candidate) => heldOn.includes(candidate.market.venue));
    const unlisted = heldOn.filter((venue) => !own.some((candidate) => candidate.market.venue === venue));
    if (unlisted.length > 0) {
      // A registry coin keeps its fixed identity (e.g. MATIC after Kraken moved it to POL); others are unclear.
      const registry = input.registryCoingeckoId;
      notes.push(
        registry
          ? `${unlisted.map((venue) => VENUE_NAMES[venue]).join(' and ')}, where ${symbol} is held, does not list it, so only its fixed CoinGecko id is used${input.withCoingecko ? '' : ', which needs a CoinGecko key'}.`
          : `${unlisted.map((venue) => VENUE_NAMES[venue]).join(' and ')}, where ${symbol} is held, does not list it, so no other source can be matched safely. Map it in Settings.`,
      );
      return result(registry ? { coingeckoId: registry } : null);
    }
    // Only a trading pair's price says what the ticker means now; a delisted one is history only.
    const trading = (candidate: Candidate) => candidate.active && candidate.usd !== undefined;
    anchor = own.find(trading);
    // A held exchange whose pair has no current price (or does not trade) cannot be compared yet: asked again in a day.
    if (!own.every(trading)) settled = false;
    const clash = anchor && own.find((candidate) => trading(candidate) && !agrees(candidate.usd, anchor!.usd!));
    if (clash) {
      // Two fresh prices of trading pairs with fresh listings decide this, whatever else (e.g. CoinGecko) was missing.
      if (![anchor!, clash].some((candidate) => input.stale?.includes(candidate.market.venue))) settled = true;
      notes.push(`${label(anchor!)} and ${label(clash)}, where ${symbol} is held, quote prices more than ${AGREEMENT_TEXT} apart: two coins under one ticker. Map it in Settings.`);
      return result(null);
    }
    if (!anchor) {
      kept = [own[0]!];
      notes.push(`${label(own[0]!)} ${own[0]!.active ? 'has no current price' : 'does not trade'}, so no other source is compared.`);
    }
  } else {
    anchor = candidates.find((candidate) => candidate.active && candidate.usd !== undefined);
    if (!anchor && candidates.length === 1) kept = [candidates[0]!];
    if (!anchor && candidates.length > 1) notes.push(`${candidates.map(label).join(', ')} list ${symbol}, but none trades with a current price to compare.`);
  }
  if (anchor) {
    for (const candidate of candidates) {
      if (candidate === anchor || (candidate.active && agrees(candidate.usd, anchor.usd!))) kept.push(candidate);
      else if (!candidate.active || candidate.usd === undefined) notes.push(`${label(candidate)} left out: it does not trade, so it cannot be compared with ${label(anchor)}.`);
      else notes.push(`${label(candidate)} left out: its price is more than ${AGREEMENT_TEXT} away from ${label(anchor)}.`);
    }
  }

  let coingeckoId = input.registryCoingeckoId;
  if (!coingeckoId && coingecko && coingecko.size > 0 && (anchor || kept.length === 0)) {
    const ranked = [...coingecko].filter(([, coin]) => coin.rank !== null && coin.usd !== null && (!anchor || agrees(coin.usd, anchor.usd!)));
    if (ranked.length === 1) coingeckoId = ranked[0]![0];
    if (ranked.length > 1) notes.push(`CoinGecko has ${ranked.length} coins named ${symbol} (${ranked.map(([id]) => id).join(', ')}); none is used.`);
  }

  const markets = PRICE_VENUES.flatMap((venue) =>
    kept.filter((candidate) => candidate.market.venue === venue).map((candidate) => (candidate.active ? candidate.market : { ...candidate.market, delisted: true })),
  );
  if (markets.length === 0 && !coingeckoId) {
    if (notes.length === 0) notes.push(input.withCoingecko ? `No exchange${coingecko ? ' and no CoinGecko coin' : ''} lists ${symbol}. Map it in Settings.` : `No exchange lists ${symbol}. CoinGecko covers more coins with a free key: Settings, Price sources.`);
    return result(null);
  }
  return result({ ...(coingeckoId ? { coingeckoId } : {}), ...(markets.length > 0 ? { markets } : {}) });
}

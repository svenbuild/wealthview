// What a trade is worth (DESIGN.md 2.5). One rule for the bookings (replay.ts) and the tax statement.
import type Big from 'big.js';

interface TradeLeg {
  accountId: string;
  assetId: string;
  chfValueOverride: number | null;
  quoteChf: number | null;
}

/** What one account gives or receives of one asset. */
export interface Move<L> {
  leg: L;
  quantity: Big;
}

interface TradeSides<L> {
  /** Both sides and what netted to 0. */
  moves: Move<L>[];
  arriving: Move<L>[];
  leaving: Move<L>[];
}

/** The trade legs netted per account and asset: a same-asset refund only reduces what leaves. */
export function tradeSides<L extends TradeLeg>(principal: L[], amountOf: (leg: L) => Big): TradeSides<L> {
  const net = new Map<string, Move<L>>();
  for (const leg of principal) {
    const key = `${leg.accountId}|${leg.assetId}`;
    const known = net.get(key);
    if (known) known.quantity = known.quantity.plus(amountOf(leg));
    else net.set(key, { leg, quantity: amountOf(leg) });
  }
  const moves = [...net.values()];
  return { moves, arriving: moves.filter((move) => move.quantity.gt(0)), leaving: moves.filter((move) => move.quantity.lt(0)) };
}

export interface Valuation {
  /** An exact CHF amount in the display currency; null without a rate. */
  fromChf(chf: number | null): number | null;
  /** |quantity| x price of the day; null without a price. */
  marketValue(assetId: string, quantity: Big): number | null;
  isFiat(assetId: string): boolean;
}

/**
 * The first available of: the user's value, the reported CHF quote (`legs`: the trade legs, then the fees), a side with a
 * fiat leg (received first), the given side, the received side; when no side is fully priced, the priced fiat legs of the
 * received side alone.
 */
export function tradeValue<L extends TradeLeg>(legs: L[], { arriving, leaving }: Pick<TradeSides<L>, 'arriving' | 'leaving'>, { fromChf, marketValue, isFiat }: Valuation): number | null {
  const value = (move: Move<L>) => marketValue(move.leg.assetId, move.quantity);
  const sideValue = (side: Move<L>[]) => {
    const values = side.map(value);
    return side.length === 0 || values.some((item) => item === null) ? null : values.reduce<number>((sum, item) => sum + item!, 0);
  };
  const fiatOf = (side: Move<L>[]) => side.filter((move) => isFiat(move.leg.assetId));
  const pricedFiat = fiatOf(arriving).map(value).filter((item) => item !== null);
  return (
    fromChf(legs.find((leg) => leg.chfValueOverride !== null)?.chfValueOverride ?? null) ??
    fromChf(legs.find((leg) => leg.quoteChf !== null)?.quoteChf ?? null) ??
    (fiatOf(arriving).length > 0 ? sideValue(arriving) : null) ??
    (fiatOf(leaving).length > 0 ? sideValue(leaving) : null) ??
    sideValue(leaving) ??
    sideValue(arriving) ??
    (pricedFiat.length > 0 ? pricedFiat.reduce((sum, item) => sum + item, 0) : null)
  );
}

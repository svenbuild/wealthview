// Buy and sell marks on a price line. A coin bought every day would get a solid band of triangles: trades of one side
// that fall within the same few pixels of the time axis share one mark, placed at their quantity-weighted day and
// average price and drawn a little larger than the mark of a single trade. With few trades every trade keeps its own
// mark. The groups follow the chart width and range; they are made once per drawing, never per pointer move.
import uPlot from 'uplot';

export interface TradeMarker {
  day: string;
  side: 'buy' | 'sell';
  /** Quantity of the asset (decimal string). */
  quantity: string;
  /** Price of the asset that day; null = unknown (the mark then sits on the price line). */
  price: number | null;
}

/** A trade on the chart: x in Unix seconds of its day. */
export interface Trade {
  x: number;
  side: 'buy' | 'sell';
  quantity: number;
  price: number;
}

/** One mark: a single trade (count 1) or trades of one side close together. */
export interface TradeGroup {
  side: 'buy' | 'sell';
  /** Number of the time axis slice (BUCKET_WIDTH pixels wide) the trades fall into. */
  bucket: number;
  count: number;
  quantity: number;
  /** Quantity-weighted average price and day (Unix seconds). */
  price: number;
  x: number;
}

/** Width of a time axis slice in CSS pixels: the trades of one side within it share a mark. */
export const BUCKET_WIDTH = 12;

/** Slice of the time axis a position (CSS pixels from the plot's left edge) falls into. */
export function bucketOf(left: number): number {
  return Math.floor(left / BUCKET_WIDTH);
}

/**
 * Groups the trades per side and slice of the time axis; `position` gives the pixel position of a day. Buys come
 * first, so a sell drawn after them stays visible among many buys. Trades without a quantity weigh equally.
 */
export function groupTrades(trades: Trade[], position: (x: number) => number): TradeGroup[] {
  const slices = new Map<string, { side: Trade['side']; bucket: number; trades: Trade[] }>();
  for (const trade of trades) {
    const bucket = bucketOf(position(trade.x));
    const key = `${trade.side} ${bucket}`;
    const slice = slices.get(key) ?? { side: trade.side, bucket, trades: [] };
    slice.trades.push(trade);
    slices.set(key, slice);
  }
  const groups = [...slices.values()].map(({ side, bucket, trades: items }) => {
    const quantity = items.reduce((sum, trade) => sum + trade.quantity, 0);
    const weight = (trade: Trade) => (quantity > 0 ? trade.quantity : 1);
    const total = quantity > 0 ? quantity : items.length;
    const average = (value: (trade: Trade) => number) => items.reduce((sum, trade) => sum + weight(trade) * value(trade), 0) / total;
    return { side, bucket, count: items.length, quantity, price: average((trade) => trade.price), x: average((trade) => trade.x) };
  });
  return groups.sort((a, b) => (a.side === b.side ? a.bucket - b.bucket : a.side === 'buy' ? -1 : 1));
}

/**
 * Size of a mark in CSS pixels: `base` for a single trade; a group is a third larger, up to two thirds larger for the
 * group with the largest quantity of its chart.
 */
export function markSize(group: TradeGroup, largest: number, base: number): number {
  if (group.count === 1) return base;
  const share = largest > 0 ? Math.min(group.quantity / largest, 1) : 0;
  return base * (1.33 + 0.34 * Math.sqrt(share));
}

/**
 * Draws the marks: buys green below the price, pointing up; sells red above it, pointing down; inside the plot.
 * Returns the groups it drew, for the readout.
 */
export function drawTrades(u: uPlot, trades: Trade[], colors: { buy: string; sell: string }, base: number): TradeGroup[] {
  const groups = groupTrades(trades, (x) => u.valToPos(x, 'x'));
  const largest = Math.max(0, ...groups.filter((group) => group.count > 1).map((group) => group.quantity));
  const { ctx } = u;
  const { left: plotLeft, top: plotTop, width: plotWidth, height: plotHeight } = u.bbox;
  ctx.save();
  ctx.beginPath();
  ctx.rect(plotLeft, plotTop, plotWidth, plotHeight);
  ctx.clip();
  for (const group of groups) {
    const size = markSize(group, largest, base) * uPlot.pxRatio;
    const buy = group.side === 'buy';
    // A mark needs its full height (tip gap and triangle) between the price and the plot edge.
    const reach = size * 2.8;
    const left = u.valToPos(group.x, 'x', true);
    const price = Math.min(Math.max(u.valToPos(group.price, 'y', true), plotTop + (buy ? 0 : reach)), plotTop + plotHeight - (buy ? reach : 0));
    const tip = buy ? price + size * 1.2 : price - size * 1.2;
    const end = buy ? tip + size * 1.6 : tip - size * 1.6;
    ctx.fillStyle = buy ? colors.buy : colors.sell;
    ctx.beginPath();
    ctx.moveTo(left, tip);
    ctx.lineTo(left - size, end);
    ctx.lineTo(left + size, end);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  return groups;
}

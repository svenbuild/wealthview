// Price lookup for the replay: end-of-day prices in the display currency, gaps filled with the last known price.
// The replay walks the days forward, so each asset keeps a cursor into its sorted observations.
import type { DisplayCurrency } from '@wealthview/shared';
import type { EngineLatestPrice, EnginePrice } from './index';
import { compareText } from './lists';

/** The observations of one asset, oldest first. */
interface PriceSeries {
  days: string[];
  prices: number[];
}

const seriesOfList = new WeakMap<EnginePrice[], Map<string, PriceSeries>>();

/** A price list by asset. Grouped once per list: the server uses the same one for every run and page until a price changes. */
export function priceSeries(prices: EnginePrice[]): Map<string, PriceSeries> {
  const known = seriesOfList.get(prices);
  if (known) return known;
  const byAsset = new Map<string, EnginePrice[]>();
  for (const price of prices) {
    const rows = byAsset.get(price.assetId);
    if (rows) rows.push(price);
    else byAsset.set(price.assetId, [price]);
  }
  const series = new Map<string, PriceSeries>();
  for (const [assetId, rows] of byAsset) {
    rows.sort((a, b) => compareText(a.day, b.day));
    series.set(assetId, { days: rows.map((row) => row.day), prices: rows.map((row) => row.price) });
  }
  seriesOfList.set(prices, series);
  return series;
}

/** Last price on or before a day; null before the first one. */
export function lastPrice(series: PriceSeries, day: string): number | null {
  let low = 0;
  let high = series.days.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (series.days[middle]! <= day) low = middle + 1;
    else high = middle;
  }
  return low === 0 ? null : series.prices[low - 1]!;
}

interface Cursor extends PriceSeries {
  /** Index of the last observation on or before the current day (-1 = none yet). */
  cursor: number;
}

export class PriceBook {
  private readonly series = new Map<string, Cursor>();
  private readonly latest = new Map<string, number>();
  private day = '';

  constructor(
    private readonly currency: DisplayCurrency,
    private readonly today: string,
    prices: EnginePrice[],
    latest: EngineLatestPrice[],
  ) {
    const finite = prices.every((price) => Number.isFinite(price.price)) ? prices : prices.filter((price) => Number.isFinite(price.price));
    for (const [assetId, series] of priceSeries(finite)) this.series.set(assetId, { ...series, cursor: -1 });
    for (const price of latest) if (Number.isFinite(price.price)) this.latest.set(price.assetId, price.price);
  }

  /** Moves to a day; days must not go backwards. */
  setDay(day: string): void {
    if (day < this.day) throw new Error(`PriceBook days must not go backwards (${day} < ${this.day})`);
    this.day = day;
  }

  /** Price of one unit on the current day: 1 for the display currency, latest price on `today`, else end of day. */
  price(assetId: string): number | null {
    if (assetId === this.currency) return 1;
    if (this.day === this.today) {
      const latest = this.latest.get(assetId);
      if (latest !== undefined) return latest;
    }
    const series = this.series.get(assetId);
    if (!series) return null;
    while (series.cursor + 1 < series.days.length && series.days[series.cursor + 1]! <= this.day) series.cursor++;
    return series.cursor >= 0 ? series.prices[series.cursor]! : null;
  }
}

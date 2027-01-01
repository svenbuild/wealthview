// Time series chart of a hero card (uPlot): edge to edge with the value axis on the right, optionally on a log scale, a
// 2px line in the given color over a soft fill that fades out downwards, a slim readout line above the plot (see
// ChartFrame) and the hovered day reported to the card (which may show it in its big number).
import { useCallback, useMemo, useRef, type ReactNode } from 'react';
import type uPlot from 'uplot';
import type { DisplayCurrency, TimeSeries } from '@wealthview/shared';
import { formatCount, formatLongDay, formatNumber, formatQuantity, formatValue, type ValueFormat } from '../format';
import { useLook } from '../look';
import { useAmountsHidden } from '../privacy';
import { ChartFrame, type Readout, type ReadoutItem } from './ChartFrame';
import { bucketOf, drawTrades, type Trade, type TradeGroup, type TradeMarker } from './markers';
import { baseOptions, cssColor, daySeconds, withAlpha } from './uplot';
import { widestPoints } from './widest';

export type { TradeMarker } from './markers';

interface TimeChartProps {
  data: TimeSeries;
  format: ValueFormat;
  currency?: DisplayCurrency;
  height?: number;
  /** Series keys drawn as dashed reference lines (e.g. average buy price). */
  dashed?: string[];
  /** Series keys of market prices: in the readout with the price format, visible in privacy mode. */
  priceKeys?: string[];
  /** Buy and sell marks on the first series (grouped when they are close, see markers.ts). */
  markers?: TradeMarker[];
  /** Unit of the trade quantities in the readout (the asset's symbol). */
  tradeUnit?: string;
  /** Color of the first series (default: the data color). */
  color?: string;
  /** Called with the hovered day index, null when the pointer leaves. */
  onHover?(index: number | null): void;
  /**
   * Logarithmic value axis. Values at or below zero have no place on it and are left out of the drawing
   * (the readout still shows them); a chart without any value above zero stays linear.
   */
  logScale?: boolean;
  /** More toggles in the chart's tools row (Lin / Log). */
  tools?: ReactNode;
}

// Stable defaults: a new [] on every render would rebuild the chart on every hover.
const NO_KEYS: string[] = [];
const NO_MARKERS: TradeMarker[] = [];

/** The trade marks as last drawn: their groups and the time axis slice of a day (by its index). */
interface TradeLayout {
  trades: Trade[];
  groups: TradeGroup[];
  bucketAt(index: number): number;
}

export function TimeChart({
  data,
  format,
  currency,
  height = 240,
  dashed = NO_KEYS,
  priceKeys = NO_KEYS,
  markers = NO_MARKERS,
  tradeUnit = '',
  color,
  onHover,
  logScale = false,
  tools,
}: TimeChartProps) {
  // Privacy mode rebuilds the chart without amount labels on its axis.
  const hidden = useAmountsHidden();
  const look = useLook();
  // Written on every drawing (also each frame of a zoom), read when the readout renders: a ref, not state.
  const tradeLayout = useRef<TradeLayout | null>(null);
  const chart = useMemo(() => {
    const x = data.days.map(daySeconds);
    const known = data.series.map((item) => item.values);
    // Nothing to draw (no days, or every value unknown): the frame shows the empty text.
    if (!known.some((items) => items.some((value) => value !== null))) return null;
    const log = logScale && known.some((items) => items.some((value) => value !== null && value > 0));
    const values = log ? known.map((items) => items.map((value) => (value !== null && value > 0 ? value : null))) : known;
    const heroColor = color ?? cssColor('--data');
    const series: uPlot.Series[] = data.series.map((item, index) => {
      // A value with no neighbours has no line to draw (one day, or a known day between gaps): show it as a point.
      const plotted = values[index]!;
      const isolated = plotted.flatMap((value, i) => (value !== null && (plotted[i - 1] ?? null) === null && (plotted[i + 1] ?? null) === null ? [i] : []));
      const points: uPlot.Series['points'] = isolated.length > 0 ? { show: true, filter: isolated, space: 0 } : { show: false };
      return { ...heroSeries(item.label, index === 0 ? heroColor : cssColor('--muted'), index === 0, dashed.includes(item.key)), points };
    });
    // Trade marks are grouped on every drawing (size and range known then, never per pointer move); the readout
    // learns the groups from it.
    const trades = tradesOnChart(markers, data.days, x, values[0] ?? [], log, hidden);
    const draw =
      trades.length > 0
        ? (u: uPlot) => {
            const groups = drawTrades(u, trades, { buy: cssColor('--positive'), sell: cssColor('--negative') }, 3);
            tradeLayout.current = { trades, groups, bucketAt: (index) => bucketOf(u.valToPos(x[index]!, 'x')) };
          }
        : undefined;
    const options = baseOptions({ height, format, currency, includeZero: false, series, draw, bare: true, masked: hidden, log });
    // A single day: half a day on each side, so the axis shows that day and not some years around it.
    if (x.length === 1) options.scales!.x = { time: true, range: () => [x[0]! - 43200, x[0]! + 43200] };
    return { config: { options, data: [x, ...values] as uPlot.AlignedData }, trades };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the colors are read from the page
  }, [data, height, format, currency, dashed, markers, color, hidden, logScale, look]);

  const readoutAt = useCallback(
    (index: number): Readout => {
      // It never shows "n/a": a missing value is said in words.
      const text = (value: number | null, key: string) => (value === null ? 'none' : formatValue(value, priceKeys.includes(key) ? 'price' : format, currency));
      const items: ReadoutItem[] = data.series.map((item, position) => ({
        key: item.key,
        label: item.label,
        // The swatches match the lines: the first line in its color, the others muted.
        colorVar: position === 0 ? '--data' : '--muted',
        color: position === 0 ? color : undefined,
        dashed: dashed.includes(item.key),
        value: text(item.values[index] ?? null, item.key),
      }));
      return { title: data.days[index] ? formatLongDay(data.days[index]) : '', items };
    },
    [data, format, currency, dashed, priceKeys, color],
  );

  const widestAt = useMemo(() => widestPoints(data, format), [data, format]);

  // The trades under the finger, or (nothing hovered) how many the chart shows.
  const tradeNote = (index: number | null): ReactNode => {
    if (index === null) {
      const shown = chart?.trades ?? [];
      const buys = shown.filter((trade) => trade.side === 'buy').length;
      const sells = shown.length - buys;
      return (
        <>
          <span className="chart-readout-item">
            <i className="key-buy" aria-hidden="true" /> {formatCount(buys)} {buys === 1 ? 'buy' : 'buys'}
          </span>
          <span className="chart-readout-item">
            <i className="key-sell" aria-hidden="true" /> {formatCount(sells)} {sells === 1 ? 'sell' : 'sells'}
          </span>
        </>
      );
    }
    const layout = tradeLayout.current?.trades === chart?.trades ? tradeLayout.current : null;
    const bucket = layout?.bucketAt(index);
    return layout?.groups
      .filter((group) => group.bucket === bucket)
      .map((group) => (
        <span className="chart-readout-item" key={group.side}>
          <i className={`key-${group.side}`} aria-hidden="true" /> {tradeText(group, tradeUnit, currency)}
        </span>
      ));
  };

  return (
    <ChartFrame
      config={chart?.config ?? null}
      height={height}
      label={data.series.map((item) => item.label).join(', ')}
      count={data.days.length}
      readoutAt={readoutAt}
      widestAt={widestAt}
      compact
      note={markers.length > 0 ? tradeNote : undefined}
      onHover={onHover}
      zoomKey={data}
      tools={tools}
    />
  );
}

/**
 * The trades within the chart's days, at their day's position. Their price is the one of their day (the line's when
 * it is unknown); a trade without a price there, or without one above zero on a log axis, has no place and is left out.
 * In privacy mode the quantities are left out too: every trade weighs the same, so neither the place nor the size of
 * a mark tells how much was bought.
 */
function tradesOnChart(markers: TradeMarker[], days: string[], x: number[], line: (number | null)[], log: boolean, hidden: boolean): Trade[] {
  const dayIndex = new Map(days.map((day, index) => [day, index]));
  return markers.flatMap((marker) => {
    const index = dayIndex.get(marker.day.slice(0, 10));
    if (index === undefined) return [];
    const price = marker.price ?? line[index] ?? null;
    if (price === null || (log && price <= 0)) return [];
    return [{ x: x[index]!, side: marker.side, quantity: hidden ? 0 : Number(marker.quantity), price }];
  });
}

/**
 * "Buy 0.0021 BTC, about 61'420.00"; a group: "12 buys, 0.0214 BTC, about 61'420.00". The price is the price of the
 * day (of a group: weighted by the quantities), not the fill price, hence "about". Quantity and price are hidden in
 * privacy mode: a group's price would tell how its hidden quantities compare.
 */
export function tradeText(group: TradeGroup, unit: string, currency?: DisplayCurrency): string {
  // Below the 8 decimals of formatNumber a quantity would read 0: written out to 12 decimals then.
  const amount = group.quantity > 0 && group.quantity < 1e-8 ? formatQuantity(group.quantity.toFixed(12).replace(/0+$/, '')) : formatNumber(group.quantity);
  const quantity = `${amount} ${unit}`.trim();
  const price = formatValue(group.price, 'money', currency);
  if (group.count === 1) return `${group.side === 'buy' ? 'Buy' : 'Sell'} ${quantity}, about ${price}`;
  return `${formatCount(group.count)} ${group.side}s, ${quantity}, about ${price}`;
}

/** A hero line: 2px, the main one over a fill that fades out downwards, reference lines dashed. */
function heroSeries(label: string, stroke: string, filled: boolean, dashed: boolean): uPlot.Series {
  return {
    label,
    stroke,
    width: 2,
    dash: dashed ? [4, 4] : undefined,
    fill: filled ? (u) => fadingFill(u, stroke) : undefined,
    fillTo: (u) => u.scales.y!.min!,
  };
}

function fadingFill(u: uPlot, stroke: string): CanvasGradient {
  const gradient = u.ctx.createLinearGradient(0, u.bbox.top, 0, u.bbox.top + u.bbox.height);
  gradient.addColorStop(0, withAlpha(stroke, 0.3));
  gradient.addColorStop(1, withAlpha(stroke, 0));
  return gradient;
}

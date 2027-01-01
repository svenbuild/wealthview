// Bar chart per month (uPlot bars): one series upwards, an optional second one downwards (e.g. outflows).
import { useCallback, useMemo } from 'react';
import uPlot from 'uplot';
import type { DisplayCurrency } from '@wealthview/shared';
import { formatMonth, formatValue, type ValueFormat } from '../format';
import { useLook } from '../look';
import { useAmountsHidden } from '../privacy';
import { ChartFrame, type Readout, type ReadoutItem } from './ChartFrame';
import { baseOptions, cssColor, cssPixels, daySeconds, withAlpha } from './uplot';

interface MonthBarsProps {
  /** YYYY-MM per bar. */
  months: string[];
  /** One or two series; a second series is drawn downwards (e.g. outflows). */
  series: { key: string; label: string; values: number[] }[];
  format: ValueFormat;
  currency?: DisplayCurrency;
  height?: number;
}

/** Upwards bars use the first series color, downwards bars the sixth (warm) one. */
const COLOR_VARS = ['--series-1', '--series-6'];
/** Widest bar in CSS pixels. */
const MAX_BAR_WIDTH = 28;

export function MonthBars({ months, series, format, currency, height = 200 }: MonthBarsProps) {
  const [up, down] = series;
  // Privacy mode rebuilds the chart without amount labels on its axis.
  const hidden = useAmountsHidden();
  const look = useLook();
  const hasData = months.length > 0 && series.some((item) => item.values.some((value) => value !== 0));

  const config = useMemo(() => {
    if (!hasData) return null;
    const x = months.map((month) => daySeconds(`${month}-01`));
    // uPlot sets the corner radius as a share of the bar width: --radius-small on the widest bar, proportionally
    // less on narrower ones. Only the value end is round; the end on the zero line stays square.
    const radius = cssPixels('--radius-small') / MAX_BAR_WIDTH;
    const bars = uPlot.paths.bars!({ size: [0.56, MAX_BAR_WIDTH], align: 0, radius: [radius, 0] });
    const columns = [up, down].filter((item) => item !== undefined).map((item, index) => {
      const color = cssColor(COLOR_VARS[index]!);
      return {
        values: index === 0 ? item.values : item.values.map((value) => -value),
        series: { label: item.label, stroke: color, width: 0, fill: withAlpha(color, 0.6), paths: bars, points: { show: false } } as uPlot.Series,
      };
    });
    const options = baseOptions({ height, format, currency, includeZero: true, series: columns.map((column) => column.series), masked: hidden });
    // Bars sit between month ticks: pad the time axis by half a month on both sides.
    const half = 15 * 86400;
    options.scales!.x = { time: true, range: () => [x[0]! - half, x[x.length - 1]! + half] };
    return { options, data: [x, ...columns.map((column) => column.values)] as uPlot.AlignedData };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the colors are read from the page
  }, [months, up, down, height, format, currency, hasData, hidden, look]);

  const readoutAt = useCallback(
    (index: number): Readout => {
      const items: ReadoutItem[] = series.map((item, position) => ({
        key: item.key,
        label: item.label,
        colorVar: COLOR_VARS[position],
        value: formatValue(item.values[index] ?? null, format, currency),
      }));
      if (down && up) {
        const net = (up.values[index] ?? 0) - (down.values[index] ?? 0);
        items.push({ key: 'net', label: 'Net', value: formatValue(net, format, currency) });
      }
      return { title: months[index] ? formatMonth(months[index]) : '', items };
    },
    [series, up, down, months, format, currency],
  );

  return (
    <ChartFrame
      config={config}
      height={height}
      label={series.map((item) => item.label).join(', ')}
      count={months.length}
      readoutAt={readoutAt}
    />
  );
}

// The readout above a chart gives each value the width of its widest text (ChartFrame.tsx). Writing out every value of
// every day only to measure it took most of the time a chart over a few years needed to open.
import type { TimeSeries } from '@wealthview/shared';
import type { ValueFormat } from '../format';

/** Formats with a fixed number of decimals: the larger the number, the longer its text. */
const FIXED_DECIMALS = new Set<ValueFormat>(['money', 'percent', 'share', 'price', 'count']);

/**
 * Points that hold the widest text of every line of a time chart.
 * That is the largest value, the smallest one (the longest with a minus) and one without a value ("n/a"). Undefined
 * when the length does not follow the size (quantities lose their trailing zeros): every point has to be measured then.
 */
export function widestPoints(data: TimeSeries, format: ValueFormat): number[] | undefined {
  if (!FIXED_DECIMALS.has(format)) return undefined;
  const points = new Set<number>();
  const add = (valueAt: (index: number) => number | null) => {
    let largest = -1;
    let smallest = -1;
    let missing = -1;
    for (let index = 0; index < data.days.length; index++) {
      const value = valueAt(index);
      if (value === null) missing = index;
      else {
        if (largest < 0 || value > valueAt(largest)!) largest = index;
        if (smallest < 0 || value < valueAt(smallest)!) smallest = index;
      }
    }
    for (const index of [largest, smallest, missing]) if (index >= 0) points.add(index);
  };
  for (const item of data.series) add((index) => item.values[index] ?? null);
  return [...points];
}

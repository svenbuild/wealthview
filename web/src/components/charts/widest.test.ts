import { afterEach, describe, expect, it } from 'vitest';
import type { TimeSeries } from '@wealthview/shared';
import { formatValue, setCurrencyCodes, type ValueFormat } from '../format';
import { widestPoints } from './widest';

function randomFrom(seed: number): () => number {
  let state = seed;
  return () => (state = (state * 48271) % 2147483647) / 2147483647;
}

/** The longest text of every line among `points`. */
function widths(data: TimeSeries, format: ValueFormat, points: number[]): number[] {
  const longest = (text: (index: number) => string) => points.reduce((most, index) => Math.max(most, text(index).length), 0);
  const at = (line: number, index: number) => data.series[line]!.values[index] ?? null;
  return data.series.map((_item, line) => longest((index) => formatValue(at(line, index), format, 'CHF')));
}

describe('widest points of a time chart', () => {
  afterEach(() => setCurrencyCodes(false));

  it.each(['money', 'percent', 'share', 'price', 'count'] as const)('hold the longest text of every value (%s)', (format) => {
    for (let seed = 1; seed <= 300; seed++) {
      const random = randomFrom(seed);
      setCurrencyCodes(seed % 3 === 0);
      const days = Array.from({ length: 1 + Math.floor(random() * 60) }, (_, index) => `day${index}`);
      const size = 10 ** Math.floor(random() * 9 - 3);
      const value = () => (random() < 0.05 ? null : random() < 0.05 ? 0 : (random() - (seed % 2 ? 0.5 : 0.05)) * size * (random() < 0.1 ? 0.001 : 1));
      const data: TimeSeries = { days, series: ['a', 'b', 'c'].map((key) => ({ key, label: key, values: days.map(value) })) };
      const points = widestPoints(data, format)!;
      expect(points.length).toBeLessThanOrEqual(9);
      expect(widths(data, format, points), `seed ${seed}`).toEqual(widths(data, format, days.map((_day, index) => index)));
    }
  });

  it('are not known for quantities, whose trailing zeros are cut', () => {
    expect(widestPoints({ days: ['a'], series: [{ key: 'q', label: 'q', values: [1] }] }, 'number')).toBeUndefined();
  });

  it('are none without days', () => {
    expect(widestPoints({ days: [], series: [{ key: 'q', label: 'q', values: [] }] }, 'money')).toEqual([]);
  });
});

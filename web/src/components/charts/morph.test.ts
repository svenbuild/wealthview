import type uPlot from 'uplot';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { morphFrom, shapeOf } from './morph';

/** A plot 100 pixels high whose axis runs from 0 (bottom) to `top`. */
function plot(top: number) {
  const drawn: uPlot.AlignedData[] = [];
  const u = { over: { clientHeight: 100 }, valToPos: (value: number) => 100 - (value / top) * 100, posToVal: (at: number) => ((100 - at) / 100) * top, setData: (data: uPlot.AlignedData) => drawn.push(data), redraw() {} };
  return { u: u as unknown as uPlot, drawn };
}

beforeEach(() => vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] }));
afterEach(() => vi.useRealTimers());

it('moves a line from its old shape to the new one and ends with exactly the new numbers', async () => {
  // A flat line at half the height; the new one has other days, amounts and a gap.
  const before = shapeOf(plot(10).u, [[1, 2], [5, 5]]);
  const { u, drawn } = plot(1000);
  const data: uPlot.AlignedData = [[1, 2, 3], [0, null, 1000]];
  morphFrom(u, data, before, shapeOf(u, data));
  expect(drawn[0]).toEqual([[1, 2, 3], [500, null, 500]]);
  await vi.advanceTimersByTimeAsync(100);
  const [, line] = drawn.at(-1)!;
  expect(line![0]).toBeLessThan(500);
  expect(line![2]).toBeGreaterThan(500);
  await vi.advanceTimersByTimeAsync(600);
  expect(drawn.at(-1)).toBe(data);
});

it('a finger on the chart ends it at once', async () => {
  const { u, drawn } = plot(10);
  const data: uPlot.AlignedData = [[1, 2], [1, 2]];
  const morph = morphFrom(u, data, [[0, 0]], shapeOf(u, data));
  morph.finish();
  expect(drawn.at(-1)).toBe(data);
  const count = drawn.length;
  await vi.advanceTimersByTimeAsync(600);
  expect(drawn).toHaveLength(count);
});

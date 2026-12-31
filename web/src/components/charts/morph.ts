// A hero line that gets new data (another range, currency or scale) moves from the shape it had to its new one. The new
// axes are there from the first frame; only the line travels. Shapes are kept as places on the plot (0 to 1), so two
// lines with other days and other amounts can be compared.
import type uPlot from 'uplot';
import { animate, CHANGE_MS } from '../motion';

/** Per series, the height of each point: 0 top to 1 bottom, null where the line has a gap. */
export type Shape = (number | null)[][];

const plotHeight = (u: uPlot) => u.over.clientHeight || u.height;

export function shapeOf(u: uPlot, data: uPlot.AlignedData): Shape {
  const height = plotHeight(u);
  return data.slice(1).map((values) => Array.from(values as (number | null)[], (value) => (value === null ? null : u.valToPos(value, 'y') / height)));
}

/** Height of a line at `share` of its width, between its two nearest points. */
function heightAt(line: (number | null)[] | undefined, share: number): number | null {
  if (!line || line.length === 0) return null;
  const at = share * (line.length - 1);
  const left = line[Math.floor(at)] ?? null;
  const right = line[Math.ceil(at)] ?? null;
  return left === null || right === null ? (left ?? right) : left + (right - left) * (at % 1);
}

export interface Morph {
  /** Shows the finished line now. */
  finish(): void;
  stop(): void;
}

export function morphFrom(u: uPlot, data: uPlot.AlignedData, from: Shape, to: Shape): Morph {
  const height = plotHeight(u);
  const starts = to.map((line, series) => line.map((_height, index) => heightAt(from[series], line.length > 1 ? index / (line.length - 1) : 1)));
  // Without new axes: they are those of the finished line.
  const draw = (values: uPlot.AlignedData) => {
    u.setData(values, false);
    u.redraw(false);
  };
  const frame = (share: number) => {
    const lines = to.map((line, series) =>
      line.map((end, index) => {
        const start = starts[series]![index] ?? null;
        return end === null ? null : start === null ? data[series + 1]![index]! : u.posToVal((start + (end - start) * share) * height, 'y');
      }),
    );
    draw([data[0], ...lines] as uPlot.AlignedData);
  };
  frame(0);
  let moving = true;
  const finish = () => {
    if (!moving) return;
    stop();
    draw(data);
  };
  const run = animate(CHANGE_MS, frame, finish);
  const stop = () => {
    moving = false;
    run();
  };
  return { finish, stop };
}

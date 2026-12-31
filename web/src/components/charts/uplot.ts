// Shared uPlot setup for every chart: dark theme from the CSS tokens, UTC day axis, quiet grid, crosshair cursor,
// linear or logarithmic value axis.
import uPlot from 'uplot';
import type { DisplayCurrency } from '@wealthview/shared';
import { currencyCode, formatCompact, formatDecimal, isPrivate, MONTH_NAMES, type ValueFormat } from '../format';

export const DAY_SECONDS = 86400;
/** Tick steps of the day axis: whole days up to years (uPlot's own month and year lengths). */
const DAY_STEPS = [1, 2, 3, 7, 14, 30, 60, 90, 120, 180, 365, 730, 1825].map((days) => days * DAY_SECONDS);
const FONT = '500 11px Manrope, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';

/** CSS variable of a series color (index in the series list). */
export function seriesVar(index: number): string {
  return `--series-${(index % 6) + 1}`;
}

function cssVariable(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** Resolved color of a CSS variable (canvas cannot use var()). jsdom has no computed custom properties: gray then. */
export function cssColor(name: string): string {
  return cssVariable(name) || 'gray';
}

/** Pixel value of a CSS length variable such as `--radius-small`; 0 when it is not set (jsdom). */
export function cssPixels(name: string): number {
  return parseFloat(cssVariable(name)) || 0;
}

/** Hex color with alpha as rgba(). */
export function withAlpha(hex: string, alpha: number): string {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!match) return hex;
  const number = parseInt(match[1]!, 16);
  return `rgba(${(number >> 16) & 255}, ${(number >> 8) & 255}, ${number & 255}, ${alpha})`;
}

/** Unix seconds of a YYYY-MM-DD day (UTC midnight). */
export function daySeconds(day: string): number {
  return Date.parse(`${day.slice(0, 10)}T00:00:00Z`) / 1000;
}

/**
 * Axis labels. Month ticks: "Jan" style, with the year on the first tick and wherever the year changes
 * ("Feb 2024", "May", "Aug", "Nov", "Feb 2025"); a January tick shows only the year. Day ticks: "28 Dec 2026",
 * "31 Dec", "4 Jan 2027".
 */
function timeLabels(u: uPlot, splits: number[], _axis: number, _space: number, increment: number): string[] {
  let previousYear: number | null = null;
  // A chart without side padding (hero) would cut labels at its edges: those are left out.
  const edge = u.bbox.left === 0 ? 28 : -Infinity;
  const width = u.bbox.width / uPlot.pxRatio;
  return splits.map((seconds) => {
    const left = u.valToPos(seconds, 'x');
    if (left < edge || left > width - edge) return '';
    const date = new Date(seconds * 1000);
    const month = date.getUTCMonth();
    const year = date.getUTCFullYear();
    const newYear = year !== previousYear;
    previousYear = year;
    if (increment >= 28 * DAY_SECONDS) {
      if (month === 0) return String(year);
      return newYear ? `${MONTH_NAMES[month]} ${year}` : MONTH_NAMES[month]!;
    }
    return `${date.getUTCDate()} ${MONTH_NAMES[month]}${newYear ? ` ${year}` : ''}`;
  });
}

/**
 * Short value labels (125k, 25%); when two of them would read the same, exact labels with the decimals of the step.
 * In the mixed display mode the top label of a money or price axis ends with the currency code ("100k USD").
 */
export function valueLabels(splits: number[], format: ValueFormat, currency: DisplayCurrency = 'CHF', masked = false): string[] {
  // Privacy mode: an amount axis has no labels (the shape of the line stays).
  if (masked && isPrivate(format)) return splits.map(() => '');
  const labels = shortLabels(splits, format);
  const code = currencyCode(splits.at(-1) ?? null, format, currency);
  if (code) labels[labels.length - 1] += ` ${code}`;
  return labels;
}

function shortLabels(splits: number[], format: ValueFormat): string[] {
  const short = splits.map((value) => formatCompact(value, format));
  if (new Set(short).size === short.length || splits.length < 2) return short;
  // toPrecision drops float noise (0.0099999 becomes 0.01), so the step gives the right number of decimals.
  const step = Number((Math.abs(splits[1]! - splits[0]!) * (format === 'percent' ? 100 : 1)).toPrecision(6));
  // Decimals of the step written out in full (String() would give "1e-7" for tiny steps).
  const decimals = (step.toFixed(10).replace(/\.?0+$/, '').split('.')[1] ?? '').length;
  return splits.map((value) =>
    format === 'percent' ? `${formatDecimal(value * 100, decimals)}%` : formatDecimal(value, decimals),
  );
}

/** Even ticks of a linear axis: steps of 1, 2 or 5 times a power of ten, about `count` of them (never more). */
function linearSplits(min: number, max: number, count: number): number[] {
  const raw = (max - min) / Math.max(count - 1, 1);
  const power = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((factor) => factor * power).find((candidate) => candidate >= raw) ?? raw;
  const splits: number[] = [];
  // toPrecision drops float noise (0.30000000000000004). The count limit also ends a step too small to move the value.
  for (let value = Math.ceil(min / step) * step; value <= max && splits.length < count; value += step) splits.push(Number(value.toPrecision(12)));
  return splits;
}

/** Ticks m x 10^n (m one of `mantissas`) within [min, max]. */
function powerSplits(min: number, max: number, mantissas: number[]): number[] {
  const splits: number[] = [];
  for (let power = Math.floor(Math.log10(min)); 10 ** power <= max; power++) {
    for (const mantissa of mantissas) {
      const value = Number((mantissa * 10 ** power).toPrecision(12));
      if (value >= min && value <= max) splits.push(value);
    }
  }
  return splits;
}

/**
 * Ticks of a logarithmic axis with room for at most `count` labels: 1k, 2k, 5k, 10k; only the powers of ten when
 * those are too many. Fewer than three get denser steps (1k, 2k, 3k, 5k, then every 1k), and a range too narrow for
 * two of them gets even linear steps (52k to 58k).
 */
export function logSplits(min: number, max: number, count: number): number[] {
  if (!(min > 0) || !(max > min)) return [];
  const standard = powerSplits(min, max, [1, 2, 5]);
  if (standard.length > count) {
    const powers = powerSplits(min, max, [1]);
    return powers.length > count ? powers.filter((_, index) => index % 2 === 0) : powers;
  }
  // From sparse to dense.
  const fitting = [standard, powerSplits(min, max, [1, 2, 3, 5]), powerSplits(min, max, [1, 2, 3, 4, 5, 6, 7, 8, 9])].filter((splits) => splits.length <= count);
  const densest = fitting.at(-1) ?? [];
  return fitting.find((splits) => splits.length >= 3) ?? (densest.length >= 2 ? densest : linearSplits(min, max, count));
}

/**
 * Top of a log axis, raised to the next label when that costs little room (at most 15 % more axis): the highest line
 * then runs under a labelled gridline, not far above the last label (18.5k under 20k, not over 15k).
 */
export function logTop(bottom: number, top: number, count: number): number {
  const reach = top * (top / bottom) ** 0.15;
  const next = logSplits(bottom, reach, count).find((split) => split > top);
  // Only a top the axis then labels: its ticks for the new range can take another step.
  return next !== undefined && logSplits(bottom, next, count).at(-1) === next ? next : top;
}

/** Smallest vertical distance between two value labels (CSS pixels). */
const VALUE_LABEL_SPACE = 36;

/** Number of value labels that fit the plot's height. */
function valueLabelCount(u: uPlot): number {
  return Math.max(2, Math.floor(u.bbox.height / uPlot.pxRatio / VALUE_LABEL_SPACE));
}

interface BaseOptions {
  height: number;
  format: ValueFormat;
  currency?: DisplayCurrency;
  /** Keep 0 inside the value axis (bars). */
  includeZero: boolean;
  series: uPlot.Series[];
  draw?: (u: uPlot) => void;
  /** Hero chart: no side padding and no axis line, the value axis on the right (none for amounts in privacy mode). */
  bare?: boolean;
  /** Privacy mode: no labels on an amount axis. */
  masked?: boolean;
  /** Logarithmic value axis (all values must be above zero). */
  log?: boolean;
}

/** Options shared by all charts. Width is set by the frame. */
export function baseOptions({ height, format, currency, includeZero, series, draw, bare = false, masked = false, log = false }: BaseOptions): uPlot.Options {
  const muted = cssColor('--muted');
  const line = cssColor('--line');
  const axis = { stroke: muted, font: FONT, ticks: { show: false }, gap: 6 };
  // Privacy mode hides the amount axis of a hero chart altogether (the line keeps the full width).
  const labelWidth = (values: string[] | undefined) => Math.max(...(values ?? ['']).map((value) => value.length), 2) * 6.5;
  return {
    width: 600,
    height,
    tzDate: (seconds) => uPlot.tzDate(new Date(seconds * 1000), 'Etc/UTC'),
    padding: bare ? [12, 0, 0, 0] : [10, 12, 0, 4],
    legend: { show: false },
    cursor: {
      y: false,
      drag: { x: false, y: false, setScale: false },
      points: { size: 7, width: 0 },
    },
    scales: {
      x: { time: true },
      y: log
        ? {
            distr: 3,
            log: 10,
            // The same small headroom, measured on the log axis; the top up to the next label when that is close.
            range: (u, min, max) => {
              // A flat line (also two equal prices that differ in the last digit after a conversion) gets a 10 % band.
              if (!(min > 0) || !(max > min * 1.000001)) return [min * 0.9, max * 1.1];
              const pad = (max / min) ** 0.06;
              return [min / pad, logTop(min / pad, max * pad, valueLabelCount(u))];
            },
          }
        : {
            range: (_u, min, max) => {
              const low = includeZero ? Math.min(0, min) : min;
              const high = includeZero ? Math.max(0, max) : max;
              if (low === high) return uPlot.rangeNum(low, high, 0.1, true);
              // Small headroom only: snapping to round limits wastes a third of the height (122k drawn up to 150k).
              const pad = (high - low) * 0.06;
              return [includeZero && low === 0 ? 0 : low - pad, includeZero && high === 0 ? 0 : high + pad];
            },
          },
    },
    axes: [
      { ...axis, space: bare ? 90 : 64, size: 28, incrs: DAY_STEPS, grid: { show: false }, border: { show: !bare, stroke: line, width: 1 }, values: timeLabels },
      {
        ...axis,
        // A hero chart reaches the screen's edge: its value axis sits on the right, the labels left-aligned next to the
        // plot and the page's margin after them.
        ...(bare ? { side: 1, align: 1 as const, gap: 8 } : {}),
        show: !(bare && masked && isPrivate(format)),
        space: VALUE_LABEL_SPACE,
        grid: { stroke: line, width: 1 },
        // Log axis: its own ticks, already thinned to fit; uPlot's log filter would blank some of them (null).
        ...(log
          ? {
              splits: (u: uPlot, _axis: number, min: number, max: number) => logSplits(min, max, valueLabelCount(u)),
              filter: (_u: uPlot, splits: number[]) => splits,
            }
          : {}),
        values: (_u, splits) => valueLabels(splits, format, currency, masked),
        size: (u, values) => labelWidth(values) + (bare ? 12 + (parseFloat(getComputedStyle(u.root).getPropertyValue('--gutter')) || 0) : 14),
      },
    ],
    series: [{}, ...series],
    hooks: draw ? { draw: [draw] } : {},
  };
}

/** Moves the crosshair off the plot: nothing is hovered then. */
export function hideCursor(u: uPlot): void {
  u.setCursor({ left: -10, top: -10 });
}

/**
 * Lets a finger move the crosshair (uPlot itself only follows the mouse). The chart leaves vertical drags to the page
 * (CSS touch-action: pan-y): a mostly vertical drag scrolls the page and cancels the scrub, a mostly horizontal one
 * scrubs. Beside the plot, on its scale, a finger or the mouse keeps the crosshair at that edge: the last (or first) day
 * in view. It goes when the pointer leaves the chart with its scales. Returns the cleanup.
 */
export function followPointer(u: uPlot): () => void {
  const move = (event: PointerEvent) => {
    // On the plot uPlot follows the mouse itself.
    if (event.pointerType === 'mouse' && u.over.contains(event.target as Node)) return;
    const box = u.over.getBoundingClientRect();
    // The plot's right edge is the last day: it stays reachable on a chart with more days than pixels.
    const left = Math.min(Math.max(event.clientX - box.left, 0), box.width);
    u.setCursor({ left, top: Math.min(Math.max(event.clientY - box.top, 0), box.height) });
  };
  const start = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') return;
    // No mouse events after the touch: uPlot would put the crosshair back where the finger lifted.
    event.preventDefault();
    move(event);
  };
  const leave = (event: PointerEvent) => {
    if (event.pointerType === 'mouse') hideCursor(u);
  };
  // Lifting the finger, or the page taking over a vertical drag, hides the crosshair; the readout returns.
  const end = (event: PointerEvent) => {
    if (event.pointerType !== 'mouse') hideCursor(u);
  };
  // A long press opens no menu on the chart.
  const menu = (event: Event) => event.preventDefault();
  const listeners: [string, (event: never) => void][] = [
    ['pointerdown', start],
    ['pointermove', move],
    ['pointerup', end],
    ['pointercancel', end],
    ['pointerleave', leave],
    ['contextmenu', menu],
  ];
  for (const [name, listener] of listeners) u.root.addEventListener(name, listener as EventListener);
  return () => {
    for (const [name, listener] of listeners) u.root.removeEventListener(name, listener as EventListener);
  };
}

/** Moves the crosshair one point left or right with the arrow keys (Home / End jump to the ends). */
export function stepCursor(u: uPlot, key: string): boolean {
  const count = u.data[0].length;
  const current = u.cursor.idx ?? count - 1;
  const next = key === 'ArrowLeft' ? current - 1 : key === 'ArrowRight' ? current + 1 : key === 'Home' ? 0 : key === 'End' ? count - 1 : null;
  if (next === null) return false;
  const index = Math.min(Math.max(next, 0), count - 1);
  u.setCursor({ left: u.valToPos(u.data[0][index]!, 'x'), top: u.bbox.height / uPlot.pxRatio / 2 });
  return true;
}

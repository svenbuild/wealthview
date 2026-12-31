// Zoom and pan on the time axis of a chart, inside the range the page shows: the selected range pill is the outer
// limit and never changes. Only in the Move mode of the charts (ChartFrame.tsx): one finger or a mouse drag moves the
// chart sideways, two fingers pinch, the wheel zooms at the pointer, a double tap or double click resets. A mostly
// vertical finger still scrolls the page (CSS touch-action: pan-y). Only uPlot's x scale changes, at most once per
// frame: no data request and no React render while zooming.
import type uPlot from 'uplot';
import { formatLongDay } from '../format';
import { DAY_SECONDS } from './uplot';

/** A part of the time axis in Unix seconds. */
export interface TimeWindow {
  min: number;
  max: number;
}

/** The narrowest window: three days. */
export const MIN_ZOOM_SECONDS = 3 * DAY_SECONDS;
/** Zoom per wheel pixel: one wheel notch (100 px) zooms by about a fifth. */
const WHEEL_ZOOM = 0.002;

/**
 * The window after a gesture: the moment at `from` (share of the plot width, 0 = left edge) of the start window moves
 * to `to`, and the span becomes `scale` times the start span. Kept inside the full range and at least MIN_ZOOM_SECONDS
 * wide (the full range when that is shorter).
 */
export function moveWindow(start: TimeWindow, full: TimeWindow, from: number, to: number, scale: number): TimeWindow {
  const fullSpan = full.max - full.min;
  const startSpan = start.max - start.min;
  const span = Math.min(Math.max(startSpan * scale, Math.min(MIN_ZOOM_SECONDS, fullSpan)), fullSpan);
  const anchor = start.min + from * startSpan;
  const min = Math.min(Math.max(anchor - to * span, full.min), full.max - span);
  return { min, max: min + span };
}

/** True when the window shows less than the full range (a second of rounding does not count). */
export function isZoomed(window: TimeWindow, full: TimeWindow): boolean {
  return window.max - window.min < full.max - full.min - 1;
}

/** The days of the chart, first to last. */
export function fullWindow(u: uPlot): TimeWindow {
  const days = u.data[0];
  return { min: days[0] ?? 0, max: days.at(-1) ?? 0 };
}

/** The window the chart shows. */
export function shownWindow(u: uPlot): TimeWindow {
  return { min: u.scales.x!.min!, max: u.scales.x!.max! };
}

/** "3 Mar 2025 to 18 Jun 2025": the first and the last whole day in the window. */
export function windowText(window: TimeWindow): string {
  const day = (seconds: number) => new Date(seconds * 1000).toISOString().slice(0, 10);
  return `${formatLongDay(day(Math.ceil(window.min / DAY_SECONDS) * DAY_SECONDS))} to ${formatLongDay(day(Math.floor(window.max / DAY_SECONDS) * DAY_SECONDS))}`;
}

export interface Zoom {
  /** Back to the full range. */
  reset(): void;
  stop(): void;
}

/**
 * Wires the gestures above to the chart; they act only while `active()` (the Move mode). A chart shorter than
 * MIN_ZOOM_SECONDS has nothing to zoom: null then.
 */
export function followZoom(u: uPlot, active: () => boolean): Zoom | null {
  const full = fullWindow(u);
  if (full.max - full.min <= MIN_ZOOM_SECONDS) return null;
  const over = u.over;
  // The newest window waits for the next frame: a burst of pointer or wheel events draws once.
  let pending: TimeWindow | null = null;
  let frame = 0;
  const show = (next: TimeWindow) => {
    pending = next;
    frame ||= requestAnimationFrame(() => {
      frame = 0;
      const shown = shownWindow(u);
      if (pending && (pending.min !== shown.min || pending.max !== shown.max)) u.setScale('x', pending);
      pending = null;
    });
  };
  const current = () => pending ?? shownWindow(u);
  const reset = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    pending = null;
    u.setScale('x', full);
  };
  const share = (clientX: number) => {
    const box = over.getBoundingClientRect();
    return box.width > 0 ? (clientX - box.left) / box.width : 0;
  };

  // The fingers (or the mouse) on the chart. The moment under their middle stays under it; with two of them their
  // distance sets the zoom. A finger that comes or goes starts the gesture again from where the chart is.
  const points = new Map<number, { x: number; y: number }>();
  const measure = () => {
    const [a, b] = [...points.values()];
    if (!a) return null;
    return { middle: share(b ? (a.x + b.x) / 2 : a.x), distance: b ? Math.max(Math.hypot(a.x - b.x, a.y - b.y), 1) : 1 };
  };
  let gesture: { start: TimeWindow; middle: number; distance: number } | null = null;
  const restart = () => {
    const now = measure();
    gesture = now && { start: current(), ...now };
  };
  // Double tap or double click: two short taps close together.
  let tap: { time: number; x: number; y: number } | null = null;
  let lastTap = { time: -Infinity, x: 0, y: 0 };

  const down = (event: PointerEvent) => {
    if (!active() || (event.pointerType === 'mouse' && event.button !== 0)) return;
    tap = points.size === 0 ? { time: event.timeStamp, x: event.clientX, y: event.clientY } : null;
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    // The mouse keeps dragging outside the plot (fingers are captured by the browser anyway).
    if (event.pointerType === 'mouse') {
      over.setPointerCapture(event.pointerId);
      over.style.cursor = 'grabbing';
    }
    restart();
  };
  const move = (event: PointerEvent) => {
    if (!points.has(event.pointerId)) return;
    points.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (tap && Math.hypot(event.clientX - tap.x, event.clientY - tap.y) > 10) tap = null;
    const now = measure();
    if (gesture && now) show(moveWindow(gesture.start, full, gesture.middle, now.middle, points.size > 1 ? gesture.distance / now.distance : 1));
  };
  const up = (event: PointerEvent) => {
    if (!points.delete(event.pointerId)) return;
    over.style.cursor = '';
    restart();
    if (!tap || points.size > 0 || event.type !== 'pointerup' || event.timeStamp - tap.time > 300) return;
    const near = Math.hypot(event.clientX - lastTap.x, event.clientY - lastTap.y) < 30;
    if (event.timeStamp - lastTap.time < 400 && near) {
      reset();
      lastTap = { time: -Infinity, x: 0, y: 0 };
    } else lastTap = { time: event.timeStamp, x: event.clientX, y: event.clientY };
    tap = null;
  };
  // Two fingers neither scroll nor zoom the page (one finger: the browser decides, see above).
  const touchMove = (event: TouchEvent) => {
    if (active() && event.touches.length > 1 && event.cancelable) event.preventDefault();
  };
  // The wheel zooms at the pointer (also Ctrl + wheel, a trackpad pinch); a sideways wheel moves the chart.
  const wheel = (event: WheelEvent) => {
    if (!active()) return;
    event.preventDefault();
    const pixels = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? over.clientWidth : 1;
    const window = current();
    if (Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      show(moveWindow(window, full, 0, -(event.deltaX * pixels) / Math.max(over.clientWidth, 1), 1));
    } else {
      const at = share(event.clientX);
      show(moveWindow(window, full, at, at, Math.exp(event.deltaY * pixels * WHEEL_ZOOM)));
    }
  };

  const listeners: [string, (event: never) => void][] = [
    ['pointerdown', down],
    ['pointermove', move],
    ['pointerup', up],
    ['pointercancel', up],
    ['touchmove', touchMove],
    ['wheel', wheel],
  ];
  for (const [name, listener] of listeners) over.addEventListener(name, listener as EventListener, { passive: false });
  return {
    reset,
    stop() {
      cancelAnimationFrame(frame);
      for (const [name, listener] of listeners) over.removeEventListener(name, listener as EventListener);
    },
  };
}

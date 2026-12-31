// Movements of a finger the app answers to: pulling the page down to load everything again, dragging a sheet down to
// close it, and swiping an asset aside for the next one. Each follows the finger directly (styles written into the
// page, no React render per move) and either carries on or returns when it lifts.
import { useEffect, useRef, type RefObject } from 'react';
import { SETTLE_MS } from '../motion';

/** A finger has to move this far before its direction counts. */
const SLOP_PX = 8;
/** A quick flick counts like a long way (pixels per millisecond). */
const FLICK = 0.45;
/** Held still for this long before it lifts, a finger did not flick. */
const STILL_MS = 80;

interface DragOptions {
  /** `x`: sideways, `down`: downwards only. */
  axis: 'x' | 'down';
  /** False: this touch is not for us (a chart, a field, a page that is not at its top). */
  starts?(target: Element): boolean;
  /** The finger moved `distance` pixels from where it came down. */
  move(distance: number): void;
  /** The finger lifted. `flick`: it was quick, in the direction of `distance`. */
  end(distance: number, flick: boolean): void;
}

/** Follows one finger on `ref` (null: the whole window) while `active`. A second finger or a drag the other way ends it. */
export function useDrag(ref: RefObject<HTMLElement | null> | null, options: DragOptions, active = true): void {
  const latest = useRef(options);
  useEffect(() => {
    latest.current = options;
  });
  useEffect(() => {
    const target: HTMLElement | Window | null = ref ? ref.current : window;
    if (!target || !active) return;
    let from: { x: number; y: number; id: number } | null = null;
    let dragging = false;
    let last = { distance: 0, time: 0, speed: 0 };

    const stop = (distance: number, flick: boolean) => {
      if (dragging) latest.current.end(distance, flick);
      from = null;
      dragging = false;
    };
    const start = (event: Event) => {
      const { touches, target: at } = event as TouchEvent;
      if (from) return stop(0, false);
      const touch = touches[0]!;
      if (touches.length > 1 || !(at instanceof Element) || latest.current.starts?.(at) === false) return;
      from = { x: touch.clientX, y: touch.clientY, id: touch.identifier };
      last = { distance: 0, time: event.timeStamp, speed: 0 };
    };
    const move = (event: Event) => {
      const touch = from && [...(event as TouchEvent).touches].find((item) => item.identifier === from!.id);
      if (!from || !touch) return;
      const x = touch.clientX - from.x;
      const y = touch.clientY - from.y;
      const { axis } = latest.current;
      if (!dragging) {
        if (Math.max(Math.abs(x), Math.abs(y)) < SLOP_PX) return;
        const ours = axis === 'x' ? Math.abs(x) > Math.abs(y) * 1.4 : y > Math.abs(x);
        if (!ours) {
          from = null;
          return;
        }
        dragging = true;
      }
      const distance = axis === 'x' ? x : Math.max(0, y);
      const elapsed = event.timeStamp - last.time;
      // Two moves in the same moment: the speed is that of the one before.
      last = { distance, time: event.timeStamp, speed: elapsed > 0 ? (distance - last.distance) / elapsed : last.speed };
      latest.current.move(distance);
    };
    const end = (event: Event) => stop(last.distance, event.timeStamp - last.time < STILL_MS && Math.abs(last.speed) > FLICK && Math.sign(last.speed) === Math.sign(last.distance));
    const cancel = () => stop(0, false);
    target.addEventListener('touchstart', start, { passive: true });
    target.addEventListener('touchmove', move, { passive: true });
    target.addEventListener('touchend', end);
    target.addEventListener('touchcancel', cancel);
    return () => {
      target.removeEventListener('touchstart', start);
      target.removeEventListener('touchmove', move);
      target.removeEventListener('touchend', end);
      target.removeEventListener('touchcancel', cancel);
    };
  }, [ref, active]);
}

/** Puts an element at `transform`, moving there by itself with `settle` (a finger has lifted). */
export function place(element: HTMLElement | null, transform: string, settle = false): void {
  if (!element) return;
  element.style.transition = settle ? `transform ${SETTLE_MS}ms cubic-bezier(0.2, 0.8, 0.2, 1)` : 'none';
  element.style.transform = transform;
}

/** Things that take a sideways finger themselves: charts, tables and rows that scroll, fields. */
export function takesSideways(target: Element): boolean {
  if (target.closest('.chart-canvas, input, select, textarea, [role="dialog"], .sheet-backdrop')) return true;
  for (let element: Element | null = target; element && element !== document.body; element = element.parentElement) {
    if (element.scrollWidth > element.clientWidth + 1 && /auto|scroll/.test(getComputedStyle(element).overflowX)) return true;
  }
  return false;
}

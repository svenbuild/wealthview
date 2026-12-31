import { describe, expect, it } from 'vitest';
import { isZoomed, MIN_ZOOM_SECONDS, moveWindow, windowText } from './zoom';

const DAY = 86400;
// 2025-01-01 to 2025-12-31 (UTC midnight).
const full = { min: 1735689600, max: 1735689600 + 364 * DAY };
const span = (window: { min: number; max: number }) => window.max - window.min;

describe('zoom maths', () => {
  it('zooms around the given point: the moment under it stays under it', () => {
    const zoomed = moveWindow(full, full, 0.25, 0.25, 0.5);
    expect(span(zoomed)).toBeCloseTo(span(full) / 2);
    const at = full.min + 0.25 * span(full);
    expect(zoomed.min + 0.25 * span(zoomed)).toBeCloseTo(at);
  });

  it('never leaves the selected range: zooming near an edge and panning past it stop at the edge', () => {
    const half = moveWindow(full, full, 0.5, 0.5, 0.5);
    // Dragged far to the right (earlier days): stops at the first day.
    expect(moveWindow(half, full, 0, 5, 1)).toEqual({ min: full.min, max: full.min + span(half) });
    // Far to the left: stops at the last day.
    expect(moveWindow(half, full, 0, -5, 1)).toEqual({ min: full.max - span(half), max: full.max });
    // Zooming out never shows more than the range.
    expect(moveWindow(half, full, 0.9, 0.9, 10)).toEqual(full);
  });

  it('stops at three days', () => {
    const deep = moveWindow(full, full, 0.5, 0.5, 0.000001);
    expect(span(deep)).toBe(MIN_ZOOM_SECONDS);
    // A range shorter than that is not zoomed at all.
    const short = { min: full.min, max: full.min + 2 * DAY };
    expect(moveWindow(short, short, 0.5, 0.5, 0.1)).toEqual(short);
  });

  it('pans by the share the fingers moved, the span stays', () => {
    const start = { min: full.min + 100 * DAY, max: full.min + 130 * DAY };
    const moved = moveWindow(start, full, 0.5, 0.6, 1);
    expect(span(moved)).toBe(span(start));
    expect(moved.min).toBeCloseTo(start.min - 3 * DAY);
  });

  it('pinches: the distance of the fingers sets the span, their middle carries the moment under it', () => {
    const start = { min: full.min + 100 * DAY, max: full.min + 140 * DAY };
    // Fingers twice as far apart, their middle moved from 0.5 to 0.4 of the width.
    const pinched = moveWindow(start, full, 0.5, 0.4, 0.5);
    expect(span(pinched)).toBe(20 * DAY);
    expect(pinched.min + 0.4 * span(pinched)).toBeCloseTo(start.min + 20 * DAY);
  });

  it('knows a zoomed window and a reset one; names the days in view', () => {
    expect(isZoomed(full, full)).toBe(false);
    expect(isZoomed({ min: full.min + 0.4, max: full.max }, full)).toBe(false);
    expect(isZoomed(moveWindow(full, full, 0.5, 0.5, 0.9), full)).toBe(true);
    expect(windowText(full)).toBe('1 Jan 2025 to 31 Dec 2025');
    // Only whole days count: half a day at either end is left out.
    expect(windowText({ min: full.min + DAY / 2, max: full.min + 10.5 * DAY })).toBe('2 Jan 2025 to 11 Jan 2025');
  });
});

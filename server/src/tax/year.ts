// The Swiss tax year: 1 January 00:00 to 31 December 24:00 in Swiss local time (Europe/Zurich), not UTC.
// The app's own days are UTC days; only the tax export uses these bounds (docs/TAX-EXPORT.md).

import { swissToUtc, utcToSwiss } from '@wealthview/shared';

const HOUR_MS = 3_600_000;
const offsets = new Map<number, number>();
/** Hours kept: a few tax years. */
const MAX_OFFSETS = 50_000;

/**
 * How far Swiss local time is ahead of UTC at a moment (ms). Asked of the time zone data once per hour: it changes on
 * the hour only, and a tax document asks for thousands of times.
 */
function offsetAt(time: number): number {
  const hour = Math.floor(time / HOUR_MS);
  let offset = offsets.get(hour);
  if (offset === undefined) {
    offset = Date.parse(`${utcToSwiss(hour * HOUR_MS)}Z`) - hour * HOUR_MS;
    if (offsets.size >= MAX_OFFSETS) offsets.clear();
    offsets.set(hour, offset);
  }
  return offset;
}

/** UTC time (ms) of 00:00 Swiss local time on a day (YYYY-MM-DD). */
export function swissMidnight(day: string): number {
  return Date.parse(swissToUtc(`${day}T00:00`)!);
}

/** Start (inclusive) and end (exclusive) of a tax year as UTC times (ms). */
export function taxYearBounds(year: number): { start: number; end: number } {
  return { start: swissMidnight(`${year}-01-01`), end: swissMidnight(`${year + 1}-01-01`) };
}

/** True when a UTC time (ISO text) lies in the tax year. */
export function inTaxYear(bounds: { start: number; end: number }, time: string): boolean {
  const value = Date.parse(time);
  return value >= bounds.start && value < bounds.end;
}

/** Swiss local date "31.12.2025", time "23:30" and month "2025-12" of a UTC time (ISO text). */
export function swissTime(time: string): { date: string; time: string; month: string } {
  const utc = Date.parse(time);
  const local = new Date(utc + offsetAt(utc)).toISOString();
  return { date: `${local.slice(8, 10)}.${local.slice(5, 7)}.${local.slice(0, 4)}`, time: local.slice(11, 16), month: local.slice(0, 7) };
}

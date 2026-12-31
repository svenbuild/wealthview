// Range statistics (DESIGN.md 2.5): daily Modified Dietz, time-weighted range return.
// Pure functions; the API calls them through engine/index.ts.
import type { DayReturn, DayTotal } from './index';
import { compareText } from './lists';

/** Money amounts below this (in the display currency) count as zero. */
const EPSILON = 1e-9;
/** A value below one cent of the display currency (rounding dust) does not distort a return. */
export const MATERIAL_VALUE = 0.01;

const byDay = <T extends { day: string }>(items: T[]) => [...items].sort((a, b) => compareText(a.day, b.day));

/**
 * r_d = (V_d - V_(d-1) - F_d) / (V_(d-1) + 0.5 F_d), flows at mid-day. The value before the first day is 0.
 * Nothing at the start and no flow (V_(d-1) = F_d = 0): 0, also when a value arrives without a flow (first entry is
 * income, a reward after everything was withdrawn). Invalid (null): a missing value on d or d-1, any other denominator
 * <= 0, r_d < -100 %.
 */
export function dailyReturns(days: DayTotal[]): DayReturn[] {
  let previous: number | null = 0;
  return byDay(days).map(({ day, value, flow }) => {
    const r = modifiedDietz(previous, value, flow);
    previous = value;
    return { day, r };
  });
}

function modifiedDietz(start: number | null, end: number | null, flow: number): number | null {
  if (start === null || end === null) return null;
  const isZero = (amount: number) => Math.abs(amount) < EPSILON;
  if (isZero(start) && isZero(flow)) return 0;
  const denominator = start + 0.5 * flow;
  if (denominator < EPSILON) return null;
  const r = (end - start - flow) / denominator;
  // Rounding may push a total loss a hair below -100 %; the index must never turn negative.
  return r < -1 - EPSILON ? null : Math.max(r, -1);
}

/**
 * Product of (1 + r_d) - 1 over the days in [from, to]. An invalid day is left out (the index stays flat that day), so
 * one bad day never blanks a whole range. Null when the range has no valid day.
 */
export function rangeReturn(returns: DayReturn[], from: string, to: string): number | null {
  const valid = returns.filter((item) => item.day >= from && item.day <= to && item.r !== null);
  if (valid.length === 0) return null;
  return valid.reduce((growth, item) => growth * (1 + item.r!), 1) - 1;
}

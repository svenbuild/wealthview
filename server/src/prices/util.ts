// Small helpers shared by the price providers and the price service.
import { addDays, DAY_MS } from '@wealthview/shared';
import { HttpError } from '../http/index';

/** UTC day (YYYY-MM-DD) of a date or an ISO time. */
export function dayOf(time: Date | string): string {
  return (typeof time === 'string' ? time : time.toISOString()).slice(0, 10);
}

/**
 * CoinGecko publishes the close of a day (the 00:00 UTC point) after 00:35 UTC. Younger points are not final, and in
 * a long range the newest point is the live price.
 */
export const PUBLISH_DELAY_MS = 35 * 60_000;

/** Newest day whose close is final at `now`: its end (00:00 UTC) is at least 35 minutes ago. */
export function lastClosedDay(now: Date): string {
  return dayOf(new Date(now.getTime() - PUBLISH_DELAY_MS - DAY_MS));
}

export function isWeekend(day: string): boolean {
  return [0, 6].includes(new Date(`${day}T00:00:00Z`).getUTCDay());
}

/** Easter Sunday of a year (Gregorian calendar, the anonymous "Meeus/Jones/Butcher" formula). */
function easterSunday(year: number): string {
  const century = Math.floor(year / 100);
  const yearOfCentury = year % 100;
  const golden = year % 19;
  const moonShift = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3);
  const epact = (19 * golden + century - Math.floor(century / 4) - moonShift + 15) % 30;
  const toSunday = (32 + 2 * (century % 4) + 2 * Math.floor(yearOfCentury / 4) - epact - (yearOfCentury % 4)) % 7;
  const late = Math.floor((golden + 11 * epact + 22 * toSunday) / 451);
  // Days after 22 March, the earliest Easter.
  return addDays(`${year}-03-22`, epact + toSunday - 7 * late);
}

/**
 * The ECB publishes no reference rate on TARGET closing days: 1 January, Good Friday, Easter Monday, 1 May, 25 and
 * 26 December. Source: https://www.ecb.europa.eu/ecb/contacts/working-hours/html/index.en.html (days marked "*").
 */
export function isEcbClosingDay(day: string): boolean {
  if (['01-01', '05-01', '12-25', '12-26'].includes(day.slice(5))) return true;
  const easter = easterSunday(Number(day.slice(0, 4)));
  return day === addDays(easter, -2) || day === addDays(easter, 1);
}

/** Start of the UTC day after `day`: the moment the price of `day` is measured (DESIGN.md 2.2). */
export function endOfDayMs(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) + DAY_MS;
}

/** A provider cannot be used right now (e.g. no CoinGecko key); the service falls through to the next one. */
export class ProviderUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProviderUnavailableError';
  }
}

/** HTTP 401/403: the key was refused, so every further call would fail as well. */
export function isAuthError(error: unknown): boolean {
  return error instanceof HttpError && (error.status === 401 || error.status === 403);
}

/** HTTP status codes with which a provider says "I do not know this asset". */
export function isUnknownAssetError(error: unknown, statuses: number[]): boolean {
  return error instanceof HttpError && statuses.includes(error.status);
}

/** No price moves that much in a day and back: a slip of the source (pence for pounds, a trade by mistake). */
const SPIKE = 20;
export const isJump = (a: number, b: number) => Math.max(a / b, b / a) > SPIKE;

/**
 * The days whose price is far off both the day before and the day after, which fit each other. `newest`: a day without a
 * next one yet is a spike too when it jumps; the next day shows whether it was one.
 */
export function spikeDays(prices: { day: string; chf: number }[], newest: string): Set<string> {
  const days = [...prices].sort((a, b) => a.day.localeCompare(b.day));
  const spikes = new Set<string>();
  let before: number | null = null;
  for (const [index, { day, chf }] of days.entries()) {
    const after = days[index + 1]?.chf;
    if (before !== null && isJump(chf, before) && (after === undefined ? day >= newest : isJump(chf, after) && !isJump(before, after))) spikes.add(day);
    else before = chf;
  }
  return spikes;
}

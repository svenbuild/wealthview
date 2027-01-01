export const DAY_MS = 86_400_000;

/** The plan and the engine ask for the same few thousand days again and again, and a Date for each is slow. */
const starts = new Map<string, number>();
const names = new Map<number, string>();
const MOST_DAYS = 50_000;

/** The UTC day (YYYY-MM-DD) `days` after `day`. */
export function addDays(day: string, days: number): string {
  let start = starts.get(day);
  if (start === undefined) {
    if (starts.size >= MOST_DAYS) starts.clear();
    starts.set(day, (start = Date.parse(`${day}T00:00:00Z`)));
  }
  const time = start + days * DAY_MS;
  let name = names.get(time);
  if (name === undefined) {
    name = new Date(time).toISOString().slice(0, 10);
    if (names.size >= MOST_DAYS) names.clear();
    names.set(time, name);
  }
  return name;
}

/** The same day `months` later (negative: earlier), at most the last of that month: 31 Mar minus 1 is 28 or 29 Feb. */
function addMonths(day: string, months: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0));
  last.setUTCDate(Math.min(date.getUTCDate(), last.getUTCDate()));
  return last.toISOString().slice(0, 10);
}

const RANGE_MONTHS = { '1M': 1, '3M': 3, '1Y': 12, '3Y': 36 };

/** The day before a range that ends on `lastDay`: its end value is what the range starts from. Months are calendar months. */
export function dayBeforeRange(key: '1W' | 'YTD' | keyof typeof RANGE_MONTHS, lastDay: string): string {
  if (key === 'YTD') return `${Number(lastDay.slice(0, 4)) - 1}-12-31`;
  return key === '1W' ? addDays(lastDay, -7) : addMonths(lastDay, -RANGE_MONTHS[key]);
}

const DAY = /^(\d{4})-(\d{2})-(\d{2})$/;

/** UTC days from `from` to `to` (both YYYY-MM-DD, inclusive). */
export function dayRange(from: string, to: string): string[] {
  const start = DAY.exec(from);
  // Counted on the calendar: a Date per day is slow over years of days (the engine asks for many such ranges).
  if (!start || !isCalendarDay(start) || !isCalendarDay(DAY.exec(to))) return dateRange(from, to);
  const days: string[] = [];
  let year = Number(start[1]);
  let month = Number(start[2]);
  let day = Number(start[3]);
  const pad = (value: number) => (value < 10 ? `0${value}` : String(value));
  for (let current = from; current <= to; current = `${year}-${pad(month)}-${pad(day)}`) {
    days.push(current);
    // The last day ends the range (after 9999-12-31 comes a five-digit year, which sorts before it as text).
    if (current === to) break;
    day += 1;
    if (day > daysInMonth(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
  }
  return days;
}

function isCalendarDay(match: RegExpExecArray | null): boolean {
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return year >= 1000 && month >= 1 && month <= 12 && day >= 1 && day <= daysInMonth(year, month);
}

function daysInMonth(year: number, month: number): number {
  if (month === 2) return year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0) ? 29 : 28;
  return month === 4 || month === 6 || month === 9 || month === 11 ? 30 : 31;
}

/** The same through Date, for input that is not a plain valid day. */
function dateRange(from: string, to: string): string[] {
  const days: string[] = [];
  for (let time = Date.parse(`${from}T00:00:00Z`); time <= Date.parse(`${to}T00:00:00Z`); time += DAY_MS) {
    days.push(new Date(time).toISOString().slice(0, 10));
  }
  return days;
}

const ZURICH = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Zurich',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
});

/** Swiss wall-clock time of a UTC instant, "YYYY-MM-DDTHH:mm:ss". */
export function utcToSwiss(time: string | number): string {
  const parts = ZURICH.formatToParts(new Date(time));
  const part = (type: string) => parts.find((item) => item.type === type)!.value;
  return `${part('year')}-${part('month')}-${part('day')}T${part('hour')}:${part('minute')}:${part('second')}`;
}

/**
 * UTC ISO time of a Swiss wall-clock time "YYYY-MM-DDTHH:mm" (seconds optional), or null when it is no valid time.
 * A time in the spring gap counts with the winter offset (02:30 becomes 03:30 summer time).
 */
export function swissToUtc(local: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(local.trim());
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map((value) => Number(value ?? 0)) as [number, number, number, number, number, number];
  const wall = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(wall);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59 || second > 59) return null;
  const offsetAt = (instant: number) => Date.parse(`${utcToSwiss(instant)}Z`) - instant;
  const first = wall - offsetAt(wall);
  return new Date(wall - offsetAt(first)).toISOString();
}

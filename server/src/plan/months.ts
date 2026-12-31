// Salary months: from the day a salary comes to the day before the next one.
import { addDays } from '@wealthview/shared';
import { isWeekend } from '../prices/util';

export interface Salary {
  day: string;
  amount: number;
  entryId: string;
}

export interface SalaryMonth {
  /** Calendar month its salary is for (YYYY-MM). */
  name: string;
  from: string;
  /** Day the next one begins, or is expected to. */
  until: string;
  salary: Salary | null;
}

/** So many days a salary may be late before its month begins without it. */
const LATE_DAYS = 7;
/** For paydays in the second half of the month, an early-month payment belongs to the month before. */
const EARLIEST_DAY = 10;

export function monthAfter(month: string, count = 1): string {
  const [year, number] = month.split('-').map(Number) as [number, number];
  const months = year * 12 + number - 1 + count;
  return `${Math.floor(months / 12)}-${String((months % 12) + 1).padStart(2, '0')}`;
}

/** The day of a month, at most its last one. */
export function dayIn(month: string, day: number): string {
  // Day 0 of the next month.
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  return `${month}-${String(Math.min(day, last)).padStart(2, '0')}`;
}

/** On a weekend the next working day. */
export function paydayIn(month: string, payday: number): string {
  let day = dayIn(month, payday);
  while (isWeekend(day)) day = addDays(day, 1);
  return day;
}

/** So many of the last salaries tell the day they come on. */
const TELLING = 12;
/** The day of the month the salaries come on, seen from the last ones; `usual` when it fits as well, or there are none. */
export function paydayOf(salaries: Salary[], usual: number): number {
  const days = salaries.slice(-TELLING).map((salary) => salary.day);
  const fits = (payday: number) => days.filter((day) => day === dayIn(day.slice(0, 7), payday) || day === paydayIn(day.slice(0, 7), payday)).length;
  return [...new Set(days.map((day) => Number(day.slice(8))))].reduce((best, payday) => (fits(payday) > fits(best) ? payday : best), usual);
}

const salaryMonthOf = (day: string, payday: number) => (payday > 15 && Number(day.slice(8)) < EARLIEST_DAY ? monthAfter(day.slice(0, 7), -1) : day.slice(0, 7));

/** All of them up to the one `today` is in, oldest first; at least four. */
export function salaryMonths(salaries: Salary[], payday: number, today: string, manualSalary = false): SalaryMonth[] {
  const waitForSalary = salaries.length > 0 || manualSalary;
  const paid = new Map<string, Salary>();
  for (const salary of salaries) {
    const name = salaryMonthOf(salary.day, payday);
    const first = paid.get(name);
    // Paid in two parts: the month began with the first.
    paid.set(name, first ? { ...first, amount: first.amount + salary.amount } : salary);
  }
  const start = [monthAfter(today.slice(0, 7), -4), ...paid.keys()].sort()[0]!;
  const months: SalaryMonth[] = [];
  for (let name = start; ; name = monthAfter(name)) {
    const salary = paid.get(name) ?? null;
    const expected = paydayIn(name, payday);
    const from = salary?.day ?? expected;
    if (from > today || (!salary && waitForSalary && addDays(expected, LATE_DAYS) > today)) break;
    months.push({ name, from, until: '', salary });
  }
  return months.map((month, index) => {
    const next = months[index + 1]?.from ?? paydayIn(monthAfter(month.name), payday);
    return { ...month, until: next > today || index < months.length - 1 ? next : addDays(today, 1) };
  });
}

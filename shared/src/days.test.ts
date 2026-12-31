import { describe, expect, it } from 'vitest';
import { dayBeforeRange, dayRange, swissToUtc, utcToSwiss } from './days';

describe('Swiss time', () => {
  it('converts winter and summer time, and the switch days', () => {
    expect(swissToUtc('2025-01-15T10:00')).toBe('2025-01-15T09:00:00.000Z');
    expect(swissToUtc('2025-07-15T10:00:30')).toBe('2025-07-15T08:00:30.000Z');
    // 02:30 on the spring switch day does not exist: it counts as 03:30 summer time.
    expect(swissToUtc('2025-03-30T02:30')).toBe('2025-03-30T01:30:00.000Z');
    expect(swissToUtc('2025-02-30T10:00')).toBeNull();
    expect(swissToUtc('yesterday')).toBeNull();
    expect(utcToSwiss('2025-12-31T23:30:00.000Z')).toBe('2026-01-01T00:30:00');
    expect(utcToSwiss('2025-07-15T08:00:00.000Z')).toBe('2025-07-15T10:00:00');
  });
});

describe('dayRange', () => {
  /** The plain way: one Date per day. */
  const throughDates = (from: string, to: string) => {
    const days: string[] = [];
    for (let time = Date.parse(`${from}T00:00:00Z`); time <= Date.parse(`${to}T00:00:00Z`); time += 86_400_000) days.push(new Date(time).toISOString().slice(0, 10));
    return days;
  };

  it('counts every day from the first to the last, over month, leap and year ends', () => {
    expect(dayRange('2024-02-27', '2024-03-01')).toEqual(['2024-02-27', '2024-02-28', '2024-02-29', '2024-03-01']);
    expect(dayRange('2100-02-28', '2100-03-01')).toEqual(['2100-02-28', '2100-03-01']);
    expect(dayRange('2025-12-31', '2026-01-01')).toEqual(['2025-12-31', '2026-01-01']);
    expect(dayRange('2026-01-02', '2026-01-01')).toEqual([]);
    expect(dayRange('9999-12-30', '9999-12-31')).toEqual(['9999-12-30', '9999-12-31']);
    for (let day = Date.parse('1999-12-01T00:00:00Z'); day < Date.parse('2031-01-01T00:00:00Z'); day += 13 * 86_400_000) {
      const from = new Date(day).toISOString().slice(0, 10);
      const to = new Date(day + 400 * 86_400_000).toISOString().slice(0, 10);
      expect(dayRange(from, to)).toEqual(throughDates(from, to));
    }
  });

  it('treats input that is not a calendar day like Date does', () => {
    for (const [from, to] of [['2024-02-30', '2024-03-02'], ['2024-13-01', '2025-01-01'], ['soon', '2024-01-01']] as const) {
      expect(dayRange(from, to)).toEqual(throughDates(from, to));
    }
  });
});

describe('dayBeforeRange', () => {
  it('goes back calendar months, at most to the end of a shorter one', () => {
    expect((['1W', '1M', '3M', 'YTD', '1Y', '3Y'] as const).map((key) => dayBeforeRange(key, '2026-03-31'))).toEqual(['2026-03-24', '2026-02-28', '2025-12-31', '2025-12-31', '2025-03-31', '2023-03-31']);
    expect(dayBeforeRange('1M', '2024-03-31')).toBe('2024-02-29');
    expect(dayBeforeRange('1Y', '2024-02-29')).toBe('2023-02-28');
    expect(dayBeforeRange('1M', '2026-01-15')).toBe('2025-12-15');
  });
});

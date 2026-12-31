import { describe, expect, it } from 'vitest';
import { valueLabels } from './charts/uplot';
import { currencyCode, formatCompact, formatLongDay, formatNumber, formatMoney, formatMonth, formatPercent, formatQuantity, formatSigned, formatTime, formatValue, NOT_AVAILABLE, setCurrencyCodes } from './format';
import { MASK, setAmountsHidden } from './privacy';

describe('format', () => {
  it('groups thousands with an apostrophe, whatever the currency', () => {
    expect(formatMoney(1234.56)).toBe("1'234.56");
    expect(formatMoney(1234567.5)).toBe("1'234'567.50");
    expect(formatMoney(-1234.5)).toBe("-1'234.50");
    expect(formatMoney(-0.001)).toBe('0.00');
  });

  it('formats percent fractions, quantities and not-available values', () => {
    expect(formatPercent(0.0525)).toBe('5.25%');
    expect(formatQuantity('12345.12345678')).toBe("12'345.12345678");
    expect(formatQuantity('-0.5')).toBe('-0.5');
    expect(formatValue(null, 'money', 'CHF')).toBe(NOT_AVAILABLE);
  });

  it('puts + in front of positive changes only', () => {
    expect(formatSigned(1234.5, 'money', 'CHF')).toBe("+1'234.50");
    expect(formatSigned(-0.031, 'percent')).toBe('-3.10%');
    expect(formatSigned(0, 'money', 'USD')).toBe('0.00');
    expect(formatSigned(null, 'percent')).toBe(NOT_AVAILABLE);
    expect(formatSigned('0.5', 'number')).toBe('+0.5');
  });

  it('keeps the decimals of small quantities', () => {
    expect(formatNumber(0.60404698)).toBe('0.60404698');
    expect(formatNumber(0.001)).toBe('0.001');
    expect(formatNumber(12.39304531)).toBe('12.393');
    expect(formatNumber(18257.31535864)).toBe("18'257.32");
    expect(formatNumber(182)).toBe('182');
    expect(formatCompact(0.001, 'number')).toBe('0.001');
    expect(formatCompact(0.00000012, 'number')).toBe('0.00000012');
    expect(formatPercent(12.345, 2)).toBe("1'234.50%");
  });

  it('shortens axis numbers', () => {
    expect(formatCompact(125000, 'money')).toBe('125k');
    expect(formatCompact(1_250_000, 'money')).toBe('1.25M');
    expect(formatCompact(1250, 'money')).toBe('1.25k');
    expect(formatCompact(10_250, 'money')).toBe('10.25k');
    expect(formatCompact(4000, 'money')).toBe('4k');
    expect(formatCompact(2500, 'money')).toBe('2.5k');
    expect(formatCompact(0.52, 'money')).toBe('0.52');
    expect(formatCompact(0.25, 'percent')).toBe('25%');
    expect(formatCompact(-0.025, 'percent')).toBe('-2.5%');
  });

  it('writes days, months and times in words', () => {
    expect(formatLongDay('2026-11-20')).toBe('20 Nov 2026');
    expect(formatLongDay('2024-01-05T10:00:00.000Z')).toBe('5 Jan 2024');
    expect(formatMonth('2024-05')).toBe('May 2024');
    expect(formatTime('2026-11-21T06:00:00.000Z')).toBe('21 Nov 2026, 07:00');
    // Swiss time: summer is two hours ahead, and late evening is the next day.
    expect(formatTime('2026-06-30T22:15:00.000Z')).toBe('1 Jul 2026, 00:15');
    expect(formatLongDay('2026-12-31T23:30:00.000Z')).toBe('1 Jan 2027');
  });
});

describe('cash quantities and shares', () => {
  it('show fiat with two decimals like money, coins keep their own, shares one decimal', () => {
    expect(formatValue('496.1', 'number', 'CHF', true)).toBe('496.10');
    expect(formatValue('0.12345678', 'number', 'CHF')).toBe('0.12345678');
    expect(formatValue(0.4567, 'share')).toBe('45.7%');
  });
});

describe('currency codes of the mixed display mode', () => {
  it('follow money and prices, never cash quantities, percents, n/a or dots', () => {
    expect(formatValue(1234.5, 'money', 'CHF')).toBe("1'234.50");
    setCurrencyCodes(true);
    expect(formatValue(1234.5, 'money', 'CHF')).toBe("1'234.50 CHF");
    expect(formatValue(61420, 'price', 'USD')).toBe("61'420.00 USD");
    expect(formatSigned(52.1, 'money', 'CHF')).toBe('+52.10 CHF');
    expect(formatValue(1234.5, 'money', 'CHF', false, false)).toBe("1'234.50");
    expect(formatValue('496.1', 'number', 'CHF', true)).toBe('496.10');
    expect(formatValue(0.05, 'percent', 'CHF')).toBe('5.00%');
    expect(formatValue(null, 'money', 'CHF')).toBe(NOT_AVAILABLE);
    expect(currencyCode(1, 'money', 'USD')).toBe('USD');
    setAmountsHidden(true);
    try {
      // A hidden amount is dots only; a market price stays visible with its code.
      expect(formatValue(1234.5, 'money', 'CHF')).toBe(MASK);
      expect(formatValue(61420, 'price', 'USD')).toBe("61'420.00 USD");
    } finally {
      setAmountsHidden(false);
    }
  });

  it('end the top label of a money or price axis', () => {
    setCurrencyCodes(true);
    expect(valueLabels([50000, 100000], 'money', 'USD')).toEqual(['50k', '100k USD']);
    expect(valueLabels([0.1, 0.2], 'percent', 'CHF')).toEqual(['10%', '20%']);
    expect(valueLabels([50000, 100000], 'money', 'CHF', true)).toEqual(['', '']);
  });
});

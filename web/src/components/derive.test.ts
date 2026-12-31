import { describe, expect, it } from 'vitest';
import { isLargerAmount } from './derive';

describe('derive', () => {
  it('compares a decimal amount with the sum of others exactly, signs ignored', () => {
    expect(isLargerAmount('1.000000000000000001', ['-1'])).toBe(true);
    expect(isLargerAmount('1', ['1.000000000000000001'])).toBe(false);
    expect(isLargerAmount('0.5', ['-0.50'])).toBe(false);
    expect(isLargerAmount('1', ['-0.6', '-0.4'])).toBe(false);
    expect(isLargerAmount('1', ['-0.6', '-0.39999999'])).toBe(true);
    expect(isLargerAmount('1e3', ['999'])).toBe(true);
  });
});

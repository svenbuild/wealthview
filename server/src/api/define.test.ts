import { describe, expect, it } from 'vitest';
import { memoryDb } from '../db/testing';
import { setSetting } from '../db/repo/settings';
import { currencyOf } from './define';

describe('currencyOf', () => {
  it('uses the query, else the saved setting, else CHF', () => {
    const db = memoryDb();
    expect(currencyOf({}, db)).toBe('CHF');
    expect(currencyOf({ currency: 'EUR' }, db)).toBe('CHF');
    setSetting(db, 'display_currency', 'USD');
    expect(currencyOf(undefined, db)).toBe('USD');
    expect(currencyOf({ currency: 'CHF' }, db)).toBe('CHF');
  });
});

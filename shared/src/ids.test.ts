import { describe, expect, it } from 'vitest';
import { newId } from './ids';

describe('newId', () => {
  it('builds a 26 character ULID that sorts by time', () => {
    const a = newId(1_700_000_000_000);
    const b = newId(1_700_000_000_001);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a < b).toBe(true);
  });

  it('is deterministic with a fixed random source', () => {
    const zeros = () => new Uint8Array(10);
    expect(newId(0, zeros)).toBe('0'.repeat(26));
    expect(newId(1_700_000_000_000, zeros)).toBe(newId(1_700_000_000_000, zeros));
  });
});

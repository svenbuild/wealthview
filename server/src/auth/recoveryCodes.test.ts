import { describe, expect, it } from 'vitest';
import { hashRecoveryCode, newRecoveryCodes, normalizeRecoveryCode, RECOVERY_CODE_COUNT } from './recoveryCodes';

describe('recovery codes', () => {
  it('makes 10 different codes of 4 groups of 4 characters', () => {
    const codes = newRecoveryCodes();
    expect(codes).toHaveLength(RECOVERY_CODE_COUNT);
    expect(new Set(codes).size).toBe(RECOVERY_CODE_COUNT);
    for (const code of codes) expect(code).toMatch(/^[0-9a-hjkmnp-tv-z]{4}(-[0-9a-hjkmnp-tv-z]{4}){3}$/);
  });

  it('hashes a code the same way however it is typed', () => {
    const [code] = newRecoveryCodes();
    const hash = hashRecoveryCode(code!);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashRecoveryCode(code!.toUpperCase().replace(/-/g, ' '))).toBe(hash);
    expect(hashRecoveryCode(code!.replace(/-/g, ''))).toBe(hash);
  });

  it('refuses text that cannot be a recovery code (wrong length, i, l, o, u)', () => {
    expect(normalizeRecoveryCode('123456')).toBeNull();
    expect(normalizeRecoveryCode('abcd-efgh-jkmn-pqr')).toBeNull();
    expect(normalizeRecoveryCode('abcd-efgh-jkmn-pqri')).toBeNull();
    expect(hashRecoveryCode('')).toBeNull();
  });
});

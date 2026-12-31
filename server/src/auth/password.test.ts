import { describe, expect, it } from 'vitest';
import { DEFAULT_SCRYPT_PARAMS, hashPassword, verifyPassword } from './password';

// Cheap cost for most tests; the default cost is checked once.
const FAST = { N: 1024, r: 8, p: 1 };

describe('password hash', () => {
  it('verifies the right password and refuses a wrong one', async () => {
    const stored = await hashPassword('correct horse battery staple', FAST);
    expect(await verifyPassword('correct horse battery staple', stored)).toBe(true);
    expect(await verifyPassword('correct horse battery stapl', stored)).toBe(false);
    expect(await verifyPassword('', stored)).toBe(false);
  });

  it('stores scrypt with a random salt and never the password', async () => {
    const first = await hashPassword('correct horse battery staple', FAST);
    const second = await hashPassword('correct horse battery staple', FAST);
    expect(first).toMatch(/^scrypt\$1024\$8\$1\$[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+$/);
    expect(first).not.toContain('correct horse');
    expect(first).not.toBe(second);
    expect(await verifyPassword('correct horse battery staple', second)).toBe(true);
  });

  it('uses the cost parameters stored in the hash, so old hashes still verify', async () => {
    const stored = await hashPassword('another long password!', { N: 2048, r: 8, p: 2 });
    expect(stored.startsWith('scrypt$2048$8$2$')).toBe(true);
    expect(await verifyPassword('another long password!', stored)).toBe(true);
  });

  it('answers false without a stored hash or with a damaged one', async () => {
    expect(await verifyPassword('anything', null)).toBe(false);
    expect(await verifyPassword('anything', 'not a hash')).toBe(false);
    expect(await verifyPassword('anything', 'scrypt$3$8$1$AAAA$AAAA')).toBe(false);
    // A cost far above the limit is refused instead of exhausting memory.
    expect(await verifyPassword('anything', `scrypt$${2 ** 30}$8$1$${'A'.repeat(22)}$${'A'.repeat(86)}`)).toBe(false);
  });

  it('refuses stored costs whose memory or work is too large, also when each number alone looks fine', async () => {
    const salt = 'A'.repeat(22);
    const key = 'A'.repeat(86);
    // N=2^20 with r=32 would need 4 GiB; 65536/8/17 and 32768/32/16 are far above 8 times the default work.
    for (const params of ['1048576$32$1', '1048576$8$1', '65536$8$17', '32768$32$16']) {
      expect(await verifyPassword('anything', `scrypt$${params}$${salt}$${key}`), params).toBe(false);
    }
    // Right at the memory limit (256 MiB): 2^17 rows with r=16 is just over, r=15 is just under and really works.
    expect(await verifyPassword('anything', `scrypt$131072$16$1$${salt}$${key}`)).toBe(false);
    const nearLimit = await hashPassword('near the limit', { N: 131072, r: 15, p: 1 });
    expect(await verifyPassword('near the limit', nearLimit)).toBe(true);
    // A short salt is damaged data as well.
    expect(await verifyPassword('anything', `scrypt$1024$8$1$AAAA$${key}`)).toBe(false);
  });

  it('checks many passwords at once without trouble (only two run at the same time)', async () => {
    const stored = await hashPassword('correct horse battery staple', FAST);
    const answers = await Promise.all(Array.from({ length: 12 }, (_, index) => verifyPassword(index % 2 ? 'wrong' : 'correct horse battery staple', stored)));
    expect(answers).toEqual(Array.from({ length: 12 }, (_, index) => index % 2 === 0));
  });

  it('drops a waiting check whose caller is gone without hashing it, and still answers the others', async () => {
    const stored = await hashPassword('correct horse battery staple', FAST);
    const heavy = await hashPassword('heavy', DEFAULT_SCRYPT_PARAMS);
    // Two slow checks fill both places, the next ones have to wait.
    const busy = [verifyPassword('heavy', heavy), verifyPassword('heavy', heavy)];
    let gone = false;
    const abandoned = verifyPassword('correct horse battery staple', stored, () => gone);
    const live = verifyPassword('correct horse battery staple', stored, () => false);
    gone = true;
    // Null (not true): the right password was not even hashed.
    expect(await abandoned).toBeNull();
    expect(await live).toBe(true);
    expect(await Promise.all(busy)).toEqual([true, true]);
    expect(await verifyPassword('x', null, () => true)).toBeNull();
  });

  it('has a default cost of at least 2^15', () => {
    expect(DEFAULT_SCRYPT_PARAMS.N).toBeGreaterThanOrEqual(2 ** 15);
  });
});

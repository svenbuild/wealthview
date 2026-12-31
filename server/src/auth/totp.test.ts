import { describe, expect, it } from 'vitest';
import { base32Decode, base32Encode, hotp, matchTotp, newTotpSecret, normalizeTotpCode, otpauthUri, timeStep } from './totp';

const ascii = (text: string) => Buffer.from(text, 'ascii');

describe('base32 (RFC 4648 section 10, without padding)', () => {
  const vectors: [string, string][] = [
    ['', ''],
    ['f', 'MY'],
    ['fo', 'MZXQ'],
    ['foo', 'MZXW6'],
    ['foob', 'MZXW6YQ'],
    ['fooba', 'MZXW6YTB'],
    ['foobar', 'MZXW6YTBOI'],
  ];
  it.each(vectors)('encodes and decodes "%s"', (plain, encoded) => {
    expect(base32Encode(ascii(plain))).toBe(encoded);
    expect(base32Decode(encoded).toString('ascii')).toBe(plain);
  });

  it('decodes lower case, spaces and padding, and refuses other characters', () => {
    expect(base32Decode('mzxw 6ytb oi======').toString('ascii')).toBe('foobar');
    expect(() => base32Decode('MZXW1')).toThrow(/base32/);
  });

  it('makes 160-bit secrets (32 base32 characters) that are different each time', () => {
    const secret = newTotpSecret();
    expect(secret).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(secret)).toHaveLength(20);
    expect(newTotpSecret()).not.toBe(secret);
  });
});

describe('HOTP (RFC 4226 appendix D)', () => {
  const expected = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
  it.each(expected.map((code, counter) => [counter, code]))('counter %i gives %s', (counter, code) => {
    expect(hotp(ascii('12345678901234567890'), counter)).toBe(code);
  });
});

describe('TOTP (RFC 6238 appendix B)', () => {
  const seeds = {
    sha1: ascii('12345678901234567890'),
    sha256: ascii('12345678901234567890123456789012'),
    sha512: ascii('1234567890123456789012345678901234567890123456789012345678901234'),
  };
  const vectors: [number, string, string, string][] = [
    [59, '94287082', '46119246', '90693936'],
    [1111111109, '07081804', '68084774', '25091201'],
    [1111111111, '14050471', '67062674', '99943326'],
    [1234567890, '89005924', '91819424', '93441116'],
    [2000000000, '69279037', '90698825', '38618901'],
    [20000000000, '65353130', '77737706', '47863826'],
  ];
  it.each(vectors)('time %i', (seconds, sha1, sha256, sha512) => {
    const step = timeStep(new Date(seconds * 1000));
    expect(hotp(seeds.sha1, step, 8, 'sha1')).toBe(sha1);
    expect(hotp(seeds.sha256, step, 8, 'sha256')).toBe(sha256);
    expect(hotp(seeds.sha512, step, 8, 'sha512')).toBe(sha512);
  });
});

describe('matchTotp', () => {
  const secret = base32Encode(ascii('12345678901234567890'));
  const time = new Date(1111111111 * 1000);
  const step = timeStep(time);
  const codeAt = (offset: number) => hotp(ascii('12345678901234567890'), step + offset);

  it('accepts the current step and one on either side, nothing further away', () => {
    expect(matchTotp(secret, codeAt(0), time, null)).toBe(step);
    expect(matchTotp(secret, codeAt(-1), time, null)).toBe(step - 1);
    expect(matchTotp(secret, codeAt(1), time, null)).toBe(step + 1);
    expect(matchTotp(secret, codeAt(-2), time, null)).toBeNull();
    expect(matchTotp(secret, codeAt(2), time, null)).toBeNull();
  });

  it('never accepts a step at or before the last used one (replay)', () => {
    expect(matchTotp(secret, codeAt(0), time, step)).toBeNull();
    expect(matchTotp(secret, codeAt(-1), time, step)).toBeNull();
    expect(matchTotp(secret, codeAt(1), time, step)).toBe(step + 1);
    expect(matchTotp(secret, codeAt(0), time, step - 1)).toBe(step);
  });

  it('refuses a code whose digits also belong to a later step when the earlier step was used', () => {
    // Steps 153567 and 153569 of this secret happen to share the digits 468457.
    const time = new Date((153568 * 30 + 1) * 1000);
    expect(hotp(ascii('12345678901234567890'), 153567)).toBe('468457');
    expect(hotp(ascii('12345678901234567890'), 153569)).toBe('468457');
    expect(matchTotp(secret, '468457', time, null)).toBe(153567);
    expect(matchTotp(secret, '468457', time, 153567)).toBeNull();
  });

  it('accepts spaces in the code and refuses anything that is not 6 digits', () => {
    const code = codeAt(0);
    expect(matchTotp(secret, `${code.slice(0, 3)} ${code.slice(3)}`, time, null)).toBe(step);
    expect(normalizeTotpCode('12345')).toBeNull();
    expect(normalizeTotpCode('1234567')).toBeNull();
    expect(normalizeTotpCode('12a456')).toBeNull();
    expect(matchTotp(secret, '', time, null)).toBeNull();
  });
});

describe('otpauthUri', () => {
  it('names WealthView and the parameters every app understands', () => {
    const uri = new URL(otpauthUri('JBSWY3DPEHPK3PXP'));
    expect(uri.protocol).toBe('otpauth:');
    expect(uri.host).toBe('totp');
    expect(uri.pathname).toBe('/WealthView');
    expect(Object.fromEntries(uri.searchParams)).toEqual({ secret: 'JBSWY3DPEHPK3PXP', issuer: 'WealthView', algorithm: 'SHA1', digits: '6', period: '30' });
  });
});

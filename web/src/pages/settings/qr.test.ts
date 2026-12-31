import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { encodeQr, type QrMatrix } from './qr';

const URI = 'otpauth://totp/WealthView?secret=JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP&issuer=WealthView&algorithm=SHA1&digits=6&period=30';

/** One text line per row, "#" dark. */
function rows(qr: QrMatrix): string[] {
  return qr.modules.map((row) => row.map((dark) => (dark ? '#' : '.')).join(''));
}

function finderAt(qr: QrMatrix, left: number, top: number): string[] {
  return rows(qr)
    .slice(top, top + 7)
    .map((row) => row.slice(left, left + 7));
}

const FINDER = ['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######'];

describe('QR encoder', () => {
  it('picks the smallest version that holds the text (level M, byte mode)', () => {
    expect(encodeQr('a').size).toBe(21);
    expect(encodeQr('x'.repeat(14)).size).toBe(21);
    expect(encodeQr('x'.repeat(15)).size).toBe(25);
    expect(encodeQr(URI).size).toBe(45);
    expect(encodeQr('x'.repeat(213)).size).toBe(57);
    expect(() => encodeQr('x'.repeat(214))).toThrow(/too long/);
  });

  it('draws the three finder patterns, the timing lines and the dark module', () => {
    const qr = encodeQr(URI);
    const last = qr.size - 7;
    expect(finderAt(qr, 0, 0)).toEqual(FINDER);
    expect(finderAt(qr, last, 0)).toEqual(FINDER);
    expect(finderAt(qr, 0, last)).toEqual(FINDER);
    for (let i = 8; i < qr.size - 8; i += 1) {
      expect(qr.modules[6]![i]).toBe(i % 2 === 0);
      expect(qr.modules[i]![6]).toBe(i % 2 === 0);
    }
    expect(qr.modules[qr.size - 8]![8]).toBe(true);
  });

  it('writes the same format information twice (level M, one mask)', () => {
    const qr = encodeQr(URI);
    const at = (x: number, y: number) => (qr.modules[y]![x] ? 1 : 0);
    const first = [0, 1, 2, 3, 4, 5, 7, 8].map((y) => at(8, y)).concat([7, 5, 4, 3, 2, 1, 0].map((x) => at(x, 8)));
    const second = Array.from({ length: 8 }, (_, i) => at(qr.size - 1 - i, 8)).concat(Array.from({ length: 7 }, (_, i) => at(8, qr.size - 7 + i)));
    expect(first).toEqual(second);
    // Undo the format mask; the first two bits are the level: 00 = M.
    const bits = first.reduce<number>((value, bit, i) => value | (bit << i), 0) ^ 0x5412;
    expect(bits >> 13).toBe(0);
  });

  // Fixed output for the otpauth address. During development the same matrices were read back with an independent QR
  // reader (jsQR), for this text and for texts of every version from 1 to 10.
  it('gives the matrix that an independent reader decoded', () => {
    const hash = createHash('sha256').update(rows(encodeQr(URI)).join('\n')).digest('hex');
    expect(hash).toMatchInlineSnapshot(`"99328f24c1a7c6a325c08bd579e030017c480d3d9b0dd71577a57440e5b25211"`);
  });
});

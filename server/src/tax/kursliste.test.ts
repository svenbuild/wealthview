import { Readable } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { Asset } from '@wealthview/shared';
import { memoryDb } from '../db/testing';
import { importKurslisteZip, matchKursliste, readKursliste, type KurslisteYear } from './kursliste';
import { KurslisteError, KurslisteNotPublished, parseKursliste, xmlFromZip } from './kurslisteFile';
import { makeZip, SAMPLE, sampleZip } from './testing';

/** The sample cut into small pieces, so elements are split across chunks. */
const inPieces = (data: Buffer, size: number) => Readable.from(Array.from({ length: Math.ceil(data.length / size) }, (_, index) => data.subarray(index * size, (index + 1) * size)));

describe('Kursliste file', () => {
  it('reads the tokens with a value and the year-end currency rates', async () => {
    const parsed = await parseKursliste(Readable.from([SAMPLE]));
    expect(parsed.year).toBe(2025);
    // MATIC has no value (undefined="1"), GONE is deleted, the share with securityAppendix "BTC" is no token.
    expect(parsed.coins).toEqual([
      { symbol: 'BTC', name: 'Bitcoin', valor: '9000001', chf: 70000.123456 },
      { symbol: 'ETH', name: 'Ethereum', valor: '9000002', chf: 2400.5 },
      { symbol: 'USDC', name: 'USD Coin & Co', valor: '9000003', chf: 0.8 },
    ]);
    // JPY is quoted per 100; monthly rates are left out.
    expect(parsed.currencies).toEqual([
      { code: 'EUR', chf: 0.93 },
      { code: 'JPY', chf: 0.005 },
      { code: 'USD', chf: 0.79 },
    ]);
  });

  it('reads value and taxable income of the funds and shares asked for only', async () => {
    const { securities } = await parseKursliste(Readable.from([SAMPLE]), ['XX0000000002', 'XX0000000003', 'XX0000000004', 'XX0000000009']);
    expect(securities).toEqual({
      XX0000000002: { chf: 11, payments: [] },
      // Kept income counts at the end of its day; the capital gain and the deleted payment are left out.
      XX0000000003: { chf: 104.5, payments: [{ before: '2025-07-01', chf: 1.2 }] },
      // Not published yet.
      XX0000000004: { chf: 50, payments: [{ before: '2025-10-02', chf: null }] },
      XX0000000009: null,
    });
    expect((await parseKursliste(Readable.from([SAMPLE]))).securities).toEqual({});
  });

  it('reads the same when every element is split across pieces', async () => {
    const isins = ['XX0000000003', 'XX0000000004'];
    const whole = await parseKursliste(Readable.from([SAMPLE]), isins);
    for (const size of [1, 7, 64, 333]) expect(await parseKursliste(inPieces(SAMPLE, size), isins)).toEqual(whole);
  });

  it('unpacks the XML from a deflated or stored zip', async () => {
    for (const stored of [false, true]) {
      const zip = makeZip([{ name: 'readme.txt', data: Buffer.from('x') }, { name: 'kursliste_2025.xml', data: SAMPLE, stored }]);
      expect((await parseKursliste(await xmlFromZip(zip))).coins).toHaveLength(3);
    }
  });

  it('refuses what is no Kursliste zip', async () => {
    await expect(xmlFromZip(Buffer.from('not a zip'))).rejects.toThrow(KurslisteError);
    await expect(xmlFromZip(makeZip([{ name: 'a.txt', data: Buffer.from('x') }]))).rejects.toThrow(/keine XML-Datei/);
    await expect(parseKursliste(Readable.from([Buffer.from('<root year="2025"/>')]))).rejects.toThrow(/keine ESTV-Kursliste/);
  });

  it('refuses a zip whose XML does not match its CRC or declared size', async () => {
    for (const stored of [false, true]) {
      const zip = makeZip([{ name: 'kursliste_2025.xml', data: SAMPLE, stored }]);
      // The central directory entry of the XML (the name's last occurrence; the local header comes first).
      const central = zip.lastIndexOf(Buffer.from('kursliste_2025.xml')) - 46;
      const badCrc = Buffer.from(zip);
      badCrc.writeUInt32LE((badCrc.readUInt32LE(central + 16) ^ 1) >>> 0, central + 16);
      await expect(xmlFromZip(badCrc)).rejects.toThrow('Die Zip-Datei ist beschädigt.');
      const badSize = Buffer.from(zip);
      badSize.writeUInt32LE(SAMPLE.length - 1, central + 24);
      await expect(xmlFromZip(badSize)).rejects.toThrow('Die Zip-Datei ist beschädigt.');
    }
    // One changed digit in a stored XML: still readable, but the CRC no longer fits.
    const zip = makeZip([{ name: 'kursliste_2025.xml', data: SAMPLE, stored: true }]);
    const digit = zip.indexOf('70000.123456');
    zip[digit] = '8'.charCodeAt(0);
    await expect(xmlFromZip(zip)).rejects.toThrow('Die Zip-Datei ist beschädigt.');
  });

  it('checks the CRC before parsing and ends at a malformed tag at once', async () => {
    // A long tag without "=": a pattern that searches again from every position needs minutes for it.
    const bad = (tag: string) => Buffer.from(SAMPLE.toString('latin1').replace('<exchangeRateYearEnd ', tag), 'latin1');
    const noEquals = bad(`<exchangeRateYearEnd ${'a'.repeat(60_000)} `);
    const tooLong = bad(`<exchangeRateYearEnd note="${'a'.repeat(70_000)}" `);
    const started = Date.now();
    await expect(parseKursliste(Readable.from([noEquals]))).rejects.toThrow('Die Kursliste enthält ein fehlerhaftes Element.');
    await expect(parseKursliste(Readable.from([tooLong]))).rejects.toThrow('Die Kursliste enthält ein fehlerhaftes Element.');
    expect(Date.now() - started).toBeLessThan(1000);
    // The same file in a zip with a wrong CRC: refused as damaged before any tag is read.
    const zip = makeZip([{ name: 'kursliste_2025.xml', data: noEquals, stored: true }]);
    zip[zip.indexOf('aaaa')] = 'b'.charCodeAt(0);
    await expect(xmlFromZip(zip)).rejects.toThrow('Die Zip-Datei ist beschädigt.');
  });

  it('keeps the stored rates of a year when a damaged, other-year or incomplete file comes', async () => {
    const db = memoryDb();
    const now = new Date('2026-02-01T10:00:00Z');
    const good = await importKurslisteZip(db, 2025, sampleZip(), 'upload: good.zip', now);
    const damaged = makeZip([{ name: 'k.xml', data: SAMPLE, stored: true }]);
    damaged[damaged.indexOf('70000.123456')] = '8'.charCodeAt(0);
    const otherYear = Buffer.from(SAMPLE.toString('latin1').replace('year="2025"', 'year="2024"'), 'latin1');
    const incomplete = Buffer.from(SAMPLE.toString('latin1').replace('</kursliste>', ''), 'latin1');
    for (const zip of [damaged, makeZip([{ name: 'k.xml', data: otherYear }]), makeZip([{ name: 'k.xml', data: incomplete }])]) {
      await expect(importKurslisteZip(db, 2025, zip, 'upload: bad.zip', new Date('2026-03-01T10:00:00Z'))).rejects.toBeInstanceOf(KurslisteError);
      expect(readKursliste(db, 2025)).toEqual(good);
    }
  });

  it('reads a large file given as one chunk in linear time, giving other work a turn', async () => {
    // 200'000 elements that are no token, 4000 tokens, and the only currency rate at the very end: a parser that
    // searches again from the start of the rest for every element needs hours for this.
    const filler = '<currencyNote securityType="CURRNOTE.CURR" securityAppendix="ABC" valorNumber="1"/>\n'.repeat(50);
    const token = (index: number) =>
      `<currencyNote securityType="CURRNOTE.TOKEN" securityAppendix="T${index}" securityName="Token ${index}"><yearend taxValueCHF="1.5"/></currencyNote>\n`;
    const xml = (tokens: number) =>
      Buffer.from(
        `<kursliste version="2.2.0" year="2025">\n${Array.from({ length: tokens }, (_, index) => token(index) + filler).join('')}` +
          '<exchangeRateYearEnd currency="USD" year="2025" denomination="1" value="0.79225"/>\n</kursliste>\n',
        'latin1',
      );
    const large = xml(4000);
    expect(large.length).toBeGreaterThan(15_000_000);
    let turns = 0;
    let reading = true;
    const turn = () => {
      if (!reading) return;
      turns++;
      setImmediate(turn);
    };
    setImmediate(turn);
    const started = Date.now();
    const parsed = await parseKursliste(Readable.from([large]));
    const took = Date.now() - started;
    reading = false;
    expect(parsed.coins).toHaveLength(4000);
    expect(parsed.currencies).toEqual([{ code: 'USD', chf: 0.79225 }]);
    expect(took).toBeLessThan(5000);
    // Other work ran while it was read (about one turn per 20 ms of reading).
    expect(turns).toBeGreaterThanOrEqual(Math.floor(took / 100));
    // More records than any Kursliste has: refused while reading.
    await expect(parseKursliste(Readable.from([xml(5001)]))).rejects.toThrow('unbekanntes Format');
  });

  it('stores a year, refuses another year and a list without values', async () => {
    const db = memoryDb();
    const now = new Date('2026-02-01T10:00:00Z');
    await expect(importKurslisteZip(db, 2024, sampleZip(), 'upload: x.zip', now)).rejects.toThrow('Das ist die Kursliste 2025, nicht 2024.');
    const empty = Buffer.from(SAMPLE.toString('latin1').replace(/<yearend id="20[123]"[^>]*>/g, '<yearend undefined="1"/>').replace(/<exchangeRateYearEnd[^>]*>/g, ''), 'latin1');
    await expect(importKurslisteZip(db, 2025, makeZip([{ name: 'k.xml', data: empty }]), 'x', now)).rejects.toBeInstanceOf(KurslisteNotPublished);
    expect(readKursliste(db, 2025)).toBeNull();
    await importKurslisteZip(db, 2025, sampleZip(), 'upload: kursliste_2025.zip', now);
    expect(readKursliste(db, 2025)).toMatchObject({ year: 2025, source: 'upload: kursliste_2025.zip', importedAt: now.toISOString(), coins: { length: 3 }, currencies: { length: 3 } });
  });
});

describe('matching held assets to the Kursliste', () => {
  const coin = (id: string, symbol: string, name: string): Asset => ({ id, symbol, name, kind: 'crypto', decimals: 8, priceRef: null, hidden: false });
  const fiat = (id: string): Asset => ({ id, symbol: id, name: id, kind: 'fiat', decimals: 2, priceRef: null, hidden: false });
  const list: KurslisteYear = {
    year: 2025,
    source: 'test',
    importedAt: '2026-01-10T00:00:00Z',
    coins: [
      { symbol: 'BTC', name: 'Bitcoin', valor: '1', chf: 70_000 },
      { symbol: 'RON', name: 'Ronin', valor: '2', chf: 0.4 },
      { symbol: 'DUP', name: 'First Dup', valor: '3', chf: 1 },
      { symbol: 'DUP', name: 'Second Dup', valor: '4', chf: 2 },
    ],
    currencies: [{ code: 'EUR', chf: 0.93 }],
    securities: {},
  };

  it('takes the Kursliste by symbol, by name among equal symbols, and currencies by code', () => {
    const result = matchKursliste(
      [
        { asset: coin('BTC', 'btc', 'Bitcoin'), fiat: false, appChf: 69_000 },
        { asset: coin('X:dup', 'DUP', 'Second Dup'), fiat: false, appChf: 2.1 },
        { asset: fiat('EUR'), fiat: true, appChf: 0.94 },
        { asset: fiat('CHF'), fiat: true, appChf: 1 },
      ],
      list,
    );
    expect(result.map((item) => [item.symbol, item.source, item.chf, item.valor])).toEqual([
      ['btc', 'kursliste', 70_000, '1'],
      ['DUP', 'kursliste', 2, '4'],
      ['EUR', 'kursliste', 0.93, null],
      ['CHF', 'chf', 1, null],
    ]);
  });

  it("falls back to the app's 31.12. price: not listed, ambiguous, or a far value (another coin with the symbol)", () => {
    const result = matchKursliste(
      [
        { asset: coin('ARB', 'ARB', 'Arbitrum'), fiat: false, appChf: 0.25 },
        { asset: coin('X:other', 'DUP', 'Third Dup'), fiat: false, appChf: 1 },
        // Kraken's RON is the coin Ronin; a RON worth 400 times more is not it.
        { asset: coin('RON', 'RON', 'Ronin'), fiat: false, appChf: 160 },
        { asset: coin('MOON', 'MOON', 'Moon'), fiat: false, appChf: null },
        { asset: fiat('GBP'), fiat: true, appChf: 1.07 },
      ],
      list,
    );
    expect(result.map((item) => [item.symbol, item.source, item.chf])).toEqual([
      ['ARB', 'app', 0.25],
      ['DUP', 'app', 1],
      ['RON', 'app', 160],
      ['MOON', 'none', null],
      ['GBP', 'app', 1.07],
    ]);
    expect(result.map((item) => item.reason)).toEqual([
      'Nicht in der Kursliste.',
      'Mehrere Kryptowährungen mit diesem Kürzel in der Kursliste.',
      expect.stringContaining('vermutlich eine andere Kryptowährung'),
      'Nicht in der Kursliste.',
      'Währung nicht in der Kursliste.',
    ]);
  });

  it('takes a coin without a market price only when its name matches too', () => {
    const [named, bare, alias, other] = matchKursliste(
      [
        { asset: coin('BTC', 'BTC', 'Bitcoin'), fiat: false, appChf: null },
        // Kraken stores Bitcoin by its symbol, sometimes as XBT.
        { asset: coin('XBT2', 'BTC', 'BTC'), fiat: false, appChf: null },
        { asset: coin('XBT3', 'btc', 'XBT'), fiat: false, appChf: null },
        // Another coin with the symbol.
        { asset: coin('BTCG', 'BTC', 'Bitcoin Gold'), fiat: false, appChf: null },
      ],
      list,
    );
    for (const match of [named, bare, alias]) expect(match).toMatchObject({ source: 'kursliste', chf: 70_000, valor: '1' });
    expect(other).toMatchObject({ source: 'none', chf: null, reason: 'BTC ist in der Kursliste «Bitcoin»: ohne Marktkurs nicht überprüfbar, daher nicht verwendet.' });
    // A token contract can copy any symbol and name: without a market price it never takes a Kursliste value.
    const [copy, copyBare] = matchKursliste(
      [
        { asset: coin('EVM:1:0xabc', 'BTC', 'Bitcoin'), fiat: false, appChf: null },
        { asset: coin('EVM:1:0xdef', 'BTC', 'BTC'), fiat: false, appChf: null },
      ],
      list,
    );
    expect(copy).toMatchObject({ source: 'none', chf: null });
    expect(copyBare).toMatchObject({ source: 'none', chf: null });
  });

  it('never puts an amount into a reason (the Taxes screen shows them)', () => {
    const [far] = matchKursliste([{ asset: coin('RON', 'RON', 'Ronin'), fiat: false, appChf: 160 }], list);
    expect(far!.reason).toBe('Der Wert von RON (Ronin) in der Kursliste weicht mehr als 25 % vom Marktkurs ab: vermutlich eine andere Kryptowährung.');
  });

  it('uses the app price for everything when no Kursliste is loaded', () => {
    const [btc] = matchKursliste([{ asset: coin('BTC', 'BTC', 'Bitcoin'), fiat: false, appChf: 69_000 }], null);
    expect(btc).toMatchObject({ source: 'app', chf: 69_000, reason: 'Keine Kursliste geladen.' });
  });
});

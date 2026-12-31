// Reading the ESTV Kursliste file (docs/TAX-EXPORT.md): the zip ICTax offers per tax year holds one large XML file
// (about 400 MB, ISO-8859-1, schema 2.2.0). Only these elements matter here, read while the file is unpacked:
//   <currencyNote securityType="CURRNOTE.TOKEN" securityAppendix="BTC" ...><yearend taxValueCHF="..."/></currencyNote>
//   <fund isin="..." ...> or <share isin="..." ...><yearend taxValueCHF="..."/><payment exDate="..." paymentValueCHF="..."/></fund>
//     (only those the app holds: the list has more than 100'000)
//   <exchangeRateYearEnd currency="USD" year="2025" denomination="1" value="0.79225"/>
// Fetching: ICTax has no API key; its web app asks for a session (CSRF token), lists the exports of a year, then
// downloads the zip. All three calls go through RateLimitedHttp (host www.ictax.admin.ch).
import { Readable } from 'node:stream';
import { crc32, createInflateRaw } from 'node:zlib';
import { addDays, type RateLimitedHttp } from '@wealthview/shared';
import type { KurslisteCoin, KurslisteCurrency, KurslisteSecurity, KurslisteYear } from './kursliste';

const ICTAX_HOST = 'www.ictax.admin.ch';
const API = `https://${ICTAX_HOST}/extern/api`;
/** Zips larger than this are refused (the 2025 file has 42 MB). */
export const MAX_ZIP_BYTES = 150 * 1024 * 1024;
/** Unpacked XML larger than this is refused (2025: 409 MB). */
const MAX_XML_BYTES = 2 * 1024 * 1024 * 1024;
/** An element still open after this much text means a format the parser does not know. */
const MAX_OPEN_TEXT = 1024 * 1024;
/** More coins or currencies than this is no Kursliste (2025: 82 coins, 166 currencies). */
const MAX_RECORDS = 5000;
/** The file is unpacked in chunks of this size, and a larger one (a stored zip entry comes as one) read in pieces of it. */
const SLICE = 1024 * 1024;
/** Reading gives other work a turn after this many milliseconds. */
const YIELD_AFTER_MS = 20;

export class KurslisteError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'KurslisteError';
  }
}

/** ESTV has no year-end values for the year yet. */
export class KurslisteNotPublished extends KurslisteError {
  constructor(year: number) {
    super(`Die ESTV hat noch keine Werte per Ende ${year}. Sie erscheinen Anfang Januar ${year + 1}.`);
    this.name = 'KurslisteNotPublished';
  }
}

// ---- Zip: the one XML file in it ----

const damaged = () => new KurslisteError('Die Zip-Datei ist beschädigt.');

/** Checks the unpacked bytes against the size and CRC the zip declares, before anything of them is read. */
async function check(unpacked: Iterable<Buffer> | AsyncIterable<Buffer>, size: number, crc: number): Promise<void> {
  let bytes = 0;
  let sum = 0;
  try {
    for await (const chunk of unpacked) {
      bytes += chunk.length;
      if (bytes > size) throw damaged();
      sum = crc32(chunk, sum);
    }
  } catch {
    throw damaged();
  }
  if (bytes !== size || sum !== crc) throw damaged();
}

/**
 * The XML entry of a zip as a stream of its unpacked bytes (stored or deflated entries; no zip64). The entry is first
 * unpacked once only to check its size and CRC, so a damaged file is refused before parsing starts.
 */
export async function xmlFromZip(zip: Buffer): Promise<Readable> {
  const endAt = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (endAt < 0 || endAt + 22 > zip.length) throw new KurslisteError('Die Datei ist keine Zip-Datei.');
  const count = zip.readUInt16LE(endAt + 10);
  let at = zip.readUInt32LE(endAt + 16);
  for (let index = 0; index < count; index++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== 0x02014b50) throw damaged();
    const method = zip.readUInt16LE(at + 10);
    const crc = zip.readUInt32LE(at + 16);
    const size = zip.readUInt32LE(at + 20);
    const unpackedSize = zip.readUInt32LE(at + 24);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString('latin1', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (!/\.xml$/i.test(name)) continue;
    if (local + 30 > zip.length || zip.readUInt32LE(local) !== 0x04034b50) throw damaged();
    const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    if (start + size > zip.length || (method === 0 && size !== unpackedSize)) throw damaged();
    if (unpackedSize > MAX_XML_BYTES) throw new KurslisteError('Die Kursliste-Datei ist grösser als erwartet.');
    const data = zip.subarray(start, start + size);
    if (method !== 0 && method !== 8) throw new KurslisteError(`Das XML in der Zip-Datei ist unbekannt gepackt (Methode ${method}).`);
    const unpack = () => (method === 0 ? Readable.from([data]) : Readable.from([data]).pipe(createInflateRaw({ chunkSize: SLICE })));
    await check(unpack(), unpackedSize, crc);
    return unpack();
  }
  throw new KurslisteError('Die Zip-Datei enthält keine XML-Datei. Bitte den XML-Export «kursliste_<Jahr>.zip» von ICTax verwenden.');
}

// ---- XML: the elements that matter, read piece by piece ----

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** A tag longer than this is no Kursliste tag (the longest has a few hundred characters). */
const MAX_TAG = 64 * 1024;
// Sticky patterns: each one is tried only where the previous one ended, so a tag is read once, front to back.
const TAG_NAME = /<[A-Za-z_:][\w:.-]*/y;
const ATTRIBUTE = /\s+([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/y;
const TAG_END = /\s*\/?$/y;

const malformedTag = () => new KurslisteError('Die Kursliste enthält ein fehlerhaftes Element.');

/** The attributes of a start tag ("<name a="1" b="2"" or with a closing "/"); a tag that is not well formed ends the parse. */
function attributes(tag: string): Record<string, string> {
  if (tag.length > MAX_TAG) throw malformedTag();
  const result: Record<string, string> = {};
  TAG_NAME.lastIndex = 0;
  if (!TAG_NAME.test(tag)) throw malformedTag();
  let at = TAG_NAME.lastIndex;
  for (;;) {
    ATTRIBUTE.lastIndex = at;
    const match = ATTRIBUTE.exec(tag);
    if (!match) break;
    at = ATTRIBUTE.lastIndex;
    result[match[1]!] = match[2]!.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, (whole, name: string) =>
      name.startsWith('#') ? String.fromCodePoint(parseInt(name.slice(name[1] === 'x' ? 2 : 1), name[1] === 'x' ? 16 : 10)) : (ENTITIES[name] ?? whole),
    );
  }
  TAG_END.lastIndex = at;
  if (!TAG_END.test(tag)) throw malformedTag();
  return result;
}

const positive = (text: string | undefined) => {
  const value = Number(text);
  return text !== undefined && text !== '' && Number.isFinite(value) && value > 0 ? value : null;
};

const unknownFormat = () => new KurslisteError('Die Kursliste hat ein unbekanntes Format.');

/** The elements that are read. */
const ELEMENTS = ['currencyNote', 'exchangeRateYearEnd', 'fund', 'share'] as const;

/** Tax value and taxable income of one fund or share, from the text between its tags. */
function securityOf(body: string): KurslisteSecurity {
  const yearEnd = /<yearend\s[^>]*/.exec(body);
  const value = yearEnd ? attributes(yearEnd[0]) : {};
  const payments = [...body.matchAll(/<payment\s[^>]*/g)].map(([tag]) => attributes(tag));
  return {
    chf: value.quotationType === 'PERCENT' ? null : positive(value.taxValueCHF),
    payments: payments
      // A capital gain is tax-free for a private person.
      .filter((item) => item.deleted !== '1' && item.capitalGain !== '1' && (item.exDate || item.paymentDate))
      .map((item) => ({ before: item.exDate || addDays(item.paymentDate!, 1), chf: item.undefined === '1' || !item.paymentValueCHF ? null : Number(item.paymentValueCHF) })),
  };
}

/**
 * Reads the year, the tokens with a value at 31.12., the year-end currency rates and the funds and shares with one of
 * `isins` from the Kursliste XML. Linear:
 * every search goes forward from where the last one ended, a large chunk is read in slices, and other work gets a
 * turn every YIELD_AFTER_MS.
 */
export async function parseKursliste(xml: Readable, isins: readonly string[] = []): Promise<Pick<KurslisteYear, 'year' | 'coins' | 'currencies' | 'securities'>> {
  let year: number | null = null;
  let rootSeen = false;
  const coins: KurslisteCoin[] = [];
  const currencies: KurslisteCurrency[] = [];
  const securities = Object.fromEntries(isins.map((isin): [string, KurslisteSecurity | null] => [isin, null]));
  let rest = '';
  /** Reads the complete elements of `text`; returns the text still needed (an element not complete yet). */
  const take = (text: string): string => {
    let at = 0;
    if (!rootSeen) {
      const root = text.indexOf('<kursliste ');
      if (root >= 0) {
        const rootEnd = text.indexOf('>', root);
        if (rootEnd < 0) return text.slice(root);
        rootSeen = true;
        year = Number(attributes(text.slice(root, rootEnd)).year) || null;
        at = rootEnd + 1;
      }
    }
    // The next element of each kind, searched again only once reading has passed it.
    const places = ELEMENTS.map((name) => text.indexOf(`<${name} `, at));
    for (;;) {
      ELEMENTS.forEach((name, index) => {
        if (places[index]! >= 0 && places[index]! < at) places[index] = text.indexOf(`<${name} `, at);
      });
      const next = Math.min(...places.map((place) => (place < 0 ? Infinity : place)));
      if (next === Infinity) return text.slice(Math.max(at, text.length - 64));
      const name = ELEMENTS[places.indexOf(next)]!;
      if (name === 'exchangeRateYearEnd') {
        const end = text.indexOf('>', next);
        if (end < 0) return text.slice(next);
        const item = attributes(text.slice(next, end));
        const value = positive(item.value);
        const denomination = positive(item.denomination) ?? 1;
        if (item.currency && value !== null && Number(item.year) === year) {
          currencies.push({ code: item.currency, chf: value / denomination });
          if (currencies.length > MAX_RECORDS) throw unknownFormat();
        }
        at = end + 1;
        continue;
      }
      const startEnd = text.indexOf('>', next);
      if (startEnd < 0) return text.slice(next);
      const selfClosing = text[startEnd - 1] === '/';
      const end = selfClosing ? startEnd + 1 : text.indexOf(`</${name}>`, startEnd);
      if (end < 0) return text.slice(next);
      const tag = text.slice(next, startEnd);
      at = selfClosing ? end : end + name.length + 3;
      if (name !== 'currencyNote') {
        const isin = / isin="([^"]*)"/.exec(tag)?.[1];
        if (isin === undefined || !(isin in securities)) continue;
        if (attributes(tag).deleted !== '1') securities[isin] = securityOf(selfClosing ? '' : text.slice(startEnd, end));
        continue;
      }
      const head = attributes(tag);
      if (head.securityType === 'CURRNOTE.TOKEN' && head.securityAppendix && head.deleted !== '1') {
        const body = selfClosing ? '' : text.slice(startEnd, end);
        // The start tag without its ">", like every tag given to attributes().
        const yearEnd = /<yearend\s[^>]*/.exec(body);
        const value = yearEnd ? positive(attributes(yearEnd[0]).taxValueCHF) : null;
        if (value !== null) {
          coins.push({ symbol: head.securityAppendix, name: head.securityName ?? head.securityAppendix, valor: head.valorNumber || null, chf: value });
          if (coins.length > MAX_RECORDS) throw unknownFormat();
        }
      }
    }
  };
  let complete = false;
  let lastTurn = Date.now();
  try {
    for await (const chunk of xml) {
      const data = chunk as Buffer;
      for (let offset = 0; offset < data.length; offset += SLICE) {
        const text = rest + data.toString('latin1', offset, Math.min(offset + SLICE, data.length));
        complete ||= text.includes('</kursliste>');
        rest = take(text);
        if (rest.length > MAX_OPEN_TEXT) throw unknownFormat();
        if (Date.now() - lastTurn > YIELD_AFTER_MS) {
          await new Promise((resolve) => setImmediate(resolve));
          lastTurn = Date.now();
        }
      }
    }
  } catch (error) {
    if (error instanceof KurslisteError) throw error;
    throw damaged();
  }
  take(rest);
  if (year === null) throw new KurslisteError('Die Datei ist keine ESTV-Kursliste (kein Element <kursliste year="...">).');
  if (!complete) throw new KurslisteError('Die Kursliste-Datei ist unvollständig.');
  return { year, coins, currencies, securities };
}

// ---- ICTax download ----

interface ExportItem {
  exportFile: { id: number; fileName: string; fileHash: string; fileSize: number };
  exportType: { shortName: string };
}

/** Downloads the full XML export (newest schema) of a tax year from ICTax. */
export async function downloadKursliste(http: RateLimitedHttp, year: number): Promise<{ zip: Buffer; url: string }> {
  http.configure('ictax', { capacity: 1, refillPerSec: 0.5 });
  const session = await http.request(`${API}/authentication/session.json`, { bucket: 'ictax' });
  const sessionBody = (await session.json().catch(() => null)) as { data?: { csrfToken?: string } } | null;
  const token = sessionBody?.data?.csrfToken;
  const cookie = session.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ');
  if (!session.ok || !token) throw new KurslisteError(`ICTax hat keine Sitzung geöffnet (HTTP ${session.status}).`);
  const listed = await http.request(`${API}/xml/xmls.json`, {
    bucket: 'ictax',
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-csrf-token': token, cookie },
    body: JSON.stringify({ year }),
  });
  const list = (await listed.json().catch(() => null)) as { data?: ExportItem[] } | null;
  if (!listed.ok || !Array.isArray(list?.data)) throw new KurslisteError(`ICTax hat die Exporte ${year} nicht aufgelistet (HTTP ${listed.status}).`);
  // The full list ("INIT"), newest schema first; the delta files hold only changes.
  const full = list.data
    .filter((item) => /^THIRD\.INIT\.\d+$/.test(item.exportType?.shortName ?? ''))
    .sort((a, b) => Number(b.exportType.shortName.split('.')[2]) - Number(a.exportType.shortName.split('.')[2]))[0];
  if (!full) throw new KurslisteNotPublished(year);
  const file = full.exportFile;
  if (file.fileSize > MAX_ZIP_BYTES) throw new KurslisteError(`Die Kursliste-Datei ist grösser als erwartet (${file.fileSize} Bytes).`);
  const url = `${API}/xml/download/${file.id}/${encodeURIComponent(file.fileHash)}/${encodeURIComponent(file.fileName)}`;
  const download = await http.request(url, { bucket: 'ictax', timeoutMs: 10 * 60_000, maxRetries: 2, maxBytes: MAX_ZIP_BYTES });
  if (!download.ok) throw new KurslisteError(`Der Download der Kursliste ist fehlgeschlagen (HTTP ${download.status}).`);
  // Read with a limit: the size ICTax announced is not trusted.
  const parts: Buffer[] = [];
  let size = 0;
  for await (const part of download.body ?? []) {
    size += (part as Uint8Array).length;
    // Leaving the loop cancels the rest of the download.
    if (size > MAX_ZIP_BYTES) throw new KurslisteError('Die Kursliste-Datei ist grösser als erwartet.');
    parts.push(Buffer.from(part as Uint8Array));
  }
  return { zip: Buffer.concat(parts), url };
}

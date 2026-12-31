// Papers for the tax return, by tax year (0119_tax_document.sql). Private: neither a file nor its name is ever in a log, a
// message, the feed or a question to the AI. The type is what the first bytes say, never what the name says.
import { newId, taxFileNames, TAX_DOCUMENT_KINDS, TAX_DOCUMENT_MAX_BYTES, TAX_DOCUMENT_NAME_MAX, type AddTaxDocumentRequest, type TaxDocument, type TaxDocumentKind } from '@wealthview/shared';
import type { Db } from '../db/db';
import { decryptBytes, encryptSecret, type MasterKey } from '../secrets/index';
import { RequestError } from '../sync/index';

/** So many a year: far more than anybody hands in, and a zip of them stays one every program opens. */
const MOST = 100;
const FIELD = 'tax-document';

type Row = Omit<TaxDocument, 'fileName'>;

export const DOCUMENT_TYPES: Record<TaxDocument['type'], string> = { pdf: 'application/pdf', jpg: 'image/jpeg', png: 'image/png', heic: 'image/heic' };
const HEIC_BRANDS = new Set(['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx', 'mif1', 'msf1']);
function typeOf(data: Buffer): TaxDocument['type'] | null {
  if (data.subarray(0, 5).toString('latin1') === '%PDF-') return 'pdf';
  if (data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'jpg';
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'png';
  if (data.subarray(4, 8).toString('latin1') === 'ftyp' && HEIC_BRANDS.has(data.subarray(8, 12).toString('latin1'))) return 'heic';
  return null;
}

/** One line, without what no file name may hold. */
// eslint-disable-next-line no-control-regex
const plain = (name: string) => name.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069/\\:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
function nameOf(value: unknown): string {
  const name = typeof value === 'string' ? plain(value).slice(0, TAX_DOCUMENT_NAME_MAX).trim() : '';
  if (name === '') throw new RequestError(400, 'Bitte einen Namen eingeben');
  return name;
}

const FILE_NAMES: Record<TaxDocumentKind, string | null> = { health: 'Krankenkasse', salary: 'Lohnausweis', other: null };
/** Clear names for the files of a year, each only once, also beside the reports in the zip: Krankenkasse_2026.pdf, Krankenkasse_2026_2.pdf. */
function withFileNames(year: number, rows: Row[]): TaxDocument[] {
  const used = new Set(Object.values(taxFileNames(year)).map((name) => name.toLowerCase()));
  return rows.map((row) => {
    const base = `${(FILE_NAMES[row.kind] ?? row.name).replace(/^\.+/, '').replace(/ /g, '_') || 'Unterlage'}_${year}`;
    let fileName = `${base}.${row.type}`;
    for (let count = 2; used.has(fileName.toLowerCase()); count++) fileName = `${base}_${count}.${row.type}`;
    used.add(fileName.toLowerCase());
    return { ...row, fileName };
  });
}

export function listDocuments(db: Db, year: number): TaxDocument[] {
  return withFileNames(year, db.prepare('SELECT id, kind, name, type, size, added_at AS addedAt FROM tax_document WHERE year = ? ORDER BY added_at, rowid').all(year) as Row[]);
}

/** So a paper can always be reached. */
export const firstYearOfDocuments = (db: Db): number | null => (db.prepare('SELECT MIN(year) AS year FROM tax_document').get() as { year: number | null }).year;

/** The tax year a paper is in; null: there is none. */
export function yearOfDocument(db: Db, id: string): number | null {
  return (db.prepare('SELECT year FROM tax_document WHERE id = ?').get(id) as { year: number } | undefined)?.year ?? null;
}

export function readDocument(db: Db, key: MasterKey, id: string): Buffer {
  const { content, name } = db.prepare('SELECT content_enc AS content, name FROM tax_document_file JOIN tax_document ON id = document_id WHERE document_id = ?').get(id) as { content: Buffer; name: string };
  try {
    return decryptBytes(key, id, FIELD, content);
  } catch {
    throw new RequestError(400, `«${name}» lässt sich nicht öffnen: verschlüsselt mit einem anderen Hauptschlüssel (master key). Lege den alten Schlüssel zurück, oder lösche die Unterlage und füge sie neu hinzu.`);
  }
}

export function addDocument(db: Db, key: MasterKey, year: number, input: Partial<AddTaxDocumentRequest>, now: Date): void {
  if (!TAX_DOCUMENT_KINDS.includes(input.kind as TaxDocumentKind)) throw new RequestError(400, 'Unbekannte Art');
  const name = nameOf(input.name);
  const data = Buffer.from(typeof input.data === 'string' ? input.data : '', 'base64');
  if (data.length > TAX_DOCUMENT_MAX_BYTES) throw new RequestError(400, 'Die Datei ist grösser als 20 MB');
  const type = typeOf(data);
  if (!type) throw new RequestError(400, 'Nur PDF und Fotos (JPG, PNG, HEIC) gehen hier');
  if (listDocuments(db, year).length >= MOST) throw new RequestError(400, `Mehr als ${MOST} Unterlagen gehen nicht`);
  const id = newId();
  const sealed = encryptSecret(key, id, FIELD, data);
  db.transaction(() => {
    db.prepare('INSERT INTO tax_document (id, year, kind, name, type, size, added_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, year, input.kind, name, type, data.length, now.toISOString());
    db.prepare('INSERT INTO tax_document_file (document_id, content_enc) VALUES (?, ?)').run(id, sealed);
  })();
}

export function changeDocument(db: Db, id: string, { name, year }: { name?: unknown; year?: number }): void {
  const next = name === undefined ? null : nameOf(name);
  if (year !== undefined && year !== yearOfDocument(db, id) && listDocuments(db, year).length >= MOST) throw new RequestError(400, `Mehr als ${MOST} Unterlagen gehen nicht`);
  db.prepare('UPDATE tax_document SET name = coalesce(?, name), year = coalesce(?, year) WHERE id = ?').run(next, year ?? null, id);
}

/** Its place in the file is written over too; the backups forget it as they are replaced. */
export function deleteDocument(db: Db, id: string): void {
  const before = db.pragma('secure_delete', { simple: true });
  db.pragma('secure_delete = ON');
  try {
    db.prepare('DELETE FROM tax_document WHERE id = ?').run(id);
  } finally {
    db.pragma(`secure_delete = ${String(before)}`);
  }
}

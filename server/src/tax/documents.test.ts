// The papers for the tax return: stored sealed, in every backup, and handed out so that nothing in them can run. Invented files.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { TAX_DOCUMENT_MAX_BYTES, type TaxDocumentsResponse, type TaxStatusResponse } from '@wealthview/shared';
import { runNightlyBackup } from '../backup/index';
import { restoreBackup } from '../backup/restore';
import { loadConfig } from '../config';
import { openDatabase, runMigrations } from '../db/db';
import { seedDemo } from '../demo/seed';
import { generateMasterKey, holdsEncryptedSecrets } from '../secrets/index';
import { createTestServer } from '../testServer';
import { readDocument } from './documents';

const PDF = Buffer.from('%PDF-1.7\nMuster Kasse, Police 2026\n%%EOF');
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('a photo')]);
const HEIC = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypheic'), Buffer.from('a photo')]);
const masterKey = generateMasterKey();

let folder: string;
beforeEach(() => (folder = mkdtempSync(join(tmpdir(), 'wv-papers-'))));
afterEach(() => rmSync(folder, { recursive: true, force: true }));

async function server(options: Parameters<typeof createTestServer>[0] = {}) {
  const parts = await createTestServer({ masterKey, ...options });
  const send = async (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object) => {
    const answer = await parts.inject({ method, url, ...(method === 'GET' ? {} : { payload: payload ?? {} }) });
    return { status: answer.statusCode, message: (answer.json() as { message?: string }).message, papers: (answer.json() as TaxDocumentsResponse).documents, body: answer.body };
  };
  const add = (year: number, kind: string, name: string, data: Buffer) => send('POST', `/api/tax/${year}/documents`, { kind, name, data: data.toString('base64') });
  return { ...parts, send, add };
}

/** Name and content of every file of a zip, read by its directory; the checksums are right. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = zip.length - 22;
  let at = zip.readUInt32LE(end + 16);
  for (let index = 0; index < zip.readUInt16LE(end + 10); index++) {
    expect(zip.readUInt32LE(at)).toBe(0x02014b50);
    const [crc, size, length] = [zip.readUInt32LE(at + 16), zip.readUInt32LE(at + 24), zip.readUInt16LE(at + 28)];
    const local = zip.readUInt32LE(at + 42);
    expect(zip.readUInt32LE(local)).toBe(0x04034b50);
    const from = local + 30 + zip.readUInt16LE(local + 26);
    const data = zip.subarray(from, from + size);
    expect(crc32(data)).toBe(crc);
    files.set(zip.subarray(at + 46, at + 46 + length).toString('utf8'), data);
    at += 46 + length;
  }
  return files;
}

it('keeps papers by year, under clear names, and changes, moves and deletes them', async () => {
  const { db, send, add } = await server();
  await add(2026, 'health', 'scan_0001', PDF);
  await add(2026, 'health', 'scan_0002', PDF);
  const { papers } = await add(2026, 'other', 'Rechnung "Prüfung"/März', JPG);
  expect(papers.map((paper) => [paper.kind, paper.name, paper.type, paper.size, paper.fileName])).toEqual([
    ['health', 'scan_0001', 'pdf', PDF.length, 'Krankenkasse_2026.pdf'],
    ['health', 'scan_0002', 'pdf', PDF.length, 'Krankenkasse_2026_2.pdf'],
    ['other', 'Rechnung Prüfung März', 'jpg', JPG.length, 'Rechnung_Prüfung_März_2026.jpg'],
  ]);
  const [first, second, third] = papers.map((paper) => `/api/tax/documents/${paper.id}`);
  expect((await send('PUT', third!, { name: 'Zahnarzt' })).papers.at(-1)).toMatchObject({ name: 'Zahnarzt', fileName: 'Zahnarzt_2026.jpg' });
  expect((await send('PUT', third!, { name: '  ' })).status).toBe(400);
  // The next year and one long ago can be picked, with or without entries.
  expect((await send('PUT', second!, { year: 2027 })).papers).toHaveLength(2);
  expect((await send('GET', '/api/tax/2027/documents')).papers).toMatchObject([{ fileName: 'Krankenkasse_2027.pdf' }]);
  expect((await add(2019, 'salary', 'Lohn', PDF)).status).toBe(200);
  expect((await add(2031, 'salary', 'Lohn', PDF)).status).toBe(400);
  const before = db.pragma('secure_delete', { simple: true });
  expect((await send('DELETE', first!)).papers).toHaveLength(1);
  expect(db.pragma('secure_delete', { simple: true })).toBe(before);
  expect((await send('DELETE', first!)).status).toBe(404);
  expect((await send('GET', '/api/tax/2026')).body).toContain('"years":[2027,2026,');
});

it('keeps old papers in reach, never two files of one name in the zip, and all or nothing of a change', async () => {
  const { db, inject, send, add } = await server();
  await seedDemo(db);
  await add(2016, 'other', 'Alt', PDF);
  db.prepare('UPDATE tax_document SET year = 2009').run();
  expect((await send('GET', '/api/tax/2026')).body).toContain('2010,2009]');
  await add(2025, 'other', 'Steuerauszug Krypto', PDF);
  const names = [...unzip((await inject({ url: '/api/tax/2025/all.zip' })).rawPayload).keys()];
  expect(names).toContain('Steuerauszug_Krypto_2025_2.pdf');
  expect(new Set(names).size).toBe(names.length);
  const { papers } = await add(2024, 'other', 'a', PDF);
  const copy = db.prepare('INSERT INTO tax_document (id, year, kind, name, type, size, added_at) SELECT ?, year, kind, name, type, size, added_at FROM tax_document WHERE id = ?');
  for (let index = 1; index < 100; index++) copy.run(`x${index}`, papers[0]!.id);
  // Full, but its own ones can be renamed; none can come, and then its name stays too.
  expect((await send('PUT', `/api/tax/documents/${papers[0]!.id}`, { name: 'b', year: 2024 })).status).toBe(200);
  const { papers: other } = await add(2023, 'other', 'c', PDF);
  expect((await send('PUT', `/api/tax/documents/${other[0]!.id}`, { name: 'd', year: 2024 })).status).toBe(400);
  expect((await send('GET', '/api/tax/2023/documents')).papers).toMatchObject([{ name: 'c' }]);
});

it('takes only papers and photos, by what is in them, up to 20 MB', async () => {
  const { send, add } = await server();
  for (const data of [Buffer.from('<html><script>alert(1)</script>'), Buffer.from('<svg onload="x"/>'), Buffer.from('PK\u0003\u0004'), Buffer.alloc(0)]) expect(await add(2026, 'health', 'police.pdf', data)).toMatchObject({ status: 400, message: 'Nur PDF und Fotos (JPG, PNG, HEIC) gehen hier' });
  expect((await add(2026, 'nothing', 'a', PDF)).status).toBe(400);
  expect((await add(2026, 'health', 'big', Buffer.concat([PDF, Buffer.alloc(TAX_DOCUMENT_MAX_BYTES - PDF.length)]))).status).toBe(200);
  expect((await add(2026, 'health', 'bigger', Buffer.concat([PDF, Buffer.alloc(TAX_DOCUMENT_MAX_BYTES)]))).status).toBeGreaterThanOrEqual(400);
  expect((await send('GET', '/api/tax/2026/documents')).papers).toHaveLength(1);
});

it('hands a file out so that nothing in it can run, only when signed in, and never to a cache', async () => {
  const { app, inject, add } = await server();
  await add(2026, 'health', 'Police', PDF);
  const { papers } = await add(2026, 'other', 'Foto Ä', HEIC);
  const url = `/api/tax/documents/${papers[0]!.id}/file`;
  const shown = await inject({ url });
  expect(shown.rawPayload).toEqual(PDF);
  expect(shown.headers).toMatchObject({ 'content-type': 'application/pdf', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'x-frame-options': 'DENY' });
  expect(shown.headers['content-security-policy']).toContain("default-src 'none'");
  expect(shown.headers['content-disposition']).toMatch(/^inline; filename="Krankenkasse_2026\.pdf"/);
  expect((await inject({ url: `${url}?download=1` })).headers['content-disposition']).toMatch(/^attachment;/);
  expect((await inject({ url: `/api/tax/documents/${papers[1]!.id}/file` })).headers['content-disposition']).toBe(`attachment; filename="Foto_A_2026.heic"; filename*=UTF-8''Foto_%C3%84_2026.heic`);
  for (const path of [url, '/api/tax/2026/documents', '/api/tax/2026/all.zip']) expect((await app.inject({ url: path })).statusCode).toBe(401);
  expect((await inject({ url: '/api/tax/documents/none/file' })).statusCode).toBe(404);
});

it('puts everything of a year into one zip', async () => {
  const { db, inject, send, add } = await server();
  await seedDemo(db);
  await add(2025, 'health', 'x', PDF);
  await add(2025, 'other', 'Ärztin', JPG);
  const answer = await inject({ url: '/api/tax/2025/all.zip' });
  expect(answer.headers).toMatchObject({ 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="Steuern_2025.zip"' });
  const files = unzip(answer.rawPayload);
  const { bank } = (await inject({ url: '/api/tax/2025' })).json() as TaxStatusResponse;
  expect([...files.keys()]).toEqual(['Krankenkasse_2025.pdf', 'Ärztin_2025.jpg', 'Steuerauszug_Krypto_2025.pdf', 'Transaktionen_Krypto_2025.csv', ...(bank.accounts.length + bank.securities.length > 0 ? ['Fonds_Aktien_Konten_2025.csv'] : [])]);
  expect(files.get('Krankenkasse_2025.pdf')).toEqual(PDF);
  expect(files.get('Steuerauszug_Krypto_2025.pdf')!.subarray(0, 5).toString()).toBe('%PDF-');
  // A year that is not over has only the papers; one without anything has no zip.
  await add(2027, 'health', 'x', PDF);
  expect([...unzip((await inject({ url: '/api/tax/2027/all.zip' })).rawPayload).keys()]).toEqual(['Krankenkasse_2027.pdf']);
  expect((await send('GET', '/api/tax/2026/all.zip')).status).toBe(404);
});

it('is sealed in the database, and there again after a restored backup', async () => {
  const config = { ...loadConfig({ WV_DATA_DIR: folder }), now: () => new Date('2026-11-21T02:00:00Z') };
  const db = openDatabase(join(folder, 'wealthview.db'));
  runMigrations(db);
  expect(holdsEncryptedSecrets(db)).toBe(false);
  const { app, add, send } = await server({ db, config });
  const { papers } = await add(2026, 'health', 'Police', PDF);
  // A new master key could never open it.
  expect(holdsEncryptedSecrets(db)).toBe(true);
  const backup = (await runNightlyBackup(db, config, config.now()))!.file;
  expect(readFileSync(backup).includes('Muster Kasse')).toBe(false);
  await send('DELETE', `/api/tax/documents/${papers[0]!.id}`);
  expect(db.prepare('SELECT count(*) AS n FROM tax_document_file').get()).toEqual({ n: 0 });
  await app.close();
  db.close();
  restoreBackup(backup, folder, config.now());
  const restored = openDatabase(join(folder, 'wealthview.db'));
  expect(readDocument(restored, masterKey, papers[0]!.id)).toEqual(PDF);
  expect(() => readDocument(restored, generateMasterKey(), papers[0]!.id)).toThrow(/lässt sich nicht öffnen/);
  restored.close();
});

it('says why nothing can be stored without a master key', async () => {
  const { add } = await server({ masterKey: null });
  expect(await add(2026, 'health', 'Police', PDF)).toMatchObject({ status: 400, message: expect.stringContaining('Hauptschlüssel') as string });
});

it('says that a paper of a lost master key cannot be opened, before a zip begins', async () => {
  const { db, add } = await server();
  const { papers } = await add(2026, 'other', 'Rechnung', PDF);
  const { send } = await server({ db, masterKey: generateMasterKey() });
  for (const url of [`/api/tax/documents/${papers[0]!.id}/file`, '/api/tax/2026/all.zip']) {
    const answer = await send('GET', url);
    expect(answer.status).toBe(400);
    expect(answer.message).toContain('«Rechnung» lässt sich nicht öffnen');
  }
});

it('says that the disk is full instead of an internal error', async () => {
  const { app, db, add } = await server();
  db.pragma(`max_page_count = ${String(db.pragma('page_count', { simple: true }))}`);
  const answer = await add(2026, 'other', 'Rechnung', Buffer.concat([PDF, Buffer.alloc(200_000, 7)]));
  expect(answer.status).toBe(507);
  expect(answer.message).toContain('The disk of the server is full');
  expect((await app.inject({ url: '/api/health' })).statusCode).toBe(200);
});

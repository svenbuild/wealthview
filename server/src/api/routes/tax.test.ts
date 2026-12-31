import { describe, expect, it, vi } from 'vitest';
import type { TaxStatusResponse } from '@wealthview/shared';
import { seedDemo } from '../../demo/seed';
import { createHttp } from '../../http/index';
import { createTestServer } from '../../testServer';
import { readKursliste } from '../../tax/kursliste';
import { makeZip, pdfText, SAMPLE, sampleZip } from '../../tax/testing';

/** The demo server (clock at 2026-11-21) with the demo story and its made-up Kursliste 2025. */
async function demoServer(options: Parameters<typeof createTestServer>[0] = {}) {
  const server = await createTestServer(options);
  await seedDemo(server.db);
  // The demo seed stores a Kursliste 2025; these tests start without one for 2024.
  return server;
}

const status = (response: { json(): unknown }) => response.json() as TaxStatusResponse;

/** ICTax as the server sees it: a session with a CSRF token and cookie, the export list of a year, the zip. */
function fakeIctax(exports: Record<number, Buffer | null>) {
  const calls: string[] = [];
  const fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    calls.push(`${init?.method ?? 'GET'} ${url.pathname}`);
    const headers = new Headers(init?.headers);
    if (url.pathname === '/extern/api/authentication/session.json') {
      return new Response(JSON.stringify({ status: 'SUCCESS', data: { csrfToken: 'token-1' } }), {
        headers: { 'content-type': 'application/json', 'set-cookie': 'JSESSIONID=abc; Path=/extern; Secure; HttpOnly' },
      });
    }
    if (url.pathname === '/extern/api/xml/xmls.json') {
      if (headers.get('x-csrf-token') !== 'token-1' || headers.get('cookie') !== 'JSESSIONID=abc') return new Response('<html>not found</html>', { status: 404 });
      const year = (JSON.parse(String(init?.body)) as { year: number }).year;
      const zip = exports[year];
      const data = zip
        ? [
            { exportType: { shortName: 'THIRD.DELTA.220' }, exportFile: { id: 7, fileHash: 'h7', fileName: `kursliste_${year}.zip`, fileSize: 10 } },
            { exportType: { shortName: 'THIRD.INIT.120' }, exportFile: { id: 8, fileHash: 'h8', fileName: `kursliste_${year}.zip`, fileSize: 10 } },
            { exportType: { shortName: 'THIRD.INIT.220' }, exportFile: { id: 9, fileHash: 'h9', fileName: `kursliste_${year}.zip`, fileSize: zip.length } },
          ]
        : [];
      return new Response(JSON.stringify({ status: 'SUCCESS', data }), { headers: { 'content-type': 'application/json' } });
    }
    const download = /^\/extern\/api\/xml\/download\/9\/h9\/kursliste_(\d{4})\.zip$/.exec(url.pathname);
    if (download) return new Response(exports[Number(download[1])]!, { headers: { 'content-type': 'application/zip' } });
    return new Response('unexpected', { status: 500 });
  }) as typeof globalThis.fetch;
  let time = 0;
  const clock = { now: () => time, sleep: async (ms: number) => void (time += ms) };
  return { calls, http: createHttp({ allowedHosts: ['www.ictax.admin.ch'], fetch, clock, maxRetries: 0 }) };
}

/** The status of a year once its Kursliste fetch has ended. */
const fetched = (server: Awaited<ReturnType<typeof demoServer>>, year: number) =>
  vi.waitFor(async () => {
    const value = status(await server.inject({ method: 'GET', url: `/api/tax/${year}` }));
    expect(value.kursliste.state).not.toBe('loading');
    return value;
  }, { timeout: 2000, interval: 10 });

describe('tax routes', () => {
  it('report the status of a year without any amounts', async () => {
    const server = await demoServer();
    const done = status(await server.inject({ method: 'GET', url: '/api/tax/2025' }));
    expect(done).toMatchObject({ year: 2025, years: [2027, 2026, 2025, 2024, 2023, 2022, 2021, 2020, 2019, 2018, 2017, 2016], complete: true, kursliste: { state: 'loaded', coins: 7, currencies: 2, message: null } });
    expect(done.missing).toEqual([{ symbol: 'ARB', reason: 'Nicht in der Kursliste.', rate: 'market' }]);
    expect(done.openPoints).toEqual(['ARB: Nicht in der Kursliste. Bewertet mit dem Marktkurs per 31.12.', '1 Übertrag in der App zu prüfen (bis zur Bestätigung als Auszahlung und Einzahlung gezählt).']);
    expect(done.person).toEqual({ lastName: '', firstName: '', address: '', postcodeCity: '', taxId: '' });
    expect(done.matched.map((item) => item.symbol)).toContain('BTC');
    expect(done.providers.map((item) => item.name)).toEqual(['Kraken', 'OneKey', 'Revolut X']);
    expect(done.providers.every((item) => item.entries > 0)).toBe(true);
    expect(JSON.stringify(done)).not.toMatch(/"\w*(chf|value)\w*":/i);

    const open = status(await server.inject({ method: 'GET', url: '/api/tax/2026' }));
    expect(open).toMatchObject({ complete: false, kursliste: { state: 'missing' }, matched: [], missing: [], providers: [] });
    expect((await server.inject({ method: 'GET', url: '/api/tax/2028' })).statusCode).toBe(400);
    expect((await server.app.inject({ method: 'GET', url: '/api/tax/2025' })).statusCode).toBe(401);
  });

  it('make the PDF and the CSV of a completed year only', async () => {
    const server = await demoServer();
    const pdf = await server.inject({ method: 'GET', url: '/api/tax/2025/report.pdf' });
    expect(pdf.statusCode).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['content-disposition']).toBe('attachment; filename="Steuerauszug_Krypto_2025.pdf"');
    expect(pdf.rawPayload.subarray(0, 5).toString()).toBe('%PDF-');
    const csv = await server.inject({ method: 'GET', url: '/api/tax/2025/transactions.csv' });
    expect(csv.headers['content-type']).toMatch(/^text\/csv/);
    expect(csv.headers['content-disposition']).toBe('attachment; filename="Transaktionen_Krypto_2025.csv"');
    expect(csv.body.split('\r\n')[0]).toBe(String.fromCharCode(0xfeff) + 'Datum;Anbieter;Konto;Art;Bezeichnung;Anzahl;Kurs CHF;Wert CHF;Gebühr CHF;Gegenkonto;Berücksichtigt;Transaktions-Hash;Bemerkung;Buchungs-ID');
    for (const url of ['/api/tax/2026/report.pdf', '/api/tax/2026/transactions.csv']) {
      const refused = await server.inject({ method: 'GET', url });
      expect(refused.statusCode).toBe(400);
      expect(refused.json()).toMatchObject({ message: 'Das Steuerjahr 2026 ist noch nicht abgeschlossen' });
    }
  });

  it('keep the taxpayer details for the head of the Steuerauszug', async () => {
    const server = await demoServer();
    const person = { lastName: 'Muster', firstName: 'Hans', address: 'Musterstrasse 1', postcodeCity: '8000 Zürich', taxId: '' };
    const saved = await server.inject({ method: 'PUT', url: '/api/tax/person', payload: { ...person, firstName: '  Hans ' } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toEqual(person);
    expect(status(await server.inject({ method: 'GET', url: '/api/tax/2025' })).person).toEqual(person);
    const pdf = await server.inject({ method: 'GET', url: '/api/tax/2025/report.pdf' });
    expect(pdfText(pdf.rawPayload)).toContain('Hans Muster');
    const refused = async (payload: unknown) => {
      const answer = await server.inject({ method: 'PUT', url: '/api/tax/person', payload: payload as object });
      expect(answer.statusCode, JSON.stringify(payload)).toBe(400);
      return answer.json<{ message: string }>().message;
    };
    expect(await refused({ ...person, address: 'x'.repeat(61) })).toBe('Höchstens 60 Zeichen in diesem Feld');
    expect(await refused({ ...person, taxId: '7'.repeat(31) })).toBe('Höchstens 30 Zeichen in diesem Feld');
    await refused({ ...person, address: 'two\nlines' });
    await refused({ ...person, taxId: 7 });
    // A malformed body never erases the stored details: every field must be there.
    await refused([]);
    await refused({ lastname: 'Muster' });
    // The PDF's font cannot print every character.
    expect(await refused({ ...person, firstName: 'Łukasz' })).toBe('Diese Zeichen kann das PDF nicht drucken: Ł');
    expect(status(await server.inject({ method: 'GET', url: '/api/tax/2025' })).person).toEqual(person);
    expect((await server.app.inject({ method: 'PUT', url: '/api/tax/person', payload: person })).statusCode).toBe(401);
    // All five empty: the setting is removed.
    await server.inject({ method: 'PUT', url: '/api/tax/person', payload: { lastName: '', firstName: '', address: '', postcodeCity: '', taxId: '' } });
    expect(server.db.prepare("SELECT COUNT(*) AS n FROM setting WHERE key = 'tax_person'").get()).toEqual({ n: 0 });
  });

  it('take an uploaded Kursliste zip of the right year, as a zip only', async () => {
    const server = await demoServer();
    const upload = (year: number, payload: Buffer, type = 'application/zip') =>
      server.inject({ method: 'POST', url: `/api/tax/${year}/kursliste`, payload, headers: { 'content-type': type } });
    const wrongYear = status(await upload(2024, sampleZip()));
    expect(wrongYear.kursliste).toMatchObject({ state: 'failed', message: 'Das ist die Kursliste 2025, nicht 2024.' });
    expect(readKursliste(server.db, 2024)).toBeNull();
    const broken = status(await upload(2024, Buffer.from('no zip')));
    expect(broken.kursliste).toMatchObject({ state: 'failed', message: 'Die Datei ist keine Zip-Datei.' });

    const loaded = status(await upload(2025, sampleZip()));
    expect(loaded.kursliste).toMatchObject({ state: 'loaded', source: 'upload', coins: 3, currencies: 3, message: null });
    // The sample has BTC, ETH and USDC (and EUR, USD): the demo's SOL, ADA, ... are now valued with the app's price.
    expect(loaded.missing.map((item) => item.symbol)).toContain('SOL');
    // A later broken upload says so; the stored list stays in use.
    const again = status(await upload(2025, Buffer.from('no zip')));
    expect(again.kursliste).toMatchObject({ state: 'failed', source: 'upload', coins: 3, message: 'Die Datei ist keine Zip-Datei.' });

    // Not a zip content type: refused before the route (CSRF rule); no session: 401.
    expect((await upload(2025, sampleZip(), 'text/plain')).statusCode).toBe(415);
    expect((await server.app.inject({ method: 'POST', url: '/api/tax/2025/kursliste', payload: sampleZip(), headers: { 'content-type': 'application/zip' } })).statusCode).toBe(401);
    // A zip on another route is refused like any other non-JSON body.
    expect((await server.inject({ method: 'POST', url: '/api/tax/2025/kursliste/fetch', payload: sampleZip(), headers: { 'content-type': 'application/zip' } })).statusCode).toBe(415);
    const json = await server.inject({ method: 'POST', url: '/api/tax/2025/kursliste', payload: {} });
    expect(json.statusCode).toBe(400);
  });

  it('fetch the Kursliste from ICTax in the background (session, export list, newest full export)', async () => {
    const sample2024 = makeZip([{ name: 'kursliste_2024.xml', data: Buffer.from(SAMPLE.toString('latin1').replace('year="2025"', 'year="2024"'), 'latin1') }]);
    const ictax = fakeIctax({ 2024: sample2024, 2023: null });
    const server = await demoServer({ http: ictax.http });
    const started = status(await server.inject({ method: 'POST', url: '/api/tax/2024/kursliste/fetch', payload: {} }));
    expect(started.kursliste.state).toBe('loading');
    const loaded = await fetched(server, 2024);
    expect(loaded.kursliste).toMatchObject({ state: 'loaded', source: 'https://www.ictax.admin.ch/extern/api/xml/download/9/h9/kursliste_2024.zip', coins: 3 });
    expect(ictax.calls).toEqual(['GET /extern/api/authentication/session.json', 'POST /extern/api/xml/xmls.json', 'GET /extern/api/xml/download/9/h9/kursliste_2024.zip']);

    // No full export of the year yet: "not published", nothing stored.
    await server.inject({ method: 'POST', url: '/api/tax/2023/kursliste/fetch', payload: {} });
    const missing = await fetched(server, 2023);
    expect(missing.kursliste).toMatchObject({ state: 'not_published', message: 'Die ESTV hat noch keine Werte per Ende 2023. Sie erscheinen Anfang Januar 2024.' });
    // The current year cannot be fetched (it is not over).
    expect((await server.inject({ method: 'POST', url: '/api/tax/2026/kursliste/fetch', payload: {} })).statusCode).toBe(400);
  });
});

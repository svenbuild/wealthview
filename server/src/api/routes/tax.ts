// Tax export (docs/TAX-EXPORT.md): the year's status, loading the ESTV Kursliste (fetch from ICTax or upload of the
// zip), the PDF and CSV of a completed tax year, the user's papers of any year, and all of it as one zip.
import { Readable } from 'node:stream';
import type { FastifyPluginAsync } from 'fastify';
import { TAX_DOCUMENT_MAX_BYTES, taxFileNames, TRANSIT_SOURCE_ID, type TaxStatusResponse } from '@wealthview/shared';
import type { Db } from '../../db/db';
import { RequestError } from '../../sync/index';
import { importKurslisteZip, readKursliste } from '../../tax/kursliste';
import { downloadKursliste, KurslisteError, KurslisteNotPublished, MAX_ZIP_BYTES } from '../../tax/kurslisteFile';
import { bankCsv, taxCsv } from '../../tax/csv';
import { addDocument, changeDocument, deleteDocument, DOCUMENT_TYPES, firstYearOfDocuments, listDocuments, readDocument, yearOfDocument } from '../../tax/documents';
import { readTaxPerson, saveTaxPerson } from '../../tax/person';
import { renderTaxPdf } from '../../tax/pdf';
import { buildBankList } from '../../tax/bankList';
import { buildTaxReport } from '../../tax/report';
import { swissTime } from '../../tax/year';
import { zipOf, type ZipFile } from '../../tax/zip';
import { defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';

/** The tax year of a moment (Swiss time). */
const swissYear = (now: Date) => Number(swissTime(now.toISOString()).month.slice(0, 4));

/** Papers are kept this long, so a year without any entry can be picked too. */
const YEARS_BACK = 10;
/** What a file of the biggest size takes as base64 in JSON. */
const MAX_DOCUMENT_BODY = Math.ceil((TAX_DOCUMENT_MAX_BYTES * 4) / 3) + 4096;
/** A paper opened in the browser may load and run nothing. */
const PAPER_POLICY = "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

/** The tax years to pick, newest first (TaxStatusResponse.years). */
function taxYears(db: Db, now: Date): number[] {
  const { oldest } = db.prepare("SELECT MIN(time) AS oldest FROM entry").get() as { oldest: string | null };
  const current = swissYear(now);
  const first = Math.min(oldest ? swissYear(new Date(oldest)) : current, firstYearOfDocuments(db) ?? current, current - YEARS_BACK);
  return Array.from({ length: current - first + 2 }, (_, index) => current + 1 - index);
}

export const taxRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  useErrorAnswers(app);
  /** Kursliste fetches running now, and the last failure per year (until the next try). */
  const loading = new Map<number, Promise<void>>();
  const failures = new Map<number, { state: 'failed' | 'not_published'; message: string }>();

  const yearOf = (text: string): number => {
    const year = Number(text);
    const years = taxYears(deps.db, deps.config.now());
    if (!years.includes(year)) throw new RequestError(400, `Bitte ein Steuerjahr von ${years.at(-1)} bis ${years[0]} wählen`);
    return year;
  };
  const completeYear = (text: string): number => {
    const year = yearOf(text);
    if (year >= swissYear(deps.config.now())) throw new RequestError(400, `Das Steuerjahr ${year} ist noch nicht abgeschlossen`);
    return year;
  };

  const status = (year: number): TaxStatusResponse => {
    const now = deps.config.now();
    const stored = readKursliste(deps.db, year);
    const failure = failures.get(year);
    const complete = year < swissYear(now);
    // While a fetch runs (asked every few seconds), the holdings are not replayed again.
    const report = complete && !loading.has(year) ? buildTaxReport(deps.db, year, now, stored) : null;
    return {
      year,
      years: taxYears(deps.db, now),
      complete,
      kursliste: {
        // A failed try shows even when an older list is stored (which stays in use).
        state: loading.has(year) ? 'loading' : (failure?.state ?? (stored ? 'loaded' : 'missing')),
        source: stored?.source ?? null,
        importedAt: stored?.importedAt ?? null,
        coins: stored?.coins.length ?? 0,
        currencies: stored?.currencies.length ?? 0,
        message: loading.has(year) ? null : (failure?.message ?? null),
      },
      matched: report?.kursliste.matched.map((item) => ({ symbol: item.symbol, name: item.kurslisteName ?? item.symbol })) ?? [],
      missing: report?.kursliste.missing.map((item) => ({ symbol: item.symbol, reason: item.reason ?? '', rate: item.source === 'app' ? ('market' as const) : ('none' as const) })) ?? [],
      providers: report?.providers.filter((item) => item.id !== TRANSIT_SOURCE_ID).map((item) => ({ name: item.name, entries: item.totals.entryCount })) ?? [],
      openPoints: report?.openPoints ?? [],
      person: readTaxPerson(deps.db),
      bank: report ? buildBankList(deps.db, year, now, stored) : { securities: [], accounts: [], reload: false },
    };
  };

  /** Runs an import; its failure is kept for the status (a list of another year, no values yet, a broken file). */
  const remember = async (year: number, work: () => Promise<unknown>): Promise<void> => {
    failures.delete(year);
    try {
      await work();
    } catch (error) {
      if (!(error instanceof KurslisteError)) app.log.error({ err: error }, 'Kursliste import failed');
      const message = error instanceof KurslisteError ? error.message : 'Die Kursliste konnte nicht geladen werden. Später erneut versuchen oder die Datei hochladen.';
      failures.set(year, { state: error instanceof KurslisteNotPublished ? 'not_published' : 'failed', message });
    }
  };

  defineRoute(app, 'taxStatus', async (request) => status(yearOf(request.params.year)));

  defineRoute(app, 'fetchKursliste', async (request) => {
    const year = completeYear(request.params.year);
    if (!loading.has(year)) {
      const job = remember(year, async () => {
        const { zip, url } = await downloadKursliste(deps.http, year);
        await importKurslisteZip(deps.db, year, zip, url, deps.config.now());
      }).finally(() => loading.delete(year));
      loading.set(year, job);
    }
    return status(year);
  });

  // The zip as it is (application/zip, see the CSRF rule in auth/index.ts), up to MAX_ZIP_BYTES.
  app.addContentTypeParser('application/zip', { parseAs: 'buffer', bodyLimit: MAX_ZIP_BYTES }, (_request, body, done) => done(null, body));
  defineRoute(
    app,
    'uploadKursliste',
    async (request) => {
      const year = completeYear(request.params.year);
      const body = request.body as unknown;
      if (!Buffer.isBuffer(body) || body.length === 0) throw new RequestError(400, 'Bitte die Zip-Datei der Kursliste senden (application/zip)');
      if (loading.has(year)) throw new RequestError(400, 'Die Kursliste wird gerade geladen');
      await remember(year, () => importKurslisteZip(deps.db, year, body, 'upload', deps.config.now()));
      return status(year);
    },
    { bodyLimit: MAX_ZIP_BYTES },
  );

  // The taxpayer's details for the head of the Steuerauszug (the body is never logged).
  defineRoute(app, 'updateTaxPerson', async (request) => saveTaxPerson(deps.db, request.body));

  defineRoute(app, 'taxPdf', async (request, reply) => {
    const year = completeYear(request.params.year);
    const report = buildTaxReport(deps.db, year, deps.config.now(), readKursliste(deps.db, year));
    const pdf = await renderTaxPdf(report, readTaxPerson(deps.db));
    reply.header('content-type', 'application/pdf').header('content-disposition', `attachment; filename="${taxFileNames(year).pdf}"`);
    return reply.send(pdf);
  });

  defineRoute(app, 'taxCsv', async (request, reply) => {
    const year = completeYear(request.params.year);
    const report = buildTaxReport(deps.db, year, deps.config.now(), readKursliste(deps.db, year));
    reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', `attachment; filename="${taxFileNames(year).csv}"`);
    return taxCsv(report);
  });

  const masterKey = () => {
    if (!deps.masterKey) throw new RequestError(400, 'Ohne Hauptschlüssel (WV_MASTER_KEY_FILE) können keine Unterlagen gespeichert werden');
    return deps.masterKey;
  };
  const documentsOf = (year: number) => ({ year, documents: listDocuments(deps.db, year) });
  const yearOfPaper = (id: string): number => {
    const year = yearOfDocument(deps.db, id);
    if (year === null) throw new RequestError(404, 'Diese Unterlage gibt es nicht mehr');
    return year;
  };

  defineRoute(app, 'taxDocuments', async (request) => documentsOf(yearOf(request.params.year)));

  defineRoute(
    app,
    'addTaxDocument',
    async (request) => {
      const year = yearOf(request.params.year);
      addDocument(deps.db, masterKey(), year, request.body ?? {}, deps.config.now());
      return documentsOf(year);
    },
    { bodyLimit: MAX_DOCUMENT_BODY },
  );

  defineRoute(app, 'updateTaxDocument', async (request) => {
    const { documentId } = request.params;
    const year = yearOfPaper(documentId);
    const { name, year: moved } = request.body ?? {};
    changeDocument(deps.db, documentId, { name, year: moved === undefined ? undefined : yearOf(typeof moved === 'number' ? String(moved) : '') });
    return documentsOf(year);
  });

  defineRoute(app, 'deleteTaxDocument', async (request) => {
    const year = yearOfPaper(request.params.documentId);
    deleteDocument(deps.db, request.params.documentId);
    return documentsOf(year);
  });

  defineRoute(app, 'taxDocumentFile', async (request, reply) => {
    const { documentId } = request.params;
    const paper = listDocuments(deps.db, yearOfPaper(documentId)).find((item) => item.id === documentId)!;
    // No browser shows a HEIC.
    const kept = request.query.download === '1' || paper.type === 'heic';
    reply
      .header('content-type', DOCUMENT_TYPES[paper.type])
      .header('content-disposition', `${kept ? 'attachment' : 'inline'}; filename="${asciiOf(paper.fileName)}"; filename*=UTF-8''${encodeURIComponent(paper.fileName).replace(/['()*]/g, (sign) => `%${sign.charCodeAt(0).toString(16)}`)}`)
      .header('content-security-policy', PAPER_POLICY);
    return reply.send(readDocument(deps.db, masterKey(), documentId)) as never;
  });

  defineRoute(app, 'taxZip', async (request, reply) => {
    const year = yearOf(request.params.year);
    const now = deps.config.now();
    const names = taxFileNames(year);
    const papers = listDocuments(deps.db, year);
    // One that cannot be opened is said now: once the answer runs it could only break off.
    for (const paper of papers) readDocument(deps.db, masterKey(), paper.id);
    const files: ZipFile[] = papers.map((paper) => ({ name: paper.fileName, time: new Date(paper.addedAt), data: () => readDocument(deps.db, masterKey(), paper.id) }));
    if (year < swissYear(now)) {
      const stored = readKursliste(deps.db, year);
      const report = buildTaxReport(deps.db, year, now, stored);
      const hasCoins = report.kursliste.matched.length + report.kursliste.missing.length > 0 || report.providers.some((item) => item.id !== TRANSIT_SOURCE_ID && item.totals.entryCount > 0);
      if (hasCoins) {
        files.push({ name: names.pdf, time: now, data: async () => Buffer.from(await renderTaxPdf(report, readTaxPerson(deps.db))) });
        files.push({ name: names.csv, time: now, data: () => Buffer.from(taxCsv(report), 'utf8') });
      }
      const bank = buildBankList(deps.db, year, now, stored);
      if (bank.securities.length + bank.accounts.length > 0) files.push({ name: names.bank, time: now, data: () => Buffer.from(bankCsv(bank), 'utf8') });
    }
    if (files.length === 0) throw new RequestError(404, `Für ${year} gibt es noch nichts`);
    reply.header('content-type', 'application/zip').header('content-disposition', `attachment; filename="${names.all}"`);
    return reply.send(Readable.from(zipOf(files), { objectMode: false })) as never;
  });
};

/** For programs that do not know the UTF-8 form of a file name. */
const asciiOf = (name: string) => name.normalize('NFKD').replace(/[^\x20-\x7e]/g, '').replace(/["\\%]/g, '');

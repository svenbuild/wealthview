// Writes the Steuerauszug and the CSV of the demo data (tax year 2025) to artifacts/tax-export/, for looking at the
// layout. The taxpayer is made up; `--blank` leaves the details empty (blank lines to fill in by hand).
//   npx tsx server/src/tax/writeDemoPdf.ts [--blank]
import { mkdirSync, writeFileSync } from 'node:fs';
import { taxFileNames, type TaxPerson } from '@wealthview/shared';
import { DEMO_NOW } from '../config';
import { openDatabase, runMigrations } from '../db/db';
import { seedDemo } from '../demo/seed';
import { recomputeAll } from '../sync/recompute';
import { taxCsv } from './csv';
import { readKursliste } from './kursliste';
import { renderTaxPdf } from './pdf';
import { EMPTY_PERSON } from './person';
import { buildTaxReport } from './report';

const DEMO_PERSON: TaxPerson = { lastName: 'Muster', firstName: 'Hans', address: 'Musterstrasse 1', postcodeCity: '8000 Zürich', taxId: '756.0000.0000.02' };

const blank = process.argv.includes('--blank');
const db = openDatabase(':memory:');
runMigrations(db);
await seedDemo(db);
recomputeAll(db, DEMO_NOW.slice(0, 10));
const report = buildTaxReport(db, 2025, new Date(DEMO_NOW), readKursliste(db, 2025));
const pdf = await renderTaxPdf(report, blank ? EMPTY_PERSON : DEMO_PERSON);
const folder = new URL('../../../artifacts/tax-export/', import.meta.url);
mkdirSync(folder, { recursive: true });
const names = taxFileNames(2025);
const pdfName = blank ? names.pdf.replace('.pdf', '_leer.pdf') : names.pdf;
writeFileSync(new URL(pdfName, folder), pdf);
writeFileSync(new URL(names.csv, folder), taxCsv(report));
console.log(`${pdfName}: ${pdf.length} bytes, wealth ${report.totals.wealthChf.toFixed(2)}, income ${report.totals.incomeChf.toFixed(2)}, entries ${report.totals.entryCount}`);

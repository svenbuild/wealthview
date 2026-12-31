// Small made-up papers for the taxes of the demo: one page of text each, written as a PDF by hand.

/** Latin letters as the standard font has them; brackets and the backslash stand for themselves only after one. */
const escaped = (text: string) => text.replace(/[\\()]/g, '\\$&');

function pdfOf(lines: string[]): Buffer {
  const text = lines.map((line, index) => `/F1 ${index === 0 ? 18 : 11} Tf 72 ${770 - index * 24 - (index > 0 ? 20 : 0)} Td (${escaped(line)}) Tj`).map((line) => `BT ${line} ET`).join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(text, 'latin1')} >>\nstream\n${text}\nendstream`,
  ];
  let file = '%PDF-1.4\n';
  const places = objects.map((object, index) => {
    const at = file.length;
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const table = places.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${table}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${file.length}\n%%EOF\n`;
  return Buffer.from(file, 'latin1');
}

const MADE_UP = 'Erfundene Unterlage der Demo von WealthView.';

export interface Paper {
  year: number;
  kind: 'salary' | 'health' | 'other';
  name: string;
  addedAt: string;
  data: Buffer;
}

export const PAPERS: Paper[] = [
  { year: 2025, kind: 'salary', name: 'Lohnausweis Bergstadt Technik', addedAt: '2026-01-24T09:10:00.000Z', data: pdfOf(['Lohnausweis 2025', 'Bergstadt Technik AG', 'Anna Muster, Seeweg 7, 3999 Seedorf', 'Nettolohn CHF 104\'650.00', MADE_UP]) },
  { year: 2025, kind: 'health', name: 'Krankenkasse Alpina', addedAt: '2026-01-28T18:32:00.000Z', data: pdfOf(['Steuerbescheinigung 2025', 'Krankenkasse Alpina', 'Prämien CHF 4\'702.20, selbst bezahlte Kosten CHF 318.40', MADE_UP]) },
  { year: 2025, kind: 'other', name: 'Weiterbildung Projektleitung', addedAt: '2026-02-03T20:05:00.000Z', data: pdfOf(['Rechnung Weiterbildung', 'Schule am Markt, Kurs Projektleitung', 'CHF 1\'450.00, bezahlt am 14.08.2025', MADE_UP]) },
  { year: 2025, kind: 'other', name: 'Spende Bergrettung', addedAt: '2026-02-03T20:07:00.000Z', data: pdfOf(['Spendenbestätigung 2025', 'Verein Bergrettung Rotspitz', 'CHF 200.00', MADE_UP]) },
  { year: 2024, kind: 'salary', name: 'Lohnausweis Bergstadt Technik', addedAt: '2025-01-27T19:20:00.000Z', data: pdfOf(['Lohnausweis 2024', 'Bergstadt Technik AG', 'Nettolohn CHF 102\'180.00', MADE_UP]) },
  { year: 2024, kind: 'health', name: 'Krankenkasse Alpina', addedAt: '2025-01-30T07:45:00.000Z', data: pdfOf(['Steuerbescheinigung 2024', 'Krankenkasse Alpina', 'Prämien CHF 4\'468.80', MADE_UP]) },
];

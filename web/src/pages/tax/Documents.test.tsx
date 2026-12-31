import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { TaxDocument } from '@wealthview/shared';
import { callsOf, renderApp, stubApi, taxStatus, type ApiCall } from '../../components/testing';

const PAPER: TaxDocument = { id: 'p1', kind: 'health', name: 'Police', type: 'pdf', size: 240_000, addedAt: '2026-10-20T08:00:00.000Z', fileName: 'Krankenkasse_2027.pdf' };
const papers = () => within(screen.getByRole('heading', { name: /^Unterlagen/ }).closest('section')!);
const incomplete = { year: 2027, years: [2027, 2026, 2025], complete: false, bank: { securities: [], accounts: [], reload: false } };

async function opened(documents: TaxDocument[], answer: (call: ApiCall) => unknown = () => undefined) {
  const calls = stubApi((call) => (call.name === 'taxStatus' ? taxStatus(incomplete) : call.name === 'taxDocuments' ? { year: 2027, documents } : answer(call)));
  await renderApp('/tax?year=2027');
  await papers().findByText('Krankenkasse');
  return calls;
}
afterEach(() => delete (window as { androidBridge?: unknown }).androidBridge);

describe('the papers of a tax year', () => {
  it('says what is missing, also in a year that is not over, and stores a file as soon as it is picked', async () => {
    const calls = await opened([], (call) => (call.name === 'addTaxDocument' ? { year: 2027, documents: [PAPER] } : undefined));
    expect(papers().getAllByText('fehlt noch')).toHaveLength(2);
    expect(papers().queryByText('Alles herunterladen')).toBeNull();
    fireEvent.change(papers().getByLabelText('Krankenkasse: Datei wählen'), { target: { files: [new File(['%PDF-'], 'Police.pdf')] } });
    expect(await papers().findByRole('link', { name: 'Police' })).toBeTruthy();
    expect(callsOf(calls, 'addTaxDocument')[0]).toMatchObject({ path: '/api/tax/2027/documents', body: { kind: 'health', name: 'Police', data: btoa('%PDF-') } });
    expect(papers().getAllByText('fehlt noch')).toHaveLength(1);
    expect(papers().getByRole('link', { name: 'Alles herunterladen' }).getAttribute('href')).toBe('/api/tax/2027/all.zip');
  });

  it('takes dropped files and photos, and says what is wrong with one', async () => {
    const calls = await opened([], () => Response.json({ error: 'bad_request', message: 'Nur PDF und Fotos (JPG, PNG, HEIC) gehen hier' }, { status: 400 }));
    fireEvent.drop(papers().getByText('Lohnausweis').closest('.paper-row')!, { dataTransfer: { files: [new File(['x'], 'notes.txt')] } });
    expect(await papers().findByText('notes.txt: Nur PDF und Fotos (JPG, PNG, HEIC) gehen hier')).toBeTruthy();
    fireEvent.change(papers().getByLabelText('Weitere Unterlagen: Foto machen'), { target: { files: [new File(['x'], 'JPEG_1.jpg')] } });
    await waitFor(() => expect(callsOf(calls, 'addTaxDocument')).toHaveLength(2));
    expect(callsOf(calls, 'addTaxDocument').map((call) => call.body)).toMatchObject([{ kind: 'salary', name: 'notes' }, { kind: 'other', name: expect.stringMatching(/^Foto /) as string }]);
  });

  it('takes the others when one of several cannot be taken', async () => {
    const calls = await opened([], (call) => (call.name !== 'addTaxDocument' ? undefined : (call.body as { name: string }).name === 'b' ? Response.json({ error: 'bad_request', message: 'Nur PDF' }, { status: 400 }) : { year: 2027, documents: [PAPER] }));
    fireEvent.change(papers().getByLabelText('Krankenkasse: Datei wählen'), { target: { files: ['a.pdf', 'b.doc', 'c.pdf'].map((name) => new File(['x'], name)) } });
    expect(await papers().findByText('b.doc: Nur PDF')).toBeTruthy();
    expect(callsOf(calls, 'addTaxDocument').map((call) => (call.body as { name: string }).name)).toEqual(['a', 'b', 'c']);
  });

  it('opens a file in the browser, and downloads it in the Android app', async () => {
    await opened([PAPER]);
    expect(papers().getByRole('link', { name: 'Police' }).getAttribute('href')).toBe('/api/tax/documents/p1/file');
    expect(papers().getByRole('link', { name: 'Police herunterladen' }).getAttribute('href')).toBe('/api/tax/documents/p1/file?download=1');
  });

  it('changes the name and the year, and deletes only after asking', async () => {
    const calls = await opened([PAPER], (call) => (call.method === 'GET' ? undefined : { year: 2027, documents: [] }));
    fireEvent.click(papers().getByRole('button', { name: 'Police ändern' }));
    const sheet = () => within(screen.getByRole('dialog'));
    fireEvent.click(sheet().getByRole('button', { name: 'Löschen' }));
    expect(callsOf(calls, 'deleteTaxDocument')).toHaveLength(0);
    fireEvent.click(sheet().getByRole('button', { name: 'Behalten' }));
    fireEvent.change(sheet().getByLabelText('Name'), { target: { value: 'Prämien' } });
    fireEvent.change(sheet().getByLabelText('Steuerjahr'), { target: { value: '2026' } });
    fireEvent.click(sheet().getByRole('button', { name: 'Speichern' }));
    await waitFor(() => expect(callsOf(calls, 'updateTaxDocument')[0]).toMatchObject({ path: '/api/tax/documents/p1', body: { name: 'Prämien', year: 2026 } }));
    await waitFor(() => expect(papers().getAllByText('fehlt noch')).toHaveLength(2));
  });
});

// The user's own notes on bookings: they stay whatever happens to the booking, and nobody else reads them. Invented data.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import type { OperationsResponse, PlanFeedResponse, PlanMessagesResponse, PlanResponse, TransactionsResponse } from '@wealthview/shared';
import { raiffeisenConnector } from '../../connectors/raiffeisen/index';
import { CONFIG, csvOf, IBANS, mailOf, NAMES, type Line } from '../../connectors/raiffeisen/testing';
import { revolutConnector } from '../../connectors/revolut/index';
import { deleteSource, insertSource } from '../../db/repo/sources';
import { listNotes } from '../../db/repo/notes';
import { addPrices, addSource, setup } from '../../sync/testing';
import { createTestServer } from '../../testServer';

const folder = mkdtempSync(join(tmpdir(), 'wv-notes-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const LINES: Line[] = [
  { day: '2026-02-24', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 },
  { day: '2026-02-26', text: 'Zahlung TWINT ??, ANNA,+41790000000', amount: -240 },
];
async function notesServer() {
  const parts = setup({ connectors: { raiffeisen: raiffeisenConnector, revolut: revolutConnector } });
  Object.assign(parts.config, { bankMailDir: folder });
  const server = { ...parts, ...(await createTestServer(parts)) };
  const add = (kind: 'raiffeisen' | 'revolut', id = kind as string) => insertSource(server.db, { id, kind, name: kind, config: kind === 'raiffeisen' ? CONFIG : { appId: 'a' }, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: '2026-01-01T00:00:00.000Z' });
  const upload = async (source: string, data: Uint8Array | string) => {
    const response = await server.inject({ method: 'POST', url: `/api/sources/${source}/import`, payload: { name: 'a', data: Buffer.from(data).toString('base64') } });
    if (response.statusCode !== 200) throw new Error(response.body);
    await server.sync.idle();
  };
  const rows = async (query = '') => ((await server.inject({ url: `/api/transactions?limit=200${query}` })).json() as TransactionsResponse).rows;
  const note = (entryId: string, text: unknown) => server.inject({ method: 'PUT', url: `/api/entries/${encodeURIComponent(entryId)}/note`, payload: { note: text } });
  const noted = async () => (await rows()).filter((row) => row.userNote).map((row) => [row.amount, row.userNote]);
  return { ...server, add, upload, rows, note, noted };
}

describe('a note on a booking', () => {
  it('keeps a note changed on another device and accepts a retry after a lost reply', async () => {
    const server = await notesServer();
    server.add('raiffeisen');
    await server.upload('raiffeisen', csvOf(IBANS.private, 100, LINES));
    const { entryId } = (await server.rows())[0]!;
    const save = async (previous: string, note: string) => (await server.inject({ method: 'PUT', url: `/api/entries/${entryId}/note`, payload: { previous, note } })).statusCode;
    expect(await save('', 'First')).toBe(200);
    expect(await save('', 'First')).toBe(200);
    expect(await save('', 'Second')).toBe(409);
    expect(await save('First', 'Second')).toBe(200);
    expect(await save('First', '')).toBe(409);
    expect(await server.noted()).toEqual([['-240', 'Second']]);
    await server.app.close();
  });

  it('is stored for this one alone, found, exported and deleted, and no number is computed again', async () => {
    const server = await notesServer();
    server.add('raiffeisen');
    await server.upload('raiffeisen', csvOf(IBANS.private, 100, [...LINES, { ...LINES[1]!, day: '2026-02-27' }]));
    const first = (await server.rows()).find((row) => row.time.startsWith('2026-02-26'))!;
    expect(first.party).toEqual({ name: 'Anna', key: 'Anna ??', by: 'twint' });
    const recompute = vi.spyOn(server.sync, 'recompute');
    expect((await server.note(first.entryId, '  Geschenk\n für Beat ')).statusCode).toBe(200);
    expect(await server.noted()).toEqual([['-240', 'Geschenk für Beat']]);
    expect((await server.rows('&q=geschenk')).map((row) => row.entryId)).toEqual([first.entryId]);
    const { operations } = (await server.inject({ url: '/api/operations?q=GESCHENK' })).json() as OperationsResponse;
    expect(operations).toHaveLength(1);
    const [head, ...lines] = (await server.inject({ url: '/api/transactions/export.csv' })).body.trim().split('\n');
    expect(head!.endsWith(',my_note')).toBe(true);
    expect(lines.filter((line) => line.endsWith(',Geschenk für Beat'))).toHaveLength(1);
    // A spreadsheet must not run it.
    await server.note(first.entryId, '=1+1');
    expect((await server.inject({ url: '/api/transactions/export.csv' })).body).toContain(",'=1+1\n");
    for (const wrong of ['x'.repeat(201), 5, null]) expect((await server.note(first.entryId, wrong)).statusCode).toBe(400);
    expect((await server.note('nothing', 'x')).statusCode).toBe(404);
    await server.note(first.entryId, ' ');
    expect(await server.noted()).toEqual([]);
    expect(recompute).not.toHaveBeenCalled();
    await server.app.close();
  });

  it('stays when a booking of a mail comes again with the file, and with every sync', async () => {
    const server = await notesServer();
    server.add('raiffeisen');
    await server.upload('raiffeisen', csvOf(IBANS.private, 100, LINES));
    writeFileSync(join(folder, 'a.json'), JSON.stringify(mailOf({ account: NAMES.private, day: '28.02.2026', time: '08:00', amount: '20.00', balance: "3'840.00", text: 'Zahlung TWINT BEISPIEL, BEAT', out: true })));
    await server.sync.syncNow('raiffeisen');
    await server.sync.idle();
    expect(server.db.prepare('SELECT last_error FROM sync_state').pluck().all()).toEqual([null]);
    const mail = (await server.rows()).find((row) => row.amount === '-20')!;
    await server.note(mail.entryId, 'Pizza');
    await server.sync.syncNow('raiffeisen');
    await server.sync.idle();
    expect(await server.noted()).toEqual([['-20', 'Pizza']]);
    // The file names more of it, and another booking of that day before it: other text, other balance.
    await server.upload('raiffeisen', csvOf(IBANS.private, 100, [...LINES, { day: '2026-02-28', text: 'Einkauf Muster', amount: -5 }, { day: '2026-02-28', text: 'Zahlung TWINT BEISPIEL, BEAT,+41791111111', amount: -20 }]));
    expect((await server.rows()).filter((row) => row.amount === '-20')).toHaveLength(1);
    expect((await server.rows()).find((row) => row.amount === '-20')!.note).toContain('+4179');
    expect(await server.noted()).toEqual([['-20', 'Pizza']]);
    await server.app.close();
  });

  it('stays at Revolut when the bookings of the last days are read again, the pending ones booked by then', async () => {
    const server = await notesServer();
    server.add('revolut');
    const booking = (second: number, amount: string, status = 'BOOK') => ({
      entry_reference: `${(Date.parse('2026-02-20T10:00:00Z') / 1000 + second).toString(16)}-0000-4000-8000-000000000001`, transaction_amount: { currency: 'CHF', amount }, credit_debit_indicator: 'DBIT', status,
      booking_date: '2026-02-20', value_date: null, transaction_date: null, remittance_information: ['Muster Shop'], bank_transaction_code: { code: 'CARD_PAYMENT' },
    });
    const file = (transactions: object[]) => JSON.stringify({ account: { uid: 'u', identification_hash: 'h', name: 'Anna Muster', currency: 'CHF' }, balances: { balances: [{ balance_amount: { currency: 'CHF', amount: '10' } }] }, transactions });
    await server.upload('revolut', file([booking(1, '12'), booking(2, '34', 'PDNG')]));
    // A pending one is no booking yet: there is nothing to write on before it is booked.
    expect((await server.rows()).map((row) => row.amount)).toEqual(['-12']);
    await server.note((await server.rows())[0]!.entryId, 'Buch');
    await server.upload('revolut', file([booking(1, '12'), booking(2, '34')]));
    await server.note((await server.rows()).find((row) => row.amount === '-34')!.entryId, 'Schuhe');
    await server.upload('revolut', file([booking(1, '12'), booking(2, '34')]));
    expect((await server.noted()).sort()).toEqual([['-12', 'Buch'], ['-34', 'Schuhe']]);
    await server.app.close();
  });

  it('is there again when a source was removed and added anew', async () => {
    const server = await notesServer();
    server.add('raiffeisen');
    await server.upload('raiffeisen', csvOf(IBANS.private, 100, LINES));
    await server.note((await server.rows()).find((row) => row.amount === '-240')!.entryId, 'Geschenk');
    deleteSource(server.db, 'raiffeisen');
    expect(listNotes(server.db).size).toBe(0);
    server.add('raiffeisen', 'again');
    await server.upload('again', csvOf(IBANS.private, 100, LINES));
    expect(await server.noted()).toEqual([['-240', 'Geschenk']]);
    await server.app.close();
  });

  it('is one for a whole purchase, and stays on an entry made by hand when that is changed', async () => {
    const server = await notesServer();
    addPrices(server.db);
    await server.sync.syncNow(addSource(server, 'kraken'));
    await server.sync.idle();
    const whole = async () => ((await server.inject({ url: '/api/operations' })).json() as OperationsResponse).operations.find((operation) => operation.rows.length > 2)!.rows;
    const parts = await whole();
    await server.note(parts[0]!.entryId, 'First coins');
    expect((await whole()).map((row) => row.userNote)).toEqual(parts.map(() => 'First coins'));
    await server.note(parts[1]!.entryId, 'My first coins');
    expect(new Set((await whole()).map((row) => row.userNote))).toEqual(new Set(['My first coins']));
    await server.note(parts[2]!.entryId, '');
    expect(listNotes(server.db).size).toBe(0);

    const manual = { localTime: '2026-03-01T10:00', kind: 'income', account: { newName: 'Paper' }, asset: { id: 'BTC' }, quantity: '0.01', chfValue: null, note: null };
    const { id } = (await server.inject({ method: 'POST', url: '/api/manual', payload: manual })).json() as { id: string };
    await server.note((await server.rows()).find((row) => row.origin === 'manual')!.entryId, 'Won it');
    const changed = await server.inject({ method: 'PUT', url: `/api/manual/${id}`, payload: { ...manual, account: { newName: 'Other paper' }, quantity: '0.02' } });
    expect(changed.statusCode).toBe(200);
    expect(await server.noted()).toEqual([['0.02', 'Won it']]);
    await server.app.close();
  });

  it('stands on Plan, but in no message and not in the feed', async () => {
    const server = await notesServer();
    writeFileSync(join(folder, 'key'), 'k'.repeat(40));
    Object.assign(server.config, { planFeedKeyFile: join(folder, 'key') });
    server.add('raiffeisen');
    await server.upload('raiffeisen', csvOf(IBANS.private, 5000, [{ day: '2026-01-23', text: 'Gutschrift Muster AG Musterstrasse 1 Lohn/Gehalt', amount: 4000 }, { day: '2026-01-28', text: 'Einkauf Muster Fitness 28.01.2026, 10:00, Visa', amount: -3000 }, ...LINES]));
    for (const row of await server.rows()) await server.note(row.entryId, `geheim ${row.amount}`);
    const plan = (await server.inject({ url: '/api/plan' })).json() as PlanResponse;
    expect(plan.overview.paid.flatMap((part) => part.entries)).toMatchObject([{ name: 'Anna', amount: -240, note: 'geheim -240' }]);
    expect(plan.reports[0]!.reason).toMatchObject({ name: 'Muster Fitness', note: 'geheim -3000' });
    const messages = (await server.inject({ url: '/api/plan/messages' })).json() as PlanMessagesResponse;
    const feed = await server.inject({ url: '/api/feed/plan', headers: { authorization: `Bearer ${'k'.repeat(40)}` } });
    expect((feed.json() as PlanFeedResponse).salary.last).not.toBeNull();
    const stored = server.db.prepare('SELECT content_json FROM plan_message').pluck().all();
    const shops = await server.inject({ url: '/api/plan/shops' });
    for (const text of [JSON.stringify(messages), feed.body, JSON.stringify(stored), shops.body]) expect(text).not.toContain('geheim');
    await server.app.close();
  });
});

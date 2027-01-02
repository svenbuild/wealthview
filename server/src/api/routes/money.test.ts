// Money at the banks: every franc that left is spent or invested, once. Invented data.
import { beforeAll, describe, expect, it } from 'vitest';
import { pairHint, type MoneyResponse, type OperationsResponse, type OverviewResponse, type SpendingCategoriesResponse, type TransactionsResponse } from '@wealthview/shared';
import { upsertAccount } from '../../db/repo/accounts';
import { insertMissingAssets } from '../../db/repo/assets';
import { upsertEntries } from '../../db/repo/entries';
import { addSource, rawEntry, setup } from '../../sync/testing';
import { createTestServer } from '../../testServer';

describe('/api/money', () => {
  let get: <T>(url: string) => Promise<T>;
  let send: (method: 'PUT' | 'POST' | 'DELETE', url: string, payload?: object) => Promise<{ statusCode: number; json(): unknown }>;
  beforeAll(async () => {
    const parts = setup({ now: '2026-03-31T12:00:00.000Z' });
    const server = await createTestServer(parts);
    addSource(parts, 'raiffeisen');
    insertMissingAssets(parts.db, [{ id: 'ISIN:CH0012345672', symbol: 'Muster Fonds', name: 'Muster Fonds', kind: 'fund', decimals: 3 }]);
    const account = (externalId: string) => upsertAccount(parts.db, 'src-raiffeisen', { externalId, name: externalId, type: 'bank', chain: null, historyComplete: true }).id;
    const booking = (id: string, day: string, amount: string, note: string) => ({ ...rawEntry('a', id, `2026-${day}T00:00:00Z`, amount.startsWith('-') ? 'withdrawal' : 'deposit', 'CHF', amount), note });
    upsertEntries(parts.db, account('a'), [
      booking('wage', '02-25', '2000', 'Gutschrift MUSTER AG Musterstrasse 1 1234 Musterdorf Lohn/Gehalt CHF 2000.00'),
      booking('coop', '02-26', '-50', 'Einkauf TWINT COOP-1234 MUSTERDORF CHF 50.00'),
      booking('coop2', '03-02', '-30', 'Einkauf TWINT COOP-1234 MUSTERDORF CHF 30.00'),
      booking('back', '03-03', '10', 'Rückerstattung Einkauf Digitec 03.03.2026, 10:00'),
      booking('digitec', '03-01', '-100', 'Online Einkauf Digitec 01.03.2026, 10:00'),
      booking('kraken', '03-04', '-40', 'Belastung, KRAKEN 04.03.2026, 10:00'),
      { ...booking('move', '03-05', '-300', 'Übertrag auf Sparkonto CH00 0000 0000 0000 0000 0'), pair: '::b' },
      booking('shared', '03-06', '-20', 'Einkauf Restaurant Muster 06.03.2026, 10:00'),
      { ...rawEntry('a', 'half', '2026-03-06T00:00:00Z', 'adjustment', 'CHF', '10'), groupId: 'shared' },
      { ...rawEntry('a', 'fund', '2026-03-07T00:00:00Z', 'trade', 'CHF', '-99'), groupId: 'fund' },
      { ...rawEntry('a', 'fund:fund', '2026-03-07T00:00:00Z', 'trade', 'ISIN:CH0012345672', '1'), groupId: 'fund' },
      { ...rawEntry('a', 'fund:fee', '2026-03-07T00:00:00Z', 'fee', 'CHF', '-1'), groupId: 'fund' },
      rawEntry('a', 'interest', '2026-03-08T00:00:00Z', 'income', 'CHF', '3'),
    ]);
    upsertEntries(parts.db, account('b'), [{ ...booking('moved', '03-05', '300', 'Übertrag von Privatkonto'), accountExternalId: 'b' }]);
    addSource(parts, 'revolut');
    const shared = upsertAccount(parts.db, 'src-revolut', { externalId: 'j', name: 'Shared', type: 'bank', chain: null, historyComplete: true }).id;
    upsertEntries(parts.db, account('a'), [{ ...booking('joint', '01-10', '-100', 'Belastung, Revolut 10.01.2026, 10:00'), pair: pairHint('revolut') }, booking('start', '01-05', '100', 'Gutschrift Anna Muster CHF 100.00')]);
    upsertEntries(parts.db, shared, [
      { ...rawEntry('j', 'top', '2026-01-10T00:00:00Z', 'deposit', 'CHF', '100'), pair: pairHint(null), note: 'Top-Up by *1234' },
      { ...rawEntry('j', 'top:half', '2026-01-10T00:00:00Z', 'adjustment', 'CHF', '-50'), groupId: 'top' },
    ]);
    await parts.sync.recompute();
    get = async <T>(url: string) => (await server.inject({ url })).json() as T;
    send = (method, url, payload = {}) => server.inject({ method, url, payload });
  });
  const money = (query = '') => get<MoneyResponse>(`/api/money?currency=CHF${query}`);
  const spent = ({ spending }: MoneyResponse) => Object.fromEntries(spending.map((row) => [`${row.month} ${row.category}`, row.value]));

  it('counts every booking once, a shared one to the half, what came back off, and no move between own accounts', async () => {
    const data = await money();
    expect(data.tiles.in).toBeCloseTo(2100, 6);
    expect(spent(data)).toEqual({ '2026-01 people': 50, '2026-02 food': 50, '2026-03 food': 40, '2026-03 shopping': 90 });
    expect(data.tiles.out).toBeCloseTo(230, 6);
    expect(data.tiles.invested).toBeCloseTo(140, 6);
    // Together they are what the accounts hold now.
    const { in: income, out, invested, returned, interest, fees } = data.tiles;
    expect(interest).toBeCloseTo(3, 6);
    expect(income + returned + interest - out - invested - fees).toBeCloseTo((await get<OverviewResponse>('/api/overview?currency=CHF&group=bank')).tiles.netWorth, 6);
    expect(data.monthly.map((row) => [row.month, row.in, row.out])).toEqual([['2026-01', 100, 50], ['2026-02', 2000, 50], ['2026-03', 0, 130]]);
  });

  it('is the same in "All" and in "Bank", and follows the range', async () => {
    expect((await money('&group=bank')).tiles).toEqual((await money()).tiles);
    expect(spent(await money('&range=custom&from=2026-03-01&to=2026-03-02'))).toEqual({ '2026-03 food': 30, '2026-03 shopping': 100 });
  });

  it('takes the category the user picks for a shop, for all its bookings, and gives it back', async () => {
    const rows = async (query: string) => (await get<OperationsResponse>(`/api/operations?currency=CHF${query}`)).total;
    const { rows: found } = await get<TransactionsResponse>('/api/transactions?q=COOP');
    expect(found.map((row) => row.category)).toEqual(['food', 'food']);
    const added = await send('POST', '/api/categories', { name: ' Groceries ' });
    const { id, categories } = added.json() as SpendingCategoriesResponse & { id: string };
    expect(categories.slice(-2)).toEqual([{ id, name: 'Groceries', own: true }, { id: 'other', name: 'Other', own: false }]);
    expect((await send('PUT', `/api/entries/${found[0]!.entryId}/category`, { category: id })).statusCode).toBe(200);
    expect(spent(await money())).toEqual({ '2026-01 people': 50, [`2026-02 ${id}`]: 50, [`2026-03 ${id}`]: 30, '2026-03 food': 10, '2026-03 shopping': 90 });
    // Fees, interest and moves are in no category.
    expect(await rows('&category=other')).toBe(0);
    expect(await rows('&category=people')).toBe(1);
    // The exchange and the fund.
    expect(await rows('&category=invested')).toBe(2);
    expect([await rows(`&category=${id}`), await rows('&category=food')]).toEqual([2, 1]);
    // Without the category its shops go back to the rules.
    await send('DELETE', `/api/categories/${id}`);
    expect(spent(await money())).toMatchObject({ '2026-02 food': 50 });
  });

  it('renames the fixed categories but keeps them', async () => {
    const names = async () => (await get<SpendingCategoriesResponse>('/api/categories')).categories.map((item) => item.name);
    expect((await send('PUT', '/api/categories/food', { name: 'Eating' })).statusCode).toBe(200);
    expect((await names())[0]).toBe('Eating');
    expect((await send('DELETE', '/api/categories/food')).statusCode).toBe(400);
    expect((await send('POST', '/api/categories', { name: 'eating' })).statusCode).toBe(400);
    expect((await send('PUT', '/api/categories/nothing', { name: 'x' })).statusCode).toBe(404);
  });
});

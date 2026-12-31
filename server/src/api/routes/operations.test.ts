// The list of operations: whole ones, filtered by any of their entries, in every view. Invented data.
import { beforeAll, describe, expect, it } from 'vitest';
import { pairHint, type OperationsResponse } from '@wealthview/shared';
import { upsertAccount } from '../../db/repo/accounts';
import { insertMissingAssets } from '../../db/repo/assets';
import { upsertEntries } from '../../db/repo/entries';
import { addSource, rawEntry, setup } from '../../sync/testing';
import { createTestServer } from '../../testServer';

describe('/api/operations', () => {
  let get: (query?: string) => Promise<OperationsResponse>;
  beforeAll(async () => {
    const parts = setup({ now: '2026-03-10T12:00:00.000Z' });
    const server = await createTestServer(parts);
    addSource(parts, 'raiffeisen');
    addSource(parts, 'kraken');
    insertMissingAssets(parts.db, [{ id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 }]);
    const bank = upsertAccount(parts.db, 'src-raiffeisen', { externalId: 'a', name: 'Bank', type: 'bank', chain: null, historyComplete: true }).id;
    const spot = upsertAccount(parts.db, 'src-kraken', { externalId: 'spot', name: 'Kraken', type: 'exchange', chain: null, historyComplete: true }).id;
    upsertEntries(parts.db, bank, [
      { ...rawEntry('a', 'pay', '2026-03-02T00:00:00Z', 'withdrawal', 'CHF', '-60'), note: 'Online Einkauf KRAKEN 02.03.2026, 11:20, Visa Debit-Nr. 1', pair: pairHint('kraken') },
      { ...rawEntry('a', 'twint', '2026-03-03T00:00:00Z', 'withdrawal', 'CHF', '-12.5'), note: 'Einkauf TWINT MUSTERBAR CHF 12.50' },
      rawEntry('a', 'check', '2026-03-04T00:00:00Z', 'withdrawal', 'CHF', '0'),
    ]);
    const group = (id: string, time: string, legs: [Parameters<typeof rawEntry>[3], string, string][]) => legs.map(([kind, asset, amount], index) => ({ ...rawEntry('spot', `${id}${index}`, time, kind, asset, amount), groupId: id }));
    upsertEntries(parts.db, spot, [
      ...group('d', '2026-03-02T10:20:32Z', [['deposit', 'CHF', '60'], ['fee', 'CHF', '-2.5']]),
      ...group('t', '2026-03-02T10:20:33Z', [['trade', 'CHF', '-57.5'], ['trade', 'BTC', '0.001']]),
    ]);
    await parts.sync.recompute();
    get = async (query = '') => (await server.inject({ url: `/api/operations?currency=CHF${query}` })).json() as OperationsResponse;
  });
  const sizes = ({ operations }: OperationsResponse) => operations.map((operation) => operation.rows.length);

  it('makes one of a purchase and its payment at the bank, and leaves out what is over 0.00', async () => {
    const all = await get();
    expect([all.total, sizes(all)]).toEqual([2, [1, 5]]);
    expect(all.operations[0]!.rows[0]!.party).toEqual({ name: 'Musterbar', by: 'twint' });
    expect(all.kinds).toEqual(['trade', 'fee', 'withdrawal', 'transfer_in', 'transfer_out']);
  });

  it('shows an operation whole when one of its entries fits the filter', async () => {
    expect(sizes(await get('&kind=fee'))).toEqual([5]);
    expect(sizes(await get('&asset=BTC'))).toEqual([5]);
    expect((await get('&kind=fee')).kinds).toContain('trade');
    expect(sizes(await get('&q=MUSTERBAR'))).toEqual([1]);
  });

  it('counts pages in operations', async () => {
    const page = await get('&offset=1&limit=1');
    expect([page.total, page.offset, sizes(page)]).toEqual([2, 1, [5]]);
  });

  it('shows in a view only the entries of the view', async () => {
    expect(sizes(await get('&group=bank'))).toEqual([1, 1]);
    expect(sizes(await get('&group=crypto'))).toEqual([4]);
  });
});

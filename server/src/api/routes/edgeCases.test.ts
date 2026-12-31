// Route edge cases found in review: liquidated portfolios, missing prices and incomplete days, trade valuation order,
// ranges, performers, secret redaction in every answer, re-entering API keys, links of ignored entries.
import type { AssetsResponse, Connector, OverviewResponse, SourceResponse, SourcesResponse, TransactionsResponse } from '@wealthview/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { insertMissingAssets } from '../../db/repo/assets';
import { listEntries } from '../../db/repo/entries';
import { upsertDailyPrices, upsertLatestPrices } from '../../db/repo/prices';
import { getSource } from '../../db/repo/sources';
import { generateMasterKey, openSecrets, sealSecrets } from '../../secrets/index';
import { fakeInputs, fakeMeta } from '../../sync/fakeEngine';
import { addPrices, addSource, EXCHANGE_DATA, fakeConnector, rawEntry, testServer } from '../../sync/testing';
import { tradeVolume } from './testing';

vi.mock('../../engine/index', () => import('../../sync/fakeEngine'));

afterEach(() => {
  fakeInputs.length = 0;
  fakeMeta.value = {};
});

type Server = Awaited<ReturnType<typeof testServer>>;

/** A server with these entries of a source with the accounts "spot" and "earn", synced. */
async function serverWith(entries: ReturnType<typeof rawEntry>[]) {
  const accounts = [...EXCHANGE_DATA.accounts, { externalId: 'earn', name: 'Earn', type: 'exchange' as const, chain: null, historyComplete: true }];
  const data = { accounts, balances: [], entries, assets: EXCHANGE_DATA.assets };
  const server = await testServer({ connectors: { kraken: fakeConnector('kraken', data) } });
  await server.sync.syncNow(addSource(server, 'kraken'));
  await server.sync.idle();
  return server;
}

/** The entry id of an external id. */
const entryIds = (server: Server) => (externalId: string) => listEntries(server.db, { text: externalId }).rows.find((row) => row.externalId === externalId)!.id;

/** The time-weighted return of a range, by default of all time. */
const returnOf = async (server: Server, query = '') => ((await server.inject({ url: `/api/overview${query}` })).json() as OverviewResponse).tiles.changeRange.pct;

describe('edge cases', () => {
  it('show nothing held after everything was withdrawn', async () => {
    const server = await serverWith([
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100'),
      rawEntry('spot', 'w', '2026-03-03T10:00:00.000Z', 'withdrawal', 'CHF', '-100'),
    ]);
    const overview = (await server.inject({ url: '/api/overview' })).json() as OverviewResponse;
    expect(overview.tiles.netWorth).toBe(0);
    expect(overview.chart.series[0]!.values).toEqual([100, 100, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(((await server.inject({ url: '/api/assets' })).json() as AssetsResponse).rows).toEqual([]);
  });

  it('keep returns available while a holding or flow has no price', async () => {
    const server = await serverWith([
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100'),
      rawEntry('spot', 'm', '2026-03-04T10:00:00.000Z', 'deposit', 'MOON', '5'),
    ]);
    // The unpriced holding counts as 0; the engine marks the days it distorts (none here, the fake engine marks none).
    expect(await returnOf(server)).toBe(0);
    // A hidden asset (e.g. a spam token) does not block the returns.
    await server.inject({ method: 'PUT', url: '/api/settings/assets/MOON', payload: { hidden: true } });
    expect(await returnOf(server)).toBe(0);
  });

  it('value a crypto swap from the given side and refuse unknown or empty ranges', async () => {
    const server = await serverWith([
      rawEntry('spot', 'b', '2026-03-01T10:00:00.000Z', 'deposit', 'BTC', '0.03'),
      rawEntry('spot', 's-btc', '2026-03-02T10:00:00.000Z', 'trade', 'BTC', '-0.01', 's'),
      rawEntry('spot', 's-eth', '2026-03-02T10:00:00.000Z', 'trade', 'ETH', '0.2', 's'),
      // Mixed received side: CHF 100 plus 0.3 ETH (600) is valued as a whole, 700 (the given side is 500).
      rawEntry('spot', 'm-btc', '2026-03-02T11:00:00.000Z', 'trade', 'BTC', '-0.01', 'm'),
      rawEntry('spot', 'm-chf', '2026-03-02T11:00:00.000Z', 'trade', 'CHF', '100', 'm'),
      rawEntry('spot', 'm-eth', '2026-03-02T11:00:00.000Z', 'trade', 'ETH', '0.3', 'm'),
      // Refunded principal: 0.005 BTC given, 0.001 back, net 0.004 BTC (200) for 0.1 ETH (200).
      rawEntry('spot', 'r-btc', '2026-03-02T12:00:00.000Z', 'trade', 'BTC', '-0.005', 'r'),
      rawEntry('spot', 'r-back', '2026-03-02T12:00:00.000Z', 'trade', 'BTC', '0.001', 'r'),
      rawEntry('spot', 'r-eth', '2026-03-02T12:00:00.000Z', 'trade', 'ETH', '0.1', 'r'),
      // A fully refunded unpriced token nets to exactly 0 (no float residue): 0.001 BTC given (50) for 0.03 ETH (60).
      rawEntry('spot', 'f-1', '2026-03-02T13:00:00.000Z', 'trade', 'MOON', '-0.1', 'f'),
      rawEntry('spot', 'f-2', '2026-03-02T13:00:00.000Z', 'trade', 'MOON', '-0.2', 'f'),
      rawEntry('spot', 'f-3', '2026-03-02T13:00:00.000Z', 'trade', 'MOON', '0.3', 'f'),
      rawEntry('spot', 'f-btc', '2026-03-02T13:00:00.000Z', 'trade', 'BTC', '-0.001', 'f'),
      rawEntry('spot', 'f-eth', '2026-03-02T13:00:00.000Z', 'trade', 'ETH', '0.03', 'f'),
      // A trade whose legs fall on two days stays whole, counted on the day of its first leg (given 0.001 BTC = 51).
      rawEntry('spot', 'n-btc', '2026-03-03T23:59:00.000Z', 'trade', 'BTC', '-0.001', 'n'),
      rawEntry('spot', 'n-eth', '2026-03-04T00:01:00.000Z', 'trade', 'ETH', '0.02', 'n'),
    ]);
    addPrices(server.db);
    upsertDailyPrices(server.db, [{ assetId: 'ETH', day: '2026-03-02', chf: 2000, provider: 'test' }]);
    // Given: 0.01 BTC at 50 000 = 500; received: 0.2 ETH at 2 000 = 400.
    const volume = (day?: string) => tradeVolume(server.db, new Date(server.clock.now), day);
    expect(volume()).toBeCloseTo(500 + 700 + 200 + 50 + 51);
    expect(volume('2026-03-03')).toBeCloseTo(51);
    expect(volume('2026-03-04')).toBe(0);
    for (const query of ['range=constructor', 'range=custom&from=2020-01-01&to=2020-02-01']) {
      expect((await server.inject({ url: `/api/overview?${query}` })).statusCode, query).toBe(400);
    }
  });

  it('redact secrets from test answers, progress labels and refused config changes', async () => {
    const secret = 'PLAIN-secret-value-42';
    const base = fakeConnector('kraken', EXCHANGE_DATA);
    const leaky: Connector = {
      ...base,
      test: async (ctx) => ({ ok: false, message: `rejected ${ctx.secrets.apiKey}`, warnings: [`key ${ctx.secrets.apiKey}`] }),
      listAccounts: async (ctx) => {
        if (ctx.config.broken) throw new Error(`cannot use ${ctx.secrets.apiKey}`);
        return base.listAccounts(ctx);
      },
      async *fetchEntries(ctx, start) {
        for await (const page of base.fetchEntries!(ctx, start)) {
          yield { ...page, progress: { done: 1, label: `using ${ctx.secrets.apiKey}` } };
          // Pause so the test can read the progress while the sync runs.
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      },
    };
    const server = await testServer({ connectors: { kraken: leaky } });
    const created = await server.inject({ method: 'POST', url: '/api/sources', payload: { kind: 'kraken', name: 'K', config: {}, secrets: { apiKey: secret } } });
    const { source } = created.json() as SourceResponse;
    const tested = await server.inject({ method: 'POST', url: `/api/sources/${source.id}/test`, payload: {} });
    const refused = await server.inject({ method: 'PUT', url: `/api/sources/${source.id}`, payload: { config: { broken: true } } });
    expect(refused.statusCode).toBe(400);
    await server.sync.syncNow(source.id);
    await vi.waitFor(() => expect(server.sync.progress(source.id)).not.toBeNull(), { interval: 5 });
    const during = await server.inject({ url: '/api/sources' });
    await server.sync.idle();
    for (const response of [created, tested, refused, during]) expect(response.body).not.toContain(secret);
    expect(tested.json()).toEqual({ ok: false, message: 'rejected [redacted]', warnings: ['key [redacted]'] });
    expect((during.json() as SourcesResponse).sources[0]!.progress).toEqual({ done: 1, label: 'using [redacted]' });
  });

  it('let all API keys be entered again after the master key changed', async () => {
    const server = await testServer();
    const id = addSource(server, 'kraken', 'src-old');
    // Sealed with another key: the stored secrets can no longer be opened with the server key.
    server.db.prepare('UPDATE source SET secret_enc = ? WHERE id = ?').run(sealSecrets(generateMasterKey(), id, { apiKey: 'a', apiSecret: 'b' }), id);
    const update = (payload: object) => server.inject({ method: 'PUT', url: `/api/sources/${id}`, payload });
    expect((await update({ name: 'Renamed' })).statusCode).toBe(200);
    expect((await update({ secrets: { apiKey: 'new-api-key' } })).json()).toMatchObject({ error: 'bad_request', message: /enter all of them/ });
    expect((await update({ secrets: { apiKey: 'new-api-key', apiSecret: 'new-private-key' } })).statusCode).toBe(200);
    expect(openSecrets(server.masterKey!, id, getSource(server.db, id)!.secretEnc!)).toEqual({ apiKey: 'new-api-key', apiSecret: 'new-private-key' });
    // Values too short to be redacted reliably are refused.
    expect((await update({ secrets: { apiKey: 'abc' } })).statusCode).toBe(400);
  });

  it('drop a confirmed transfer from the engine input and the rows once one side is ignored', async () => {
    const entries = [
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'BTC', '1'),
      rawEntry('spot', 'out', '2026-03-02T10:00:00.000Z', 'withdrawal', 'BTC', '-0.5'),
      rawEntry('earn', 'in', '2026-03-02T11:00:00.000Z', 'deposit', 'BTC', '0.5'),
    ];
    const server = await serverWith(entries);
    const id = entryIds(server);
    await server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: id('out'), inEntryId: id('in'), state: 'confirmed' } });
    expect(fakeInputs.at(-1)!.userLinks).toHaveLength(1);
    await server.inject({ method: 'PUT', url: `/api/entries/${id('in')}/override`, payload: { kindOverride: null, chfValueOverride: null, ignored: true } });
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed')).toEqual([]);
    const rows = ((await server.inject({ url: '/api/transactions' })).json() as TransactionsResponse).rows;
    expect(rows.find((row) => row.entryId === id('out'))).toMatchObject({ kind: 'withdrawal', transfer: null });
    // A kind override to adjustment drops it too (the engine pairs withdrawals with deposits only), and such a pair
    // cannot be confirmed.
    await server.inject({ method: 'DELETE', url: `/api/entries/${id('in')}/override`, payload: {} });
    expect(fakeInputs.at(-1)!.userLinks).toHaveLength(1);
    await server.inject({ method: 'PUT', url: `/api/entries/${id('in')}/override`, payload: { kindOverride: 'adjustment', chfValueOverride: null, ignored: false } });
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed')).toEqual([]);
    const refused = await server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: id('out'), inEntryId: id('in'), state: 'confirmed' } });
    expect(refused.statusCode).toBe(400);
    // A later correction of the asset by the source (same entry id) makes the pair invalid too.
    await server.inject({ method: 'DELETE', url: `/api/entries/${id('in')}/override`, payload: {} });
    expect(fakeInputs.at(-1)!.userLinks).toHaveLength(1);
    server.db.prepare("UPDATE entry SET asset_id = 'CHF' WHERE id = ?").run(id('in'));
    await server.sync.recompute();
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed')).toEqual([]);
    // A corrected amount above the withdrawn one keeps the pair: the extra counts as a deposit.
    server.db.prepare("UPDATE entry SET asset_id = 'BTC', amount = '0.6' WHERE id = ?").run(id('in'));
    await server.sync.recompute();
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed')).toHaveLength(1);
    server.db.prepare("UPDATE entry SET amount = '0' WHERE id = ?").run(id('in'));
    await server.inject({ method: 'DELETE', url: `/api/transfers/links/${id('out')}/${id('in')}`, payload: {} });
    const zero = await server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: id('out'), inEntryId: id('in'), state: 'confirmed' } });
    expect(zero.statusCode).toBe(400);
  });

  it('take no return from a first live quote of a held unpriced asset (valued at request time)', async () => {
    const server = await serverWith([
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100'),
      rawEntry('spot', 'm', '2026-03-04T10:00:00.000Z', 'deposit', 'MOON', '5'),
    ]);
    // Only a latest quote arrives, no recompute: today values MOON for the first time.
    upsertLatestPrices(server.db, [{ assetId: 'MOON', chf: 20, time: '2026-03-10T11:00:00.000Z', provider: 'test' }]);
    expect(await returnOf(server, '?range=custom&from=2026-03-10&to=2026-03-10')).toBeNull();
    expect(await returnOf(server)).toBe(0);
  });

  it('take no return from a first live quote of a held asset that moved to another account today', async () => {
    const entries = [
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100'),
      rawEntry('spot', 'm', '2026-03-04T10:00:00.000Z', 'deposit', 'MOON', '5'),
      rawEntry('spot', 'out', '2026-03-10T08:00:00.000Z', 'withdrawal', 'MOON', '-5'),
      rawEntry('earn', 'in', '2026-03-10T09:00:00.000Z', 'deposit', 'MOON', '5'),
    ];
    const server = await serverWith(entries);
    const id = entryIds(server);
    await server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: id('out'), inEntryId: id('in'), state: 'confirmed' } });
    upsertLatestPrices(server.db, [{ assetId: 'MOON', chf: 20, time: '2026-03-10T11:00:00.000Z', provider: 'test' }]);
    expect(await returnOf(server, '?range=custom&from=2026-03-10&to=2026-03-10')).toBeNull();
  });

  it('take no return from a first live quote of an unpriced asset sold today', async () => {
    const server = await serverWith([
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100'),
      rawEntry('spot', 'm', '2026-03-04T10:00:00.000Z', 'deposit', 'MOON', '5'),
      rawEntry('spot', 's-moon', '2026-03-10T09:00:00.000Z', 'trade', 'MOON', '-5', 's'),
      rawEntry('spot', 's-chf', '2026-03-10T09:00:00.000Z', 'trade', 'CHF', '100', 's'),
    ]);
    upsertLatestPrices(server.db, [{ assetId: 'MOON', chf: 20, time: '2026-03-10T11:00:00.000Z', provider: 'test' }]);
    expect(await returnOf(server, '?range=custom&from=2026-03-10&to=2026-03-10')).toBeNull();
  });

  it('take no return from a first live quote of an asset deposited today without a value', async () => {
    const server = await serverWith([
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100'),
      rawEntry('spot', 'm', '2026-03-10T09:00:00.000Z', 'deposit', 'MOON', '5'),
    ]);
    upsertLatestPrices(server.db, [{ assetId: 'MOON', chf: 20, time: '2026-03-10T11:00:00.000Z', provider: 'test' }]);
    expect(await returnOf(server, '?range=custom&from=2026-03-10&to=2026-03-10')).toBeNull();
    expect(await returnOf(server)).toBe(0);
  });

  it('give the days around a short unpriced holding a return', async () => {
    const server = await serverWith([
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100'),
      rawEntry('spot', 'm-in', '2026-03-04T10:00:00.000Z', 'income', 'MOON', '5'),
      rawEntry('spot', 'm-out', '2026-03-05T10:00:00.000Z', 'internal', 'MOON', '-5'),
    ]);
    for (const day of ['2026-03-04', '2026-03-05', '2026-03-06']) expect(await returnOf(server, `?range=custom&from=${day}&to=${day}`)).toBe(0);
  });

  it('leave out only the days the engine marks invalid, never a whole range', async () => {
    const server = await serverWith([rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100')]);
    const twr = async () => await returnOf(server);
    expect(await twr()).toBe(0);
    fakeMeta.value = { incompleteDays: ['2026-03-05'], incompleteAssets: ['SPAM'] };
    insertMissingAssets(server.db, [{ id: 'SPAM', symbol: 'SPAM', name: 'Spam', kind: 'crypto', decimals: 18, hidden: true }]);
    await server.sync.recompute();
    expect(await twr()).toBe(0);
    // Incomplete days (e.g. an unpriced holding) keep their return; the engine marks the distorted ones invalid.
    fakeMeta.value = { incompleteDays: ['2026-03-05'], incompleteAssets: ['BTC'] };
    await server.sync.recompute();
    expect(await twr()).toBe(0);
    // An engine-invalid day has no return of its own, but the range containing it and the next day have one.
    fakeMeta.value = { invalidReturnDays: ['2026-03-05'], incompleteAssets: ['SPAM'] };
    await server.sync.recompute();
    expect(await twr()).toBe(0);
    expect(await returnOf(server, '?range=custom&from=2026-03-05&to=2026-03-05')).toBeNull();
    expect(await returnOf(server, '?range=custom&from=2026-03-06&to=2026-03-06')).toBe(0);
  });

  it('keep a deposit in one confirmed transfer, also when an ignored link comes back', async () => {
    const entries = [
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'BTC', '1'),
      rawEntry('spot', 'out1', '2026-03-02T10:00:00.000Z', 'withdrawal', 'BTC', '-0.5'),
      rawEntry('spot', 'out2', '2026-03-02T10:30:00.000Z', 'withdrawal', 'BTC', '-0.5'),
      rawEntry('earn', 'in', '2026-03-02T11:00:00.000Z', 'deposit', 'BTC', '0.5'),
    ];
    const server = await serverWith(entries);
    const id = entryIds(server);
    const confirm = (out: string) => server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: id(out), inEntryId: id('in'), state: 'confirmed' } });
    expect((await confirm('out1')).statusCode).toBe(200);
    await server.inject({ method: 'PUT', url: `/api/entries/${id('out1')}/override`, payload: { kindOverride: null, chfValueOverride: null, ignored: true } });
    // The ignored link is inactive but would come back: the deposit stays taken.
    expect((await confirm('out2')).json()).toMatchObject({ message: /already paired/ });
    // Pairing both withdrawals together goes through the group route; it refuses too while the link of out1 is stored.
    const group = (outs: string[]) => server.inject({ method: 'PUT', url: '/api/transfers/groups', payload: { outEntryIds: outs.map(id), inEntryId: id('in'), state: 'confirmed' } });
    expect((await group(['out2'])).json()).toMatchObject({ message: /already paired/ });
    // Once out1 counts again, both together are refused too: one of them alone covers the deposit.
    await server.inject({ method: 'DELETE', url: `/api/entries/${id('out1')}/override`, payload: {} });
    expect((await group(['out1', 'out2'])).json()).toMatchObject({ message: /covered without all of these withdrawals/ });
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed').map((link) => link.outEntryId)).toEqual([id('out1')]);
  });

  it('keep the deposits of a withdrawal within its amount', async () => {
    const entries = [
      rawEntry('spot', 'd', '2026-03-01T10:00:00.000Z', 'deposit', 'BTC', '2'),
      rawEntry('spot', 'out', '2026-03-02T10:00:00.000Z', 'withdrawal', 'BTC', '-1'),
      rawEntry('earn', 'in1', '2026-03-02T11:00:00.000Z', 'deposit', 'BTC', '0.8'),
      rawEntry('earn', 'in2', '2026-03-02T11:30:00.000Z', 'deposit', 'BTC', '0.2'),
      rawEntry('earn', 'in3', '2026-03-02T12:00:00.000Z', 'deposit', 'BTC', '0.6'),
    ];
    const server = await serverWith(entries);
    const id = entryIds(server);
    const confirm = (into: string) => server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: id('out'), inEntryId: id(into), state: 'confirmed' } });
    expect((await confirm('in1')).statusCode).toBe(200);
    expect((await confirm('in2')).statusCode).toBe(200);
    // A corrected (negative) amount of in2 makes its link inactive, but it still reserves its size.
    server.db.prepare("UPDATE entry SET amount = '-0.5' WHERE id = ?").run(id('in2'));
    expect((await confirm('in3')).statusCode).toBe(400);
    // Stored deposits above the withdrawn amount (e.g. after a correction): all links of that withdrawal wait.
    server.db.prepare("UPDATE entry SET amount = '0.3' WHERE id = ?").run(id('in2'));
    await server.sync.recompute();
    // Passed as rejected, so the matcher does not pair them on its own meanwhile.
    expect(fakeInputs.at(-1)!.userLinks.map((link) => link.state)).toEqual(['rejected', 'rejected']);
  });
});

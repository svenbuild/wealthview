// Route tests against fake data (fake connectors, fake prices, fake engine). Requests use `inject` with a valid
// session (auth/testSession.ts).
import type {
  PlanResponse} from '@wealthview/shared';
import {
  API_ROUTES,
  buildPath,
  dayRange,
  type AssetDetailResponse,
  type AssetsResponse,
  type Entry,
  type OverviewResponse,
  type RouteName,
  type SettingsResponse,
  type ManualEntryResponse,
  type SourceResponse,
  type SourcesResponse,
  type TransactionsResponse,
  type TransferReviewResponse,
  type ViewsResponse,
} from '@wealthview/shared';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Db } from '../../db/db';
import { getAsset, setAutoPrice } from '../../db/repo/assets';
import { onekeyConnector } from '../../connectors/hardwarewallet/index';
import { upsertAccount, listAccounts } from '../../db/repo/accounts';
import { deleteOverride, listEntries, listOverrides, listTransferLinks, setOverride, setTransferLink, upsertEntries } from '../../db/repo/entries';
import { listDailyPrices, upsertDailyPrices } from '../../db/repo/prices';
import { getSource, getSyncState, saveSyncState } from '../../db/repo/sources';
import { seedDemo } from '../../demo/seed';
import { demoEntries, demoSources, demoTransfers } from '../../demo/story';
import { openSecrets } from '../../secrets/index';
import { driftText } from './portfolio';
import { fakeInputs, fakeMeta } from '../../sync/fakeEngine';
import { addPrices, addSource, rawEntry, testServer } from '../../sync/testing';
import { createTestServer, TEST_DATA_DIR } from '../../testServer';

vi.mock('../../engine/index', () => import('../../sync/fakeEngine'));

afterEach(() => {
  fakeInputs.length = 0;
  fakeMeta.value = {};
});

/** A manual entry every route test can store: income of BTC on a new manual account. */
const MANUAL_ENTRY = { localTime: '2024-03-01T10:00', kind: 'income', account: { newName: 'Paper wallet' }, asset: { id: 'BTC' }, quantity: '0.01', chfValue: null, note: null };

/** Every route but health, sign-in, start, updates, the Android files, the tax export, what only banks use and what helps to set up a source: those have tests of their own. */
const DATA_ROUTES = (Object.entries(API_ROUTES) as [RouteName, (typeof API_ROUTES)[RouteName]][]).filter(([name, route]) => !/^\/api\/(health|auth|boot|updates|app|tax|bank|feed|files|demo|connectors\/:kind)\b/.test(route.path) && name !== 'importSource' && name !== 'startConsent' && name !== 'assignMails' && !name.endsWith('Ai') && !/^(own|picked|pick|drop)Logo$/.test(name));

/** Server with the exchange test data synced and priced (see sync/testing.ts). */
async function syncedServer(options: Parameters<typeof testServer>[0] = {}) {
  const server = await testServer(options);
  addPrices(server.db);
  const sourceId = addSource(server, 'kraken');
  await server.sync.syncNow(sourceId);
  await server.sync.idle();
  return { ...server, sourceId, entry: (externalId: string) => listEntries(server.db, { text: externalId }).rows.find((row) => row.externalId === externalId)! };
}

/** A cached logo in the test data folder, so the logo file route has something to serve. */
const TEST_LOGO = 'bitcoin.64.webp';
mkdirSync(join(TEST_DATA_DIR, 'logos'), { recursive: true });
writeFileSync(join(TEST_DATA_DIR, 'logos', TEST_LOGO), 'RIFF');

const VIEW = { name: 'Without BTC', group: null, without: ['asset:BTC'] };

/** Calls every data route once (reads first, deletions last) and returns the answers. */
async function callEveryRoute(server: Awaited<ReturnType<typeof testServer>>, params: Record<string, string>, bodies: Partial<Record<RouteName, object>>) {
  const order = (method: string) => ({ GET: 0, POST: 1, PUT: 1, DELETE: 2 })[method]!;
  const answers: { name: RouteName; csv: boolean; response: Awaited<ReturnType<typeof server.inject>> }[] = [];
  for (const [name, route] of [...DATA_ROUTES].sort((a, b) => order(a[1].method) - order(b[1].method))) {
    const response = await server.inject({ method: route.method, url: buildPath(route.path, name === 'accountDetail' ? { ...params, assetId: 'CHF' } : params), payload: route.method === 'GET' ? undefined : (bodies[name] ?? {}) });
    answers.push({ name, csv: route.body === 'csv', response });
  }
  return answers;
}

const PLAN = {
  cost: { kind: 'fixed', name: 'Rent', amount: 900, every: 'month', next: '2027-01-31' },
  goal: { name: 'Car', target: 9000, perMonth: 100 },
  taxes: { amount: 50 },
};
const PLAN_BODIES: Partial<Record<RouteName, object>> = { addPlanCosts: { costs: [PLAN.cost] }, updatePlanCost: PLAN.cost, addPlanGoal: { ...PLAN.goal, main: false }, updatePlanGoal: PLAN.goal, addPlanTaxes: PLAN.taxes, planAnswer: { to: 'taxes' } };
/** One of everything the plan holds, with the ids. */
async function planParams({ inject }: Pick<Awaited<ReturnType<typeof testServer>>, 'inject'>) {
  const add = async (url: string, payload: object) => (await inject({ method: 'POST', url: `/api/plan/${url}`, payload })).json() as PlanResponse;
  return { costId: (await add('costs', { costs: [PLAN.cost] })).costs[0]!.id, goalId: (await add('goals', PLAN.goal)).savings.goals[0]!.id, taxId: (await add('taxes', PLAN.taxes)).savings.taxes.entries[0]!.id };
}

const accountOf = (server: { db: Db }, sourceId: string) => server.db.prepare('SELECT id FROM account WHERE source_id = ?').pluck().get(sourceId) as string;

describe('every data route', () => {
  it('answers on the demo story', async () => {
    const server = await testServer();
    await seedDemo(server.db);
    await server.sync.recompute();
    const manual = await server.inject({ method: 'POST', url: '/api/manual', payload: MANUAL_ENTRY });
    expect(manual.statusCode, manual.body).toBe(200);
    const saved = await server.inject({ method: 'POST', url: '/api/views', payload: VIEW });
    const ambiguous = demoTransfers.find((transfer) => transfer.expected === 'ambiguous')!;
    const category = await server.inject({ method: 'POST', url: '/api/categories', payload: { name: 'Holidays' } });
    const params: Record<string, string> = {
      categoryId: (category.json() as { id: string }).id,
      assetId: 'BTC',
      entryId: demoEntries[0]!.id,
      outEntryId: ambiguous.outEntryId,
      inEntryId: ambiguous.inEntryIds[0]!,
      sourceId: demoSources.kraken.id,
      accountId: accountOf(server, demoSources.kraken.id),
      file: TEST_LOGO,
      id: (manual.json() as ManualEntryResponse).id,
      viewId: (saved.json() as ViewsResponse).saved[0]!.id,
      ...(await planParams(server)),
    };
    const bodies: Partial<Record<RouteName, object>> = {
      setOverride: { kindOverride: 'deposit', chfValueOverride: null, ignored: false },
      setTransferLink: { outEntryId: params.outEntryId, inEntryId: params.inEntryId, state: 'confirmed' },
      setTransferGroup: { outEntryIds: [params.outEntryId], inEntryId: params.inEntryId, state: 'confirmed' },
      createSource: { kind: 'kraken', name: 'Kraken 2', config: {}, secrets: { apiKey: 'key-value-1' } },
      updateSource: { name: 'Renamed' },
      renameAccount: { label: 'My money' },
      updateSettings: { displayMode: 'USD' },
      setYahoo: { on: true },
      updateAssetSettings: { hidden: true },
      updateSourceSettings: { hidden: true },
      createManualEntry: MANUAL_ENTRY,
      updateManualEntry: MANUAL_ENTRY,
      saveView: { name: 'Coins', group: 'crypto', without: [] },
      renameView: { name: 'No Bitcoin' },
      addCategory: { name: 'Pets' },
      renameCategory: { name: 'Travel' },
      setCategory: { category: 'food' },
      setNote: { note: 'x' },
      ...PLAN_BODIES,
    };
    for (const { name, csv, response } of await callEveryRoute(server, params, bodies)) {
      expect(response.statusCode, `${name} ${response.body.slice(0, 200)}`).toBe(['setCategory', 'answerShop', 'deletePlanGoal', 'updateCoingecko'].includes(name) ? 400 : 200);
      if (csv) expect(response.headers['content-type']).toMatch(/text\/csv/);
    }
    // The demo has no bank, so none of its bookings has a shop and no month a report, and it stores no key. The main goal goes last, and there are two.
    // Seeding the demo takes about 2 s alone; more when the whole suite runs in parallel.
  }, 20_000);

  it('never return secrets, and sources store them encrypted only', async () => {
    const secret = 'PLAIN-api-secret-0123456789';
    const server = await syncedServer();
    const created = await server.inject({ method: 'POST', url: '/api/sources', payload: { kind: 'kraken', name: 'Keyed', config: {}, secrets: { apiKey: secret, apiSecret: `${secret}-2` } } });
    expect(created.statusCode).toBe(200);
    const { source } = created.json() as SourceResponse;
    expect(source.hasSecret).toBe(true);
    const row = server.db.prepare('SELECT * FROM source WHERE id = ?').get(source.id) as { config_json: string; secret_enc: Buffer };
    expect(row.config_json).not.toContain(secret);
    expect(row.secret_enc.toString('utf8')).not.toContain(secret);
    expect(openSecrets(server.masterKey!, source.id, row.secret_enc)).toEqual({ apiKey: secret, apiSecret: `${secret}-2` });
    expect(source.storedSecrets).toEqual(['apiKey', 'apiSecret']);
    // Only a key the source works without can be removed.
    expect((await server.inject({ method: 'PUT', url: `/api/sources/${source.id}`, payload: { removeSecrets: ['apiKey'] } })).statusCode).toBe(400);
    await server.sync.syncNow(source.id);
    await server.sync.idle();

    // Every route, reads and changes (incl. create, test, sync and delete of the keyed source).
    const sealed = row.secret_enc.toString('utf8');
    const entryId = server.entry('d1').id;
    const manual = await server.inject({ method: 'POST', url: '/api/manual', payload: MANUAL_ENTRY });
    const params = { assetId: 'BTC', entryId, outEntryId: entryId, inEntryId: server.entry('r1').id, sourceId: source.id, accountId: accountOf(server, source.id), file: TEST_LOGO, id: (manual.json() as ManualEntryResponse).id, viewId: '', categoryId: 'food', ...(await planParams(server)) };
    params.viewId = ((await server.inject({ method: 'POST', url: '/api/views', payload: VIEW })).json() as ViewsResponse).saved[0]!.id;
    const bodies: Partial<Record<RouteName, object>> = {
      setOverride: { kindOverride: null, chfValueOverride: null, ignored: false },
      setTransferLink: { outEntryId: params.outEntryId, inEntryId: params.inEntryId, state: 'rejected' },
      setTransferGroup: { outEntryIds: [params.outEntryId], inEntryId: params.inEntryId, state: 'rejected' },
      createSource: { kind: 'kraken', name: 'Other', config: {}, secrets: { apiKey: `${secret}-3` } },
      updateSource: { name: 'Renamed', secrets: { apiKey: `${secret}-4` } },
      renameAccount: { label: '' },
      updateSettings: { displayMode: 'USD' },
      setYahoo: { on: true },
      updateAssetSettings: { hidden: false },
      updateSourceSettings: { hidden: false },
      saveView: { name: 'Coins', group: 'crypto', without: [] },
      renameView: { name: 'No Bitcoin' },
    };
    const answers = await callEveryRoute(server, params, bodies);
    for (const { name, response } of [{ name: 'createSource', response: created }, ...answers]) {
      expect(response.body, name).not.toContain(secret);
      expect(response.body, name).not.toContain(sealed.slice(10, 40));
    }
  });

  it('replace one secret and keep the other; empty values are ignored', async () => {
    const server = await syncedServer();
    const id = addSource(server, 'kraken', 'src-keyed', { apiKey: 'old-api-key', apiSecret: 'old-private-key' });
    const updated = await server.inject({ method: 'PUT', url: `/api/sources/${id}`, payload: { secrets: { apiKey: 'new-key-value', apiSecret: '' } } });
    expect(updated.body).not.toContain('new-key-value');
    expect(openSecrets(server.masterKey!, id, getSource(server.db, id)!.secretEnc!)).toEqual({ apiKey: 'new-key-value', apiSecret: 'old-private-key' });
  });
});

describe('analytics', () => {
  it('answer in ?currency=, else in the saved display currency (round trip)', async () => {
    const server = await syncedServer();
    const chf = (await server.inject({ url: '/api/overview' })).json() as OverviewResponse;
    const usd = (await server.inject({ url: '/api/overview?currency=USD' })).json() as OverviewResponse;
    // 498 CHF + 0.0101 BTC at the latest 60'000 CHF; in USD at the latest rate 0.8 CHF.
    expect(chf).toMatchObject({ currency: 'CHF', asOf: '2026-03-10T11:00:00.000Z' });
    expect(chf.tiles.netWorth).toBeCloseTo(498 + 606);
    expect(usd.currency).toBe('USD');
    expect(usd.tiles.netWorth).toBeCloseTo((498 + 606) / 0.8);

    expect((await server.inject({ url: '/api/settings' })).json()).toMatchObject({ displayMode: 'CHF' });
    const saved = await server.inject({ method: 'PUT', url: '/api/settings', payload: { displayMode: 'USD' } });
    expect((saved.json() as SettingsResponse).displayMode).toBe('USD');
    expect((await server.inject({ url: '/api/settings' })).json()).toMatchObject({ displayMode: 'USD' });
    expect((await server.inject({ url: '/api/boot' })).json()).toMatchObject({ displayMode: 'USD', demo: false });
    expect(((await server.inject({ url: '/api/overview' })).json() as OverviewResponse).currency).toBe('USD');
    expect(((await server.inject({ url: '/api/assets?currency=CHF' })).json() as AssetsResponse).rows[0]).toMatchObject({ priceCurrency: 'CHF', price: 60_000 });
    // Web code of 1.0.6 still open during the update sends and reads displayCurrency.
    const legacy = await server.inject({ method: 'PUT', url: '/api/settings', payload: { displayCurrency: 'CHF' } });
    expect(legacy.json()).toMatchObject({ displayMode: 'CHF', displayCurrency: 'CHF' });
    await server.inject({ method: 'PUT', url: '/api/settings', payload: { displayMode: 'MIXED' } });
    expect((await server.inject({ url: '/api/settings' })).json()).toMatchObject({ displayMode: 'MIXED', displayCurrency: 'CHF' });
    for (const bad of ['EUR', 'mixed', undefined]) {
      expect((await server.inject({ method: 'PUT', url: '/api/settings', payload: { displayMode: bad } })).statusCode).toBe(400);
    }
  });

  it('compute the overview, assets and ranges from the engine tables and latest prices', async () => {
    const server = await syncedServer();
    const overview = (await server.inject({ url: '/api/overview?range=1W' })).json() as OverviewResponse;
    expect(overview.range).toEqual({ key: '1W', from: '2026-03-04', to: '2026-03-10' });
    expect(overview.tiles).toMatchObject({ netInvested: 1000, feesPaid: 2 });
    expect(overview.tiles.income).toBeCloseTo(0.0001 * 53_000);
    expect(overview.tiles.totalPnl.value).toBeCloseTo(1104 - 1000);
    expect(overview.chart.days).toHaveLength(7);
    expect(overview.allocationByAsset.map((row) => row.label)).toEqual(['BTC', 'Spot CHF']);
    expect(overview.allocationBySource).toMatchObject([{ key: server.sourceId, label: 'Kraken' }]);

    const { rows } = (await server.inject({ url: '/api/assets' })).json() as AssetsResponse;
    expect(rows[0]).toMatchObject({ assetId: 'BTC', quantity: '0.0101', price: 60_000, priceDay: '2026-03-10', priceStale: false, unpriced: false, incomplete: false });
    expect(rows[0]!.change24h).toBeCloseTo(60 / 57 - 1);
    expect(rows[0]!.share).toBeCloseTo(606 / 1104);

    for (const bad of ['range=2Y', 'range=custom&from=2026-03-05&to=2026-03-01', 'range=custom&from=nope&to=2026-03-01']) {
      const response = await server.inject({ url: `/api/overview?${bad}` });
      expect(response.statusCode, bad).toBe(400);
      expect(response.json()).toMatchObject({ error: 'bad_request' });
    }
    const custom = (await server.inject({ url: '/api/overview?range=custom&from=2020-01-01&to=2026-03-05' })).json() as OverviewResponse;
    expect(custom.range).toEqual({ key: 'custom', from: '2026-03-01', to: '2026-03-05' });
  });

  it('give market prices in priceCurrency and amounts in currency (mixed mode), fiat priced in the amounts currency', async () => {
    const server = await syncedServer();
    const get = async <T,>(url: string) => (await server.inject({ url })).json() as T;
    const [chf, usd, mixed] = await Promise.all(['CHF', 'USD', 'CHF&priceCurrency=USD'].map((query) => get<AssetsResponse>(`/api/assets?currency=${query}`)));
    const btc = (response: AssetsResponse) => response.rows.find((row) => row.assetId === 'BTC')!;
    expect(mixed.currency).toBe('CHF');
    // Latest 60'000 CHF at 0.8 CHF per USD; the day before 57'000 CHF at 0.9.
    expect(btc(mixed)).toMatchObject({ priceCurrency: 'USD', price: 75_000, value: btc(chf).value, costBasis: btc(chf).costBasis, unrealizedPnl: btc(chf).unrealizedPnl });
    expect(btc(mixed).change24h).toBeCloseTo(75_000 / (57_000 / 0.9) - 1);
    for (const key of ['avgBuyPrice', 'change24h', 'change7d', 'priceDay'] as const) expect(btc(mixed)[key], key).toEqual(btc(usd)[key]);
    // Cash: its price is the exchange rate into the user's money.
    expect(mixed.rows.find((row) => row.assetId === 'CHF')).toMatchObject({ priceCurrency: 'CHF', price: 1, value: 498 });

    const [detailChf, detailUsd, detailMixed] = await Promise.all(['CHF', 'USD', 'CHF&priceCurrency=USD'].map((query) => get<AssetDetailResponse>(`/api/assets/BTC?currency=${query}`)));
    expect(detailMixed.currency).toBe('CHF');
    expect(detailMixed.priceChart).toEqual(detailUsd.priceChart);
    expect(detailMixed.markers).toEqual(detailUsd.markers);
    expect(btc(mixed)).toEqual({ ...detailMixed.asset, group: 'crypto', account: null });
    expect(detailMixed.holdingsByAccount).toEqual(detailChf.holdingsByAccount);
    const cash = await get<AssetDetailResponse>('/api/assets/CHF?currency=CHF&priceCurrency=USD');
    expect(cash.asset.priceCurrency).toBe('CHF');
    // Money has no price of its own.
    expect(cash).toMatchObject({ priceChart: { days: [] }, markers: [], previous: null, next: null, fund: null });

    const [overviewChf, overviewMixed] = await Promise.all(['CHF', 'CHF&priceCurrency=USD'].map((query) => get<OverviewResponse>(`/api/overview?range=1W&currency=${query}`)));
    expect(overviewMixed.tiles).toEqual(overviewChf.tiles);

    // The saved mode is the default of requests without currencies; a request naming one currency gets only that one.
    await server.inject({ method: 'PUT', url: '/api/settings', payload: { displayMode: 'MIXED' } });
    expect(await get<AssetsResponse>('/api/assets')).toEqual(mixed);
    expect(btc(await get<AssetsResponse>('/api/assets?currency=USD'))).toEqual(btc(usd));
    expect(btc(await get<AssetsResponse>('/api/assets?priceCurrency=CHF'))).toEqual(btc(chf));
  });

  it('serve the return, the gain per asset and the asset detail', async () => {
    const server = await syncedServer();
    const { tiles, allocationByAsset, allocationBySource } = (await server.inject({ url: '/api/overview' })).json() as OverviewResponse;
    // 498 CHF and 0.0101 BTC at 60 000 (1104) from the 1000 paid in.
    expect(tiles.changeRange.pct).toBeCloseTo(0.104, 12);
    // The gains of the assets add up to the gain in the range, what they are worth to the net worth.
    expect(allocationByAsset.map((row) => row.key)).toContain('BTC');
    expect(allocationByAsset.reduce((sum, row) => sum + row.gain, 0)).toBeCloseTo(tiles.changeRange.value!);
    expect(allocationByAsset.reduce((sum, row) => sum + row.value, 0)).toBeCloseTo(tiles.netWorth, 5);
    expect(allocationBySource.map((row) => [row.label, row.value])).toEqual([['Kraken', expect.closeTo(tiles.netWorth, 5)]]);

    const detail = (await server.inject({ url: '/api/assets/BTC' })).json() as AssetDetailResponse;
    expect(detail.markers).toMatchObject([{ side: 'buy', quantity: '0.01' }]);
    expect(detail.holdingsByAccount).toMatchObject([{ accountName: 'Spot', quantity: '0.0101' }]);
    expect((await server.inject({ url: '/api/assets/NOPE' })).statusCode).toBe(404);
  });

  it('chart the market price of an asset over the whole range, also before its first entry', async () => {
    const server = await syncedServer();
    const before = (await server.inject({ url: '/api/overview' })).json() as OverviewResponse;
    // Market history older than the portfolio (the price service fetches it from config.priceHistoryFrom on).
    const older = dayRange('2025-12-01', '2026-02-28');
    upsertDailyPrices(server.db, [
      ...older.map((day) => ({ assetId: 'BTC', day, chf: 40_000, provider: 'binance-usd:history' })),
      ...older.map((day) => ({ assetId: 'USD', day, chf: 0.8, provider: 'ecb:history' })),
    ]);

    const month = (await server.inject({ url: '/api/assets/BTC?range=1M' })).json() as AssetDetailResponse;
    const [price, avgBuy] = month.priceChart.series;
    // One month up to today (2026-03-10, so from the value at the end of 2026-02-10), not only from the first entry (2026-03-01).
    expect(month.priceChart.days).toEqual(dayRange('2026-02-11', '2026-03-10'));
    expect(month.range).toEqual({ key: '1M', from: '2026-02-11', to: '2026-03-10' });
    expect(price!.values[0]).toBe(40_000);
    expect(price!.values[month.priceChart.days.indexOf('2026-03-01')]).toBe(49_000);
    // The average buy price starts with the first entry.
    expect(avgBuy!.values.slice(0, month.priceChart.days.indexOf('2026-03-01')).every((value) => value === null)).toBe(true);
    expect(avgBuy!.values.at(-1)).not.toBeNull();

    // All: every stored price; in USD with the rate of each day.
    const all = (await server.inject({ url: '/api/assets/BTC?currency=USD' })).json() as AssetDetailResponse;
    expect(all.priceChart.days[0]).toBe('2025-12-01');
    expect(all.priceChart.series[0]!.values[0]).toBeCloseTo(40_000 / 0.8);

    // A custom range before the first entry, within the stored prices.
    const custom = await server.inject({ url: '/api/assets/BTC?range=custom&from=2025-12-05&to=2026-01-10' });
    expect(custom.statusCode).toBe(200);
    expect((custom.json() as AssetDetailResponse).priceChart.days[0]).toBe('2025-12-05');

    // The valuation never reads the market history: the engine gets none of it and the figures stay as they were.
    fakeInputs.length = 0;
    await server.sync.recompute();
    expect(fakeInputs.length).toBeGreaterThan(0);
    expect(fakeInputs.every((input) => input.prices.every((price) => price.day >= '2026-03-01'))).toBe(true);
    const after = (await server.inject({ url: '/api/overview' })).json() as OverviewResponse;
    expect(after.chart).toEqual(before.chart);
    expect(after.tiles).toEqual(before.tiles);
  });
});

describe('transactions', () => {
  it('filter by effective kind and text, page, and export CSV', async () => {
    const server = await syncedServer();
    const all = (await server.inject({ url: '/api/transactions?limit=2&offset=1' })).json() as TransactionsResponse;
    expect(all).toMatchObject({ currency: 'CHF', total: 5, offset: 1 });
    expect(all.rows).toHaveLength(2);
    const fees = (await server.inject({ url: '/api/transactions?kind=fee' })).json() as TransactionsResponse;
    expect(fees.rows.map((row) => row.amount)).toEqual(['-2']);
    expect(fees.rows[0]).toMatchObject({ kind: 'fee', originalKind: 'fee', symbol: 'CHF', value: -2, sourceName: 'Kraken' });
    expect(((await server.inject({ url: '/api/transactions?q=t1-' })).json() as TransactionsResponse).total).toBe(3);
    expect((await server.inject({ url: '/api/transactions?limit=-1' })).statusCode).toBe(400);
    expect((await server.inject({ url: '/api/transactions?kind=bogus' })).statusCode).toBe(400);

    const csv = await server.inject({ url: '/api/transactions/export.csv?currency=USD' });
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    const lines = csv.body.trim().split('\n');
    expect(lines[0]).toBe('time,source,account,kind,original_kind,asset,amount,value_usd,tx_hash,note,entry_id,my_note');
    expect(lines).toHaveLength(6);
    // A past day is valued at that day's rate (USD 0.9 CHF).
    expect(lines.find((line) => line.includes(',fee,'))).toMatch(/,-2,-2\.2222/);
  });

  it('store and delete overrides, recompute with them and validate the input', async () => {
    const server = await syncedServer();
    const reward = server.entry('r1');
    fakeInputs.length = 0;
    const set = await server.inject({ method: 'PUT', url: `/api/entries/${reward.id}/override`, payload: { kindOverride: 'deposit', chfValueOverride: 12.5, ignored: false } });
    expect(set.json()).toEqual({ override: { entryId: reward.id, kindOverride: 'deposit', chfValueOverride: 12.5, ignored: false } });
    expect(fakeInputs.at(-1)!.entries.find((entry) => entry.id === reward.id)).toMatchObject({ kind: 'deposit', chfValueOverride: 12.5 });
    const row = ((await server.inject({ url: '/api/transactions?kind=deposit' })).json() as TransactionsResponse).rows.find((item) => item.entryId === reward.id)!;
    expect(row).toMatchObject({ kind: 'deposit', originalKind: 'income', override: { chfValueOverride: 12.5 } });

    await server.inject({ method: 'PUT', url: `/api/entries/${reward.id}/override`, payload: { kindOverride: null, chfValueOverride: null, ignored: true } });
    expect(fakeInputs.at(-1)!.entries.some((entry) => entry.id === reward.id)).toBe(false);
    expect((await server.inject({ method: 'DELETE', url: `/api/entries/${reward.id}/override`, payload: {} })).json()).toEqual({ ok: true });
    expect(listOverrides(server.db)).toEqual([]);

    for (const payload of [
      { kindOverride: 'transfer_in', chfValueOverride: null, ignored: false },
      { kindOverride: null, chfValueOverride: 'x', ignored: false },
      { kindOverride: null, chfValueOverride: null },
    ]) {
      expect((await server.inject({ method: 'PUT', url: `/api/entries/${reward.id}/override`, payload })).statusCode).toBe(400);
    }
    expect((await server.inject({ method: 'PUT', url: '/api/entries/nope/override', payload: { kindOverride: null, chfValueOverride: null, ignored: true } })).statusCode).toBe(404);

  });

  it('take transaction days as UTC days and refuse other forms', async () => {
    const server = await syncedServer();
    const days = async (query: string) => ((await server.inject({ url: `/api/transactions?${query}` })).json() as TransactionsResponse).rows.map((row) => row.time);
    expect(await days('from=2026-03-02&to=2026-03-02')).toEqual(['2026-03-02T10:00:00.000Z', '2026-03-02T10:00:00.000Z', '2026-03-02T10:00:00.000Z']);
    expect(await days('from=2026-03-05')).toEqual(['2026-03-05T10:00:00.000Z']);
    for (const query of ['from=2026-3-2', 'to=2026-03-02T10:00', 'from=yesterday']) {
      expect((await server.inject({ url: `/api/transactions?${query}` })).statusCode, query).toBe(400);
    }
  });

  it('confirm, reject and manually pair transfers, and list the review', async () => {
    const server = await syncedServer();
    const walletId = addSource(server, 'onekey', 'src-wallet');
    const wallet = upsertAccount(server.db, walletId, { externalId: 'w', name: 'Wallet', type: 'wallet', chain: 'btc', historyComplete: true });
    const spot = listAccounts(server.db, server.sourceId)[0]!;
    upsertEntries(server.db, wallet.id, [rawEntry('w', 'out', '2026-03-06T10:00:00.000Z', 'withdrawal', 'BTC', '-0.005')]);
    upsertEntries(server.db, spot.id, [
      rawEntry('spot', 'in1', '2026-03-06T11:00:00.000Z', 'deposit', 'BTC', '0.003'),
      rawEntry('spot', 'in2', '2026-03-06T12:00:00.000Z', 'deposit', 'BTC', '0.003'),
    ]);
    const [out, in1, in2, reward] = ['out', 'in1', 'in2', 'r1'].map(server.entry) as [Entry, Entry, Entry, Entry];
    fakeMeta.value = { reviewCandidates: [{ outEntryId: out.id, inEntryIds: [in1.id] }], oversold: [{ accountId: wallet.id, assetId: 'BTC', quantity: '0.005', firstTime: out.time, firstEntryId: out.id }] };
    await server.sync.recompute();

    const review = (await server.inject({ url: '/api/transfers/review' })).json() as TransferReviewResponse;
    expect(review.candidates).toMatchObject([{ out: { entryId: out.id }, options: [{ entryId: in1.id }] }]);
    expect(review.oversold).toMatchObject([{ accountName: 'Wallet', sourceName: 'OneKey', symbol: 'BTC', quantity: '0.005' }]);

    const put = (payload: object) => server.inject({ method: 'PUT', url: '/api/transfers/links', payload });
    const link = { outEntryId: out.id, inEntryId: in1.id, state: 'confirmed' };
    fakeInputs.length = 0;
    expect((await put(link)).json()).toEqual({ ok: true });
    expect(fakeInputs.at(-1)!.userLinks).toEqual([link]);
    const rows = ((await server.inject({ url: '/api/transactions' })).json() as TransactionsResponse).rows;
    expect(rows.find((row) => row.entryId === out.id)).toMatchObject({ kind: 'transfer_out', transfer: { otherEntryIds: [in1.id], state: 'confirmed' } });
    expect(rows.find((row) => row.entryId === in1.id)).toMatchObject({ kind: 'transfer_in' });
    expect(((await server.inject({ url: '/api/transfers/review' })).json() as TransferReviewResponse).links).toMatchObject([{ link, out: { entryId: out.id }, in: { entryId: in1.id } }]);

    // A second deposit would pay more than was withdrawn; rejecting that pair is fine.
    expect((await put({ ...link, inEntryId: in2.id })).json()).toMatchObject({ error: 'bad_request', message: /more than it sent/ });
    expect((await put({ ...link, inEntryId: in2.id, state: 'rejected' })).statusCode).toBe(200);

    await put({ ...link, state: 'rejected' });
    await server.inject({ method: 'DELETE', url: `/api/transfers/links/${out.id}/${in1.id}`, payload: {} });
    expect(listTransferLinks(server.db)).toEqual([{ outEntryId: out.id, inEntryId: in2.id, state: 'rejected' }]);

    setOverride(server.db, { entryId: in2.id, kindOverride: null, chfValueOverride: null, ignored: true });
    const bad = [
      { outEntryId: in1.id, inEntryId: out.id, state: 'confirmed' },
      { outEntryId: out.id, inEntryId: server.entry('d1').id, state: 'confirmed' },
      { outEntryId: out.id, inEntryId: reward.id, state: 'confirmed' },
      { outEntryId: out.id, inEntryId: in2.id, state: 'confirmed' },
      { outEntryId: out.id, inEntryId: in1.id, state: 'maybe' },
    ];
    for (const payload of bad) expect((await put(payload)).statusCode, JSON.stringify(payload)).toBe(400);
    expect((await put({ ...link, inEntryId: 'nope' })).statusCode).toBe(404);
  });

  it('confirm several withdrawals of one account with the one deposit they paid together', async () => {
    const server = await syncedServer();
    const walletId = addSource(server, 'onekey', 'src-wallet');
    const wallet = upsertAccount(server.db, walletId, { externalId: 'w', name: 'Wallet', type: 'wallet', chain: 'btc', historyComplete: true });
    const spot = listAccounts(server.db, server.sourceId)[0]!;
    // Two withdrawals, one deposit of their sum a minute "before" them.
    upsertEntries(server.db, spot.id, [
      rawEntry('spot', 'big', '2026-03-06T10:01:00.000Z', 'withdrawal', 'BTC', '-0.004'),
      rawEntry('spot', 'small', '2026-03-06T10:01:00.000Z', 'withdrawal', 'BTC', '-0.0005'),
    ]);
    upsertEntries(server.db, wallet.id, [rawEntry('w', 'arrived', '2026-03-06T10:00:00.000Z', 'deposit', 'BTC', '0.0045')]);
    const [big, small, arrived] = ['big', 'small', 'arrived'].map(server.entry) as [Entry, Entry, Entry];
    fakeMeta.value = { reviewCandidates: [{ outEntryId: big.id, inEntryIds: [arrived.id], outEntryIds: [big.id, small.id] }] };
    await server.sync.recompute();
    const review = (await server.inject({ url: '/api/transfers/review' })).json() as TransferReviewResponse;
    expect(review.candidates).toMatchObject([{ out: { entryId: big.id }, options: [{ entryId: arrived.id }], group: [{ entryId: big.id }, { entryId: small.id }] }]);

    const group = (outEntryIds: string[], state = 'confirmed') => server.inject({ method: 'PUT', url: '/api/transfers/groups', payload: { outEntryIds, inEntryId: arrived.id, state } });
    // An earlier rejection of one pair is replaced by the group decision.
    setTransferLink(server.db, { outEntryId: small.id, inEntryId: arrived.id, state: 'rejected' });
    fakeInputs.length = 0;
    expect((await group([big.id, small.id])).json()).toEqual({ ok: true });
    expect(listTransferLinks(server.db)).toHaveLength(2);
    expect(listTransferLinks(server.db)).toEqual(
      expect.arrayContaining([
        { outEntryId: big.id, inEntryId: arrived.id, state: 'confirmed' },
        { outEntryId: small.id, inEntryId: arrived.id, state: 'confirmed' },
      ]),
    );
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed')).toHaveLength(2);
    const rows = ((await server.inject({ url: '/api/transactions' })).json() as TransactionsResponse).rows;
    expect(rows.find((row) => row.entryId === arrived.id)!.transfer!.otherEntryIds.sort()).toEqual([big.id, small.id].sort());

    // A group may be rejected at once, and a single pair may receive more than it sent (the extra counts as a deposit).
    expect((await group([big.id, small.id], 'rejected')).statusCode).toBe(200);
    expect(listTransferLinks(server.db).map((link) => link.state)).toEqual(['rejected', 'rejected']);
    expect((await server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: big.id, inEntryId: arrived.id, state: 'confirmed' } })).statusCode).toBe(200);

    // Refused in plain words: withdrawals of two accounts, an empty or repeated list, a deposit paired elsewhere.
    upsertEntries(server.db, wallet.id, [rawEntry('w', 'other', '2026-03-06T09:00:00.000Z', 'withdrawal', 'BTC', '-0.001')]);
    const other = server.entry('other');
    expect((await group([big.id, other.id])).json()).toMatchObject({ message: /same account/ });
    for (const ids of [[], [big.id, big.id], [big.id, [big.id]]]) expect((await group(ids as string[])).statusCode).toBe(400);
    // Every withdrawal of a group must be needed: the big one and a 0.001 one cover 0.0045 without the small one.
    upsertEntries(server.db, spot.id, [rawEntry('spot', 'extra', '2026-03-06T10:02:00.000Z', 'withdrawal', 'BTC', '-0.001')]);
    const extra = server.entry('extra');
    expect((await group([big.id, small.id, extra.id])).json()).toMatchObject({ message: /covered without all of these withdrawals/ });
    expect((await group([small.id])).json()).toMatchObject({ message: /already paired with another withdrawal/ });
    // A withdrawal of a confirmed group cannot pay a further deposit (it would break the group).
    await server.inject({ method: 'DELETE', url: `/api/transfers/links/${big.id}/${arrived.id}`, payload: {} });
    expect((await group([big.id, small.id])).statusCode).toBe(200);
    upsertEntries(server.db, wallet.id, [rawEntry('w', 'later', '2026-03-06T12:00:00.000Z', 'deposit', 'BTC', '0.0001')]);
    const later = server.entry('later');
    const further = await server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: big.id, inEntryId: later.id, state: 'confirmed' } });
    expect(further.json()).toMatchObject({ message: /together with other withdrawals/ });
    // Rejecting one withdrawal of the confirmed group is refused too (the rest would pay the deposit alone).
    const partly = await server.inject({ method: 'PUT', url: '/api/transfers/links', payload: { outEntryId: small.id, inEntryId: arrived.id, state: 'rejected' } });
    expect(partly.json()).toMatchObject({ message: /part of a confirmed group/ });
    expect((await group([small.id], 'rejected')).json()).toMatchObject({ message: /part of a confirmed group/ });
    // An ignored member holds back the whole group (it never turns into a single pair by itself).
    setOverride(server.db, { entryId: small.id, kindOverride: null, chfValueOverride: null, ignored: true });
    await server.sync.recompute();
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed')).toEqual([]);
    deleteOverride(server.db, small.id);
    await server.sync.recompute();
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed')).toHaveLength(2);
    // A later correction that makes a member unneeded suspends the whole group until the user decides.
    server.db.prepare("UPDATE entry SET amount = '0.003' WHERE id = ?").run(arrived.id);
    await server.sync.recompute();
    expect(fakeInputs.at(-1)!.userLinks.filter((link) => link.state === 'confirmed')).toEqual([]);
    // Unlinking one withdrawal of a group unlinks all of it; the other decisions stay.
    await server.inject({ method: 'DELETE', url: `/api/transfers/links/${small.id}/${arrived.id}`, payload: {} });
    expect(listTransferLinks(server.db).filter((link) => link.inEntryId === arrived.id)).toEqual([]);
  });
});

describe('sources', () => {
  const xpub = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';

  it('refuse a OneKey source whose xpub cannot work, before storing it', async () => {
    const { inject } = await createTestServer();
    const create = (key: string) =>
      inject({ method: 'POST', url: '/api/sources', payload: { kind: 'onekey', name: 'OneKey', config: { btcWallets: [{ label: 'Savings', xpub: key, scriptType: 'p2wpkh' }] } } });
    // One changed character breaks the checksum.
    const refused = await create(`${xpub.slice(0, -1)}t`);
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ message: /^The source was not saved/ });
    expect(((await inject({ url: '/api/sources' })).json() as SourcesResponse).sources).toEqual([]);
    expect((await create(xpub)).statusCode).toBe(200);
  });

  it('refuse a wallet another source reads already, and wallet sync intervals under an hour', async () => {
    const server = await testServer({ connectors: { onekey: onekeyConnector } });
    const create = (kind: string, extra: object = {}) =>
      server.inject({ method: 'POST', url: '/api/sources', payload: { kind, name: kind, config: { btcWallets: [{ label: 'Savings', xpub, scriptType: 'p2wpkh' }] }, ...extra } });
    const { source } = (await create('onekey')).json() as SourceResponse;
    // Its first sync stores the account.
    upsertAccount(server.db, source.id, { externalId: `btc:p2wpkh:${xpub}`, name: 'Savings', type: 'wallet', chain: 'btc', historyComplete: true });
    const refused = await create('onekey');
    expect(refused.statusCode).toBe(400);
    expect(refused.json()).toMatchObject({ message: /^The source was not saved: "Savings" is already connected through the source "onekey"/ });

    const tooOften = await create('onekey', { config: {}, syncIntervalMin: 15 });
    expect(tooOften.statusCode).toBe(400);
    expect(tooOften.json()).toMatchObject({ message: 'syncIntervalMin must be a whole number from 60 to 10080' });
    expect((await server.inject({ method: 'PUT', url: `/api/sources/${source.id}`, payload: { syncIntervalMin: 30 } })).statusCode).toBe(400);
    expect((await server.inject({ method: 'PUT', url: `/api/sources/${source.id}`, payload: { syncIntervalMin: 60 } })).statusCode).toBe(200);
    // The settings page offers only what is accepted.
    expect((await server.inject({ url: '/api/settings' })).json()).toMatchObject({ sources: [{ sourceId: source.id, minSyncIntervalMin: 60 }] });
  });

  it('list connectors and sources with status, accounts and entry counts', async () => {
    const server = await syncedServer();
    const connectors = (await server.inject({ url: '/api/connectors' })).json() as { connectors: { kind: string }[] };
    expect(connectors.connectors.map((item) => item.kind)).toEqual(['kraken', 'revolutx', 'onekey', 'revolut', 'raiffeisen', 'finanzeninvest']);
    const { sources } = (await server.inject({ url: '/api/sources' })).json() as SourcesResponse;
    expect(sources).toMatchObject([{ id: server.sourceId, status: 'ok', entriesCount: 5, progress: null, lastError: null, accounts: [{ externalId: 'spot', backfillComplete: true }] }]);

    // A provider's pause is a calm 'waiting' with the time of the next try: its pause or the next interval, the later.
    const lastRunAt = getSyncState(server.db, server.sourceId)!.lastRunAt!;
    const message = 'The Bitcoin data service is rate-limiting requests.';
    saveSyncState(server.db, server.sourceId, { lastError: message, retryAt: new Date(Date.parse(lastRunAt) + 30 * 60_000).toISOString() });
    const waiting = ((await server.inject({ url: '/api/sources' })).json() as SourcesResponse).sources[0]!;
    expect(waiting).toMatchObject({ status: 'waiting', lastError: message, nextTryAt: new Date(Date.parse(lastRunAt) + 60 * 60_000).toISOString() });
    saveSyncState(server.db, server.sourceId, { retryAt: null });
    expect(((await server.inject({ url: '/api/sources' })).json() as SourcesResponse).sources[0]).toMatchObject({ status: 'error', nextTryAt: null });
  });

  it('create, update, test, sync and delete a source, with validation', async () => {
    const server = await syncedServer();
    const create = (payload: object) => server.inject({ method: 'POST', url: '/api/sources', payload });
    for (const payload of [
      { kind: 'bank', name: 'X', config: {}, secrets: {} },
      { kind: 'kraken', name: ' ', config: {}, secrets: {} },
      { kind: 'kraken', name: 'X', config: { apiKey: 'leak' }, secrets: {} },
      { kind: 'kraken', name: 'X', config: {}, secrets: { other: 'x' } },
      { kind: 'kraken', name: 'X', config: {}, secrets: {}, syncIntervalMin: 0 },
    ]) {
      expect((await create(payload)).statusCode, JSON.stringify(payload)).toBe(400);
    }
    const { source } = (await create({ kind: 'kraken', name: 'Second', config: {}, secrets: {}, syncIntervalMin: 30 })).json() as SourceResponse;
    // The first sync starts at once, not at the next minute of the scheduler.
    expect(source).toMatchObject({ name: 'Second', status: 'syncing', hasSecret: false, syncIntervalMin: 30, enabled: true, entriesCount: 0 });
    // Default intervals: exchanges every hour, chains every 6 hours.
    expect(((await create({ kind: 'onekey', name: 'Chain', config: {}, secrets: {} })).json() as SourceResponse).source.syncIntervalMin).toBe(360);

    const updated = (await server.inject({ method: 'PUT', url: `/api/sources/${source.id}`, payload: { name: 'Renamed', enabled: false } })).json() as SourceResponse;
    expect(updated.source).toMatchObject({ name: 'Renamed', status: 'disabled' });
    expect((await server.inject({ method: 'PUT', url: `/api/sources/${source.id}`, payload: { config: { apiSecret: 'x' } } })).statusCode).toBe(400);
    expect((await server.inject({ method: 'PUT', url: '/api/sources/nope', payload: { name: 'x' } })).statusCode).toBe(404);

    expect((await server.inject({ method: 'POST', url: `/api/sources/${source.id}/test`, payload: {} })).json()).toEqual({ ok: true, message: 'Demo source (no network)' });
    expect((await server.inject({ method: 'POST', url: `/api/sources/${source.id}/sync`, payload: {} })).json()).toMatchObject({ started: false });
    await server.inject({ method: 'PUT', url: `/api/sources/${source.id}`, payload: { enabled: true } });
    expect((await server.inject({ method: 'POST', url: `/api/sources/${source.id}/sync`, payload: {} })).json()).toEqual({ started: true, message: null });
    await server.sync.idle();
    expect((await server.inject({ method: 'POST', url: '/api/sources/nope/sync', payload: {} })).statusCode).toBe(404);
    // All at once: every source that is switched on and not syncing already.
    expect((await server.inject({ method: 'POST', url: '/api/sync', payload: {} })).json()).toEqual({ started: 3 });
    await server.sync.idle();
    await server.inject({ method: 'PUT', url: `/api/sources/${source.id}`, payload: { enabled: false } });
    expect((await server.inject({ method: 'POST', url: '/api/sync', payload: {} })).json()).toEqual({ started: 2 });
    await server.sync.idle();

    expect((await server.inject({ method: 'DELETE', url: `/api/sources/${source.id}`, payload: {} })).json()).toEqual({ ok: true });
    expect(getSource(server.db, source.id)).toBeNull();
    expect((await server.inject({ method: 'DELETE', url: `/api/sources/${source.id}`, payload: {} })).statusCode).toBe(404);
  });

  it('refuse API keys without a master key', async () => {
    const server = await testServer({ masterKey: null });
    const response = await server.inject({ method: 'POST', url: '/api/sources', payload: { kind: 'kraken', name: 'K', config: {}, secrets: { apiKey: 'key-value-1' } } });
    expect(response.statusCode).toBe(400);
    expect(response.json().message).toMatch(/WV_MASTER_KEY_FILE/);
  });
});

describe('settings and reconciliation', () => {
  it('update asset mappings and hidden flags, then refresh prices', async () => {
    const server = await syncedServer();
    server.prices.calls.length = 0;
    const response = await server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload: { coingeckoId: 'bitcoin', hidden: true } });
    expect(response.json()).toMatchObject({ assetId: 'BTC', coingeckoId: 'bitcoin', hidden: true, unpriced: false });
    expect(getAsset(server.db, 'BTC')).toMatchObject({ hidden: true, priceRef: { coingeckoId: 'bitcoin' } });
    await vi.waitFor(() => expect(server.prices.calls).toEqual(['daily']));
    await server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload: { coingeckoId: null } });
    expect(getAsset(server.db, 'BTC')!.priceRef).toBeNull();
    expect((await server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload: { coingeckoId: 'Bad Id' } })).statusCode).toBe(400);
    expect((await server.inject({ method: 'PUT', url: '/api/settings/assets/NOPE', payload: { hidden: true } })).statusCode).toBe(404);

    const settings = (await server.inject({ url: '/api/settings' })).json() as SettingsResponse;
    expect(settings.sources).toMatchObject([{ sourceId: server.sourceId, name: 'Kraken', enabled: true }]);
    expect(settings.about).toMatchObject({ demo: false });
    expect(settings.assets.find((asset) => asset.assetId === 'CHF')!.unpriced).toBe(false);
  });

  it('show where each price comes from: the user mapping, a source found by the server, or why there is none', async () => {
    const server = await syncedServer();
    setAutoPrice(server.db, 'BTC', {
      ref: { markets: [{ venue: 'binance', symbol: 'BTCUSDT', quote: 'USDT' }] },
      note: 'Revolut X BTC-USD left out: its price is more than 10 % away from Binance BTCUSDT.',
      resolvedAt: '2026-03-10T00:00:00.000Z',
      withCoingecko: false,
      heldOn: ['kraken'],
      settled: true,
    });
    const row = async (assetId: string) => ((await server.inject({ url: '/api/settings' })).json() as SettingsResponse).assets.find((asset) => asset.assetId === assetId)!;
    // No CoinGecko key in this config: the registry's CoinGecko id is not asked, so it is not listed.
    expect(await row('BTC')).toMatchObject({ priceOrigin: 'auto', priceSources: ['Binance BTCUSDT'], priceNote: expect.stringContaining('left out') });
    await server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload: { coingeckoId: 'bitcoin' } });
    // Without a key a CoinGecko mapping prices nothing, and the row says so.
    expect(await row('BTC')).toMatchObject({ priceOrigin: 'manual', coingeckoId: 'bitcoin', priceNote: expect.stringContaining('no CoinGecko key is set') });
    // An asset that no entry uses (USD here; CHF.HOLD after it was mapped to CHF) is not listed.
    expect(await row('USD')).toBeUndefined();
  });

  it('drop the prices of an old price source at once, also for a hidden asset, and refresh an asset shown again', async () => {
    const server = await syncedServer();
    const put = (payload: object) => server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload });
    const btcPrices = () => listDailyPrices(server.db, { assetIds: ['BTC'] }).length;
    expect(btcPrices()).toBeGreaterThan(0);
    // The same source as the registry's (bitcoin): the prices stay.
    await put({ coingeckoId: 'bitcoin', hidden: true });
    expect(btcPrices()).toBeGreaterThan(0);
    // Another coin while hidden (the price service skips hidden assets): the old prices go now.
    fakeInputs.length = 0;
    await put({ coingeckoId: 'wrapped-bitcoin' });
    expect(btcPrices()).toBe(0);
    // Recomputed before the answer, without the old prices: past days and today agree while new prices load.
    expect(fakeInputs.length).toBeGreaterThan(0);
    expect(fakeInputs[0]!.prices.some((price) => price.assetId === 'BTC')).toBe(false);
    await server.sync.idle();
    server.prices.calls.length = 0;
    await put({ hidden: false });
    await vi.waitFor(() => expect(server.prices.calls).toEqual(['daily']));
  });

  it('save a mapping change and fetch the new prices also when the recompute right after it fails', async () => {
    const server = await syncedServer();
    vi.spyOn(server.sync, 'recompute').mockRejectedValueOnce(new Error('engine broke'));
    const refresh = vi.spyOn(server.sync, 'refreshAndRecompute');
    const response = await server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload: { coingeckoId: 'wrapped-bitcoin' } });
    expect(response.statusCode).toBe(200);
    expect(getAsset(server.db, 'BTC')!.priceRef).toEqual({ coingeckoId: 'wrapped-bitcoin' });
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it('keep the fixed demo prices when a mapping changes in demo mode (the demo never fetches prices)', async () => {
    const server = await syncedServer({ demo: true });
    const before = listDailyPrices(server.db, { assetIds: ['BTC'] }).length;
    expect(before).toBeGreaterThan(0);
    await server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload: { coingeckoId: 'wrapped-bitcoin' } });
    expect(listDailyPrices(server.db, { assetIds: ['BTC'] })).toHaveLength(before);
  });

  it('reports the reconciliation and its drift as a warning', async () => {
    const server = await syncedServer();
    const { rows } = (await server.inject({ url: '/api/reconciliation' })).json() as { rows: { symbol: string; status: string }[] };
    expect(rows.map((row) => [row.symbol, row.status])).toEqual([
      ['BTC', 'ok'],
      ['CHF', 'ok'],
    ]);
    const demo = await testServer();
    await seedDemo(demo.db);
    const overview = (await demo.inject({ url: '/api/overview' })).json() as OverviewResponse;
    expect(overview.warnings.map((warning) => warning.kind)).toEqual(expect.arrayContaining(['reconciliation', 'sync_failed']));
    // A short percent, not two long quantities.
    expect(overview.warnings.find((warning) => warning.kind === 'reconciliation')!.message).toBe('Kraken DOT: computed 1.19 % below reported.');
  }, 20_000);

  it('describes a drift as a percent of the reported balance, like the Reconciliation page', () => {
    expect(driftText({ computed: '202', reported: '200' })).toBe('computed 1.00 % above reported');
    expect(driftText({ computed: '5', reported: '0' })).toBe('reported 0, computed 5');
  });
});

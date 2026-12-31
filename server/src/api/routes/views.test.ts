// Views: the fixed groups add up to "All", taking something out gives the numbers of the filter in Settings, nothing
// of it reaches "All" or the tax report, and saved views are the same on every device.
import { beforeAll, describe, expect, it } from 'vitest';
import type { AssetDetailResponse, AssetsResponse, InvestmentsResponse, OverviewResponse, TransactionsResponse, ViewQuery, ViewsResponse } from '@wealthview/shared';
import { API_ROUTES, buildQuery, VIEW_GROUPS, viewQuery, type ViewFilter } from '@wealthview/shared';
import { seedDemo } from '../../demo/seed';
import { demoSources } from '../../demo/story';
import { upsertDailyPrices } from '../../db/repo/prices';
import { dayOf } from '../../prices/util';
import { recomputeAll } from '../../sync/recompute';
import { buildTaxReport } from '../../tax/report';
import { createTestServer } from '../../testServer';
import { gainBy, loadPortfolio } from './portfolio';
import { movedOutside } from './testing';

const PAGES = ['overview', 'investments', 'money', 'assets'] as const;
type Server = Awaited<ReturnType<typeof createTestServer>>;

async function demoServer(): Promise<Server> {
  const server = await createTestServer();
  await seedDemo(server.db);
  // A bank with money and a depot with a fund, made of what the demo has.
  server.db.prepare("UPDATE account SET type = 'bank' WHERE source_id = ? ").run(demoSources.revolutx.id);
  server.db.prepare("UPDATE asset SET kind = 'fund' WHERE id = 'ADA'").run();
  recomputeAll(server.db, dayOf(server.config.now()));
  return server;
}
const get = async <T>(server: Server, url: string) => (await server.inject({ url })).json() as T;
const all = (server: Server, query: object) => Promise.all(PAGES.map((page) => get<Record<string, unknown>>(server, `${API_ROUTES[page].path}${buildQuery(query)}`)));
const withoutBtc: ViewFilter = { group: null, without: ['asset:BTC'] };

describe('views', () => {
  let server: Server;
  beforeAll(async () => {
    server = await demoServer();
  });

  it.each(['CHF', 'USD'])('the fixed groups add up to everything, in %s', async (currency) => {
    const total = await get<OverviewResponse>(server, `/api/overview?currency=${currency}`);
    const groups = await Promise.all(VIEW_GROUPS.map((group) => get<OverviewResponse>(server, `/api/overview?currency=${currency}&group=${group}`)));
    expect(groups.every((answer) => answer.tiles.netWorth > 0)).toBe(true);
    const sum = (value: (answer: OverviewResponse) => number) => groups.reduce((rest, answer) => rest + value(answer), 0);
    expect(sum((answer) => answer.tiles.netWorth)).toBeCloseTo(total.tiles.netWorth, 6);
    expect(sum((answer) => answer.tiles.changeToday.value!)).toBeCloseTo(total.tiles.changeToday.value!, 6);
    expect(groups.map((answer) => answer.view)).toEqual(VIEW_GROUPS.map((group) => ({ group, without: [] })));
    expect(total.view).toBeUndefined();
    expect(groups[2]!.allocationByAsset.map((row) => row.key)).toEqual(['ADA']);
    // What the user is warned about does not depend on the view.
    for (const answer of groups) expect(answer.warnings).toEqual(total.warnings);
  });

  it('without a coin or a source every page shows the numbers of the filter in Settings, and "All" stays as it was', async () => {
    const hidden = await demoServer();
    const before = await all(server, { currency: 'CHF' });
    const cases: [ViewFilter, string][] = [
      [withoutBtc, '/api/settings/assets/BTC'],
      [{ group: null, without: [`source:${demoSources.kraken.id}`] }, `/api/settings/sources/${demoSources.kraken.id}`],
    ];
    for (const [view, setting] of cases) {
      await hidden.inject({ method: 'PUT', url: setting, payload: { hidden: true } });
      const range = { currency: 'CHF', range: '1Y' };
      const [seen, expected] = await Promise.all([all(server, { ...range, ...viewQuery(view) }), all(hidden, range)]);
      seen.forEach((answer, index) => {
        const { view: shown, warnings: _all, ...numbers } = answer;
        const { hidden: names, warnings: _own, ...same } = expected[index]!;
        // Investments and Money are views of their own.
        if (['overview', 'assets'].includes(PAGES[index]!)) expect(shown, PAGES[index]).toMatchObject({ without: [{ key: view.without[0] }] });
        // Only the line of a view has another name.
        const renamed = JSON.parse(JSON.stringify(same).replace('"label":"Net worth"', '"label":"Value"')) as object;
        expect({ ...numbers, hidden: names }, PAGES[index]).toEqual({ ...renamed, hidden: names });
      });
      await hidden.inject({ method: 'PUT', url: setting, payload: { hidden: false } });
    }
    expect(await all(server, { currency: 'CHF' })).toEqual(before);
  }, 30_000);

  it('splits the gain of today and of all time over the coins', async () => {
    const { tiles, allocationByAsset } = await get<OverviewResponse>(server, '/api/overview?currency=CHF');
    const p = loadPortfolio(server.db, 'CHF', server.config.now());
    const byAsset = gainBy(p, { from: p.firstDay, to: p.today }, (row) => row.assetId);
    const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
    const held = new Set((await get<AssetsResponse>(server, '/api/assets')).rows.map((row) => row.assetId));
    // Money is a row per account.
    expect(allocationByAsset.some((row) => row.account !== null)).toBe(true);
    expect(sum(allocationByAsset.map((row) => row.gain))).toBeCloseTo(sum([...byAsset].filter(([assetId]) => held.has(assetId)).map(([, gain]) => gain)), 6);
    expect(allocationByAsset.reduce((sum, row) => sum + row.gainToday, 0)).toBeCloseTo(tiles.changeToday.value!, 0);
  });

  it('never touches the tax report', async () => {
    const now = server.config.now();
    const before = JSON.stringify(buildTaxReport(server.db, 2025, now, null));
    await all(server, viewQuery(withoutBtc));
    expect(JSON.stringify(buildTaxReport(server.db, 2025, now, null))).toBe(before);
  });

  it('follows new entries', async () => {
    const fresh = await demoServer();
    const url = `/api/assets${buildQuery(viewQuery({ group: 'crypto', without: ['asset:BTC'] }))}`;
    const eth = async () => (await get<AssetsResponse>(fresh, url)).rows.find((row) => row.assetId === 'ETH')!.quantity;
    const before = Number(await eth());
    fresh.db.prepare("UPDATE entry SET amount = '100' WHERE id = (SELECT id FROM entry WHERE asset_id = 'ETH' AND kind = 'income' LIMIT 1)").run();
    recomputeAll(fresh.db, dayOf(fresh.config.now()));
    expect(Number(await eth())).toBeGreaterThan(before + 90);
  });

  it('counts with the prices, the day and the entries of "All", also after new prices, during a sync and past midnight', async () => {
    const fresh = await createTestServer();
    await seedDemo(fresh.db);
    const now = fresh.config.now();
    // Bought today: the deposit keeps the price it was counted with.
    fresh.db.prepare("UPDATE entry SET time = ? WHERE id = (SELECT id FROM entry WHERE kind = 'deposit' ORDER BY time DESC LIMIT 1)").run(now.toISOString());
    recomputeAll(fresh.db, dayOf(now));
    // Every coin of the demo is crypto: the same holdings, so the same numbers.
    const pages = async () => {
      const [everything, crypto] = await Promise.all([all(fresh, { currency: 'CHF' }), all(fresh, { currency: 'CHF', group: 'crypto' })]);
      const plain = (answers: Record<string, unknown>[]) => JSON.parse(JSON.stringify(answers).replaceAll('"label":"Net worth"', '"label":"Value"')) as unknown;
      expect(plain(crypto.map(({ view: _view, ...rest }) => rest))).toEqual(plain(everything));
      return JSON.stringify(everything);
    };
    const before = await pages();
    fresh.db.prepare('UPDATE price_latest SET chf = chf * 1.03 WHERE asset_id <> ?').run('USD');
    const after = await pages();
    expect(after).not.toBe(before);
    // A running sync stored a new entry already.
    fresh.db.prepare("INSERT INTO entry (id, account_id, external_id, time, group_id, kind, asset_id, amount) SELECT 'new', account_id, 'new', time, 'new', kind, asset_id, '9' FROM entry WHERE kind = 'deposit' AND asset_id = 'BTC' LIMIT 1").run();
    await pages();
    Object.assign(fresh.config, { now: () => new Date(now.getTime() + 20 * 3_600_000) });
    expect(await pages()).not.toBe(after);
  });

  it('lists money from outside of the view as the deposits its gains count', async () => {
    const view: ViewFilter = { group: null, without: [`source:${demoSources.kraken.id}`] };
    const query = { currency: 'CHF', ...viewQuery(view) };
    const { deposited } = movedOutside(server.db, server.config.now(), view);
    const { rows } = await get<TransactionsResponse>(server, `/api/transactions${buildQuery({ ...query, kind: 'deposit', limit: 500 })}`);
    expect(rows.reduce((sum, row) => sum + (row.value ?? 0), 0)).toBeCloseTo(deposited, 0);
    const csv = (await server.inject({ url: `${API_ROUTES.transactionsCsv.path}${buildQuery({ ...query, kind: 'deposit' })}` })).body;
    expect(csv.trim().split('\n')).toHaveLength(rows.length + 1);
  });

  it('shows nothing for days before the first entry of the view, instead of an error', async () => {
    const { range } = await get<OverviewResponse>(server, '/api/overview?group=funds');
    const { range: whole } = await get<OverviewResponse>(server, '/api/overview');
    expect(range.from > whole.from).toBe(true);
    const query = buildQuery({ group: 'funds', range: 'custom', from: whole.from, to: whole.from });
    for (const page of PAGES) expect((await server.inject({ url: `${API_ROUTES[page].path}${query}` })).statusCode, page).toBe(200);
    expect((await get<OverviewResponse>(server, `/api/overview${query}`)).tiles.changeRange.value).toBe(0);
  });

  it('limits the transactions, and still opens the page of an asset outside of the view', async () => {
    const query = buildQuery({ ...viewQuery(withoutBtc), limit: 500 });
    const { rows, total } = await get<TransactionsResponse>(server, `/api/transactions${query}`);
    const everything = await get<TransactionsResponse>(server, '/api/transactions');
    expect(total).toBeLessThan(everything.total);
    expect(rows.some((row) => row.assetId === 'BTC')).toBe(false);
    const btc = await get<AssetDetailResponse>(server, `/api/assets/BTC${buildQuery(viewQuery(withoutBtc))}`);
    expect(btc.view).toBeUndefined();
    expect(btc.asset.value).toBeGreaterThan(0);
    const investments = await get<InvestmentsResponse>(server, `/api/investments${buildQuery(viewQuery(withoutBtc))}`);
    expect(investments.rows.some((row) => row.assetId === 'BTC')).toBe(false);
  });

  it('names who the prices of each group come from', async () => {
    upsertDailyPrices(server.db, [{ assetId: 'ADA', day: '2015-01-01', chf: 1, provider: 'coingecko:history' }]);
    const { priceSources } = await get<ViewsResponse>(server, '/api/views');
    expect(priceSources).toEqual({ crypto: [], bank: [], funds: ['CoinGecko'] });
  });

  it('saves, renames and deletes views', async () => {
    const views = async () => get<ViewsResponse>(server, '/api/views');
    const send = (method: 'POST' | 'PUT' | 'DELETE', payload: object, id = '') => server.inject({ method, url: `/api/views${id && `/${id}`}`, payload });
    expect(await views()).toMatchObject({ groups: [...VIEW_GROUPS], saved: [] });
    const saved = (await send('POST', { name: ' Without BTC ', ...withoutBtc })).json() as ViewsResponse;
    expect(saved.saved).toEqual([{ id: expect.any(String) as string, name: 'Without BTC', ...withoutBtc }]);
    const { id } = saved.saved[0]!;
    for (const name of ['', 'Crypto', 'without btc', 'x'.repeat(41)]) expect((await send('POST', { name, ...withoutBtc })).statusCode, name).toBe(400);
    expect((await send('POST', { name: 'Twice', ...withoutBtc })).statusCode).toBe(400);
    expect((await send('POST', { name: 'Everything', group: null, without: [] })).statusCode).toBe(400);
    expect(((await send('PUT', { name: 'Coins' }, id)).json() as ViewsResponse).saved[0]!.name).toBe('Coins');
    expect(((await get<{ views: ViewsResponse }>(server, '/api/boot')).views).saved[0]!.name).toBe('Coins');
    expect((await send('PUT', { name: 'Coins' }, 'nope')).statusCode).toBe(404);
    expect(((await send('DELETE', {}, id)).json() as ViewsResponse).saved).toEqual([]);
  });

  it.each<ViewQuery | { group: string } | { without: string }>([{ group: 'gold' }, { without: 'BTC' }, { without: '["BTC"]' }, { without: '{}' }])('refuses %j', async (query) => {
    expect((await server.inject({ url: `/api/overview${buildQuery(query)}` })).statusCode).toBe(400);
  });
});

it('counts money written down by hand as money at a bank, and coins written down by hand as coins', async () => {
  const server = await createTestServer();
  const add = (asset: object, quantity: string) =>
    server.inject({ method: 'POST', url: API_ROUTES.createManualEntry.path, payload: { localTime: '2026-01-05T00:00', kind: 'deposit', account: { newName: 'At home' }, asset, quantity, chfValue: null, note: null } });
  expect((await add({ newSymbol: 'CHF' }, '500')).statusCode).toBe(200);
  const worth = async (group: string) => (await get<OverviewResponse>(server, `/api/overview?currency=CHF&group=${group}`)).tiles.netWorth;
  expect([await worth('bank'), await worth('crypto')]).toEqual([500, 0]);
  expect((await add({ newSymbol: 'BTC' }, '1')).statusCode).toBe(200);
  expect((await get<ViewsResponse>(server, API_ROUTES.views.path)).groups).toEqual(['crypto', 'bank']);
});

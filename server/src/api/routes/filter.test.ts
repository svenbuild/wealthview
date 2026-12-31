// The filter: hidden sources and assets leave every statistic (the engine runs without them), not the tax report.
import { describe, expect, it } from 'vitest';
import type { AssetsResponse, OverviewResponse, SettingsResponse } from '@wealthview/shared';
import { seedDemo } from '../../demo/seed';
import { demoSources } from '../../demo/story';
import { dayOf } from '../../prices/util';
import { engineInputs, recomputeAll, twoSided } from '../../sync/recompute';
import { buildTaxReport } from '../../tax/report';
import { createTestServer } from '../../testServer';

describe('filter', () => {
  it('leaves a hidden source and a hidden asset out of the numbers, and keeps them in the tax report', async () => {
    const server = await createTestServer();
    await seedDemo(server.db);
    const now = server.config.now();
    recomputeAll(server.db, dayOf(now));
    const overview = async () => (await server.inject({ method: 'GET', url: '/api/overview?currency=CHF' })).json() as OverviewResponse;
    const taxWealth = () => buildTaxReport(server.db, 2025, now, null).totals.wealthChf;
    const before = await overview();
    const wealth = taxWealth();
    const kraken = before.allocationBySource.find((row) => row.label === 'Kraken')!.value!;

    const trades = () => engineInputs(server.db, dayOf(now))[0]!.entries.filter((entry) => entry.kind === 'trade').length;
    const allTrades = trades();
    const hidden = await server.inject({ method: 'PUT', url: `/api/settings/sources/${demoSources.kraken.id}`, payload: { hidden: true } });
    expect((hidden.json() as SettingsResponse).sources.find((row) => row.sourceId === demoSources.kraken.id)!.hidden).toBe(true);
    const withoutKraken = await overview();
    expect(withoutKraken.allocationBySource.some((row) => row.label === 'Kraken')).toBe(false);
    expect(withoutKraken.hidden).toEqual(['Kraken']);
    // Coins Kraken sent to the wallet stay, now as deposits from outside: the drop is at most Kraken's own holdings.
    expect(withoutKraken.tiles.netWorth).toBeLessThan(before.tiles.netWorth);
    expect(withoutKraken.tiles.netWorth).toBeGreaterThanOrEqual(before.tiles.netWorth - kraken - 0.01);
    expect(taxWealth()).toBeCloseTo(wealth, 6);
    // Kraken's trades leave too.
    expect(trades()).toBeLessThan(allTrades);

    await server.inject({ method: 'PUT', url: `/api/settings/sources/${demoSources.kraken.id}`, payload: { hidden: false } });
    await server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload: { hidden: true } });
    const withoutBtc = await overview();
    expect(withoutBtc.allocationByAsset.some((row) => row.label === 'BTC')).toBe(false);
    expect(withoutBtc.hidden).toEqual(['BTC']);
    // The CHF that paid for BTC left as a withdrawal: no unvalued trade, so CHF stays complete.
    const assets = (await server.inject({ method: 'GET', url: '/api/assets?currency=CHF' })).json() as AssetsResponse;
    expect(assets.rows.find((row) => row.assetId === 'CHF')!.incomplete).toBe(false);
    // Those payments are adjustments, so the transfer matcher never pairs them with an unrelated deposit.
    const { entries } = engineInputs(server.db, dayOf(now))[0]!;
    expect(entries.some((entry) => entry.assetId === 'CHF' && entry.kind === 'adjustment')).toBe(true);
    expect(entries.filter((entry) => entry.kind === 'trade').every((entry) => entry.assetId !== 'BTC')).toBe(true);
    expect(withoutBtc.tiles.netWorth).toBeLessThan(before.tiles.netWorth);
    expect(taxWealth()).toBeCloseTo(wealth, 6);

    await server.inject({ method: 'PUT', url: '/api/settings/assets/BTC', payload: { hidden: false } });
    expect((await overview()).tiles.netWorth).toBeCloseTo(before.tiles.netWorth, 6);
    expect((await server.inject({ method: 'PUT', url: '/api/settings/sources/nope', payload: { hidden: true } })).statusCode).toBe(404);
  }, 30_000);

  it('keeps a trade that lost only its fee leg', () => {
    const leg = (kind: string, amount: string) => ({ kind, amount });
    // BTC bought with CHF, the BNB fee hidden: both trade sides are still there.
    expect(twoSided([leg('trade', '-1000'), leg('trade', '0.01')])).toBe(true);
    // BTC hidden: only the CHF side is left.
    expect(twoSided([leg('trade', '-1000'), leg('fee', '-1')])).toBe(false);
  });
});

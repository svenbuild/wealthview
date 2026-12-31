// What the range pills show: every preset range at once, with the numbers of asking for each range on its own.
import { expect, it } from 'vitest';
import { PRESET_RANGES, type AssetDetailResponse, type AssetsResponse, type OverviewResponse } from '@wealthview/shared';
import { seedDemo } from '../../demo/seed';
import { dayOf } from '../../prices/util';
import { recomputeAll } from '../../sync/recompute';
import { createTestServer } from '../../testServer';

it('sends the gain of every range and what the range pills of an asset show, the same as asking for each range', async () => {
  const server = await createTestServer();
  await seedDemo(server.db);
  recomputeAll(server.db, dayOf(server.config.now()));
  const get = async <T>(url: string) => (await server.inject({ url })).json() as T;
  for (const currency of ['CHF', 'USD']) {
    const { ranges } = await get<OverviewResponse>(`/api/overview?currency=${currency}`);
    const detail = await get<AssetDetailResponse>(`/api/assets/ETH?currency=${currency}`);
    for (const key of PRESET_RANGES) {
      const { changeRange } = (await get<OverviewResponse>(`/api/overview?currency=${currency}&range=${key}`)).tiles;
      expect(ranges[key], key).toEqual({ value: changeRange.value, pctOfMoneyIn: changeRange.pctOfMoneyIn });
      const same = await get<AssetDetailResponse>(`/api/assets/ETH?currency=${currency}&range=${key}`);
      expect(same.priceChanges, key).toEqual(detail.priceChanges);
    }
    expect(detail.priceChanges['1W']).toBeCloseTo(detail.asset.change7d!, 10);
    expect(detail.priceChanges['1Y']).toBeCloseTo(detail.asset.change1y!, 10);
  }
  const rows = (await get<AssetsResponse>('/api/assets?currency=CHF')).rows.filter((row) => !row.account);
  const overview = await get<OverviewResponse>('/api/overview?currency=CHF');
  expect(overview.allocationByAsset[0]).toMatchObject({ key: rows[0]!.assetId, name: rows[0]!.name, pct: rows[0]!.gain.pct });
  // The assets before and after one follow the list of Assets, without the accounts.
  const at = (index: number) => (rows[index] ? { assetId: rows[index].assetId, symbol: rows[index].symbol } : null);
  for (const index of [0, 1, rows.length - 1]) {
    expect(await get<AssetDetailResponse>(`/api/assets/${rows[index]!.assetId}?currency=CHF`)).toMatchObject({ previous: at(index - 1), next: at(index + 1) });
  }
  // "All" counts from the first known price, also when the first days have none.
  server.db.prepare("DELETE FROM price_daily WHERE asset_id = 'ETH' AND day < '2025-01-01'").run();
  recomputeAll(server.db, dayOf(server.config.now()));
  const { asset, priceChart, priceChanges } = await get<AssetDetailResponse>('/api/assets/ETH?currency=CHF&range=ALL');
  const first = priceChart.series.find((line) => line.key === 'price')!.values.find((price) => price !== null)!;
  expect(priceChart.days[0]! < '2025-01-01').toBe(true);
  expect(priceChanges.ALL).toBeCloseTo(asset.price! / first - 1, 6);
});

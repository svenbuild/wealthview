// Static web mocks (DESIGN.md 7.1): every GET DTO of the real demo server (seed, engine, API), in both display
// currencies and, for the routes with market prices, in the mixed mode.
// `npm run mocks` writes them to web/src/api/mock/; mocks.test.ts fails when they are out of date.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_ROUTES, DISPLAY_CURRENCIES } from '@wealthview/shared';
import { DEMO_NOW, loadConfig } from '../config';
import { openDatabase, runMigrations } from '../db/db';
import { generateMasterKey } from '../secrets/index';
import { dayOf } from '../prices/util';
import { recomputeAll } from '../sync/recompute';
// The test server is the full server with a session, which is what a mock generator needs too.
import { createTestServer } from '../testServer';
import { seedDemo } from './seed';
import { demoAccountId } from './story';

/** Routes whose answer depends on the display currency (one file per currency). */
const CURRENCY_MOCKS = [
  'overview',
  'assets',
  'assetDetail',
  'accountDetail',
  'transactions',
  'operations',
  'investments',
  'money',
  'transferReview',
] as const;
/** Routes with market prices: a third file for the mixed mode (prices in USD, amounts in CHF), named `<route>.MIXED`. */
const MIXED_MOCKS = ['overview', 'assets', 'assetDetail'] as const;
const SINGLE_MOCKS = ['sources', 'connectors', 'reconciliation', 'settings', 'androidManifest', 'twoFactor', 'security', 'logos', 'manualOptions', 'categories', 'plan', 'unknownShops'] as const;

/** The asset of the asset detail mock. */
const DETAIL_ASSET = 'BTC';

const urlOf = (name: (typeof CURRENCY_MOCKS)[number] | (typeof SINGLE_MOCKS)[number]) => API_ROUTES[name].path.replace(':accountId/:assetId', `${demoAccountId('kraken', 'spot')}/CHF`).replace(':assetId', DETAIL_ASSET);

/** File name (without .json) to content: the demo database as the demo server builds it, asked through the real routes. */
export async function buildMocks(): Promise<Record<string, unknown>> {
  const db = openDatabase(':memory:');
  runMigrations(db);
  await seedDemo(db);
  recomputeAll(db, dayOf(DEMO_NOW));
  // A fresh, empty data folder, so the backup status is the same on every machine.
  const dataDir = mkdtempSync(join(tmpdir(), 'wealthview-mocks-'));
  const config = loadConfig({ WV_DEMO: '1', WV_DATA_DIR: dataDir });
  // A throwaway master key like the demo server (main.ts), so two-factor login shows as available.
  const server = await createTestServer({ db, config, masterKey: generateMasterKey() });
  const get = async (url: string) => {
    const response = await server.inject({ url });
    if (response.statusCode !== 200) throw new Error(`${url} answered ${response.statusCode}: ${response.body}`);
    return response.json() as unknown;
  };
  const files: Record<string, unknown> = {};
  try {
    for (const currency of DISPLAY_CURRENCIES) {
      for (const name of CURRENCY_MOCKS) files[`${name}.${currency}`] = await get(`${urlOf(name)}?currency=${currency}`);
    }
    for (const name of MIXED_MOCKS) files[`${name}.MIXED`] = await get(`${urlOf(name)}?currency=CHF&priceCurrency=USD`);
    for (const name of SINGLE_MOCKS) files[name] = await get(urlOf(name));
  } finally {
    await server.app.close();
    db.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
  return files;
}

// The demo people look at: every page has something to show, nothing is wrong, and it is the same at every start.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { MoneyResponse, OverviewResponse, PlanResponse, ReconciliationResponse, SettingsResponse, SourcesResponse, TaxDocumentsResponse, TaxStatusResponse } from '@wealthview/shared';
import { DEMO_NOW } from '../config';
import { openDatabase, runMigrations, type Db } from '../db/db';
import { generateMasterKey } from '../secrets/index';
import { recomputeAll } from '../sync/recompute';
import { createTestServer } from '../testServer';
import { fullDemoConnectors, seedHousehold } from './full';
import { seedDemo } from './seed';

const masterKey = generateMasterKey();
async function filled(): Promise<Db> {
  const db = openDatabase(':memory:');
  runMigrations(db);
  await seedDemo(db);
  await seedHousehold(db, masterKey);
  return db;
}

let db: Db;
let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  db = await filled();
  recomputeAll(db, DEMO_NOW.slice(0, 10));
  server = await createTestServer({ db, masterKey, connectors: fullDemoConnectors });
});
afterAll(() => server.app.close());
const get = async <T>(url: string) => (await server.inject({ url })).json() as T;
const cents = (value: number) => Math.round(value * 100);

/** Every balance a source names is what its entries say. */
async function expectAllRight(): Promise<void> {
  const { rows } = await get<ReconciliationResponse>('/api/reconciliation');
  expect(rows.length).toBeGreaterThan(20);
  expect(rows.filter((row) => row.status !== 'ok').map((row) => [row.sourceName, row.symbol, row.status])).toEqual([]);
  expect((await get<OverviewResponse>('/api/overview')).warnings).toEqual([]);
}

describe('the full demo', () => {
  it('has no warning, healthy sources and a sum of all its parts', async () => {
    await expectAllRight();
    const overview = await get<OverviewResponse>('/api/overview');
    expect(cents(overview.allocationByAsset.reduce((sum, row) => sum + (row.value ?? 0), 0))).toBe(cents(overview.tiles.netWorth!));
    expect((await get<SettingsResponse>('/api/settings')).assets.filter((asset) => asset.unpriced)).toEqual([]);
    const { sources } = await get<SourcesResponse>('/api/sources');
    expect(sources.map((source) => [source.name, source.status, source.notes])).toEqual(['Kraken', 'OneKey', 'Revolut X', 'Finanzen Invest', 'Raiffeisen', 'Revolut'].map((name) => [name, 'ok', []]));
  });

  it('shows where the money went, in every month and every category', async () => {
    const all = await get<MoneyResponse>('/api/money');
    expect(all.monthly.filter((month) => month.in > 5000 && month.out > 2500)).toHaveLength(36);
    // Every shop is sorted.
    expect((await get<MoneyResponse>('/api/money')).spending.map((row) => row.category)).not.toContain('other');
    const year = await get<MoneyResponse>('/api/money?range=1Y');
    expect(new Set(year.spending.map((row) => row.category))).toEqual(new Set(['food', 'transport', 'shopping', 'subscriptions', 'leisure', 'fixed', 'people', 'cash']));
  });

  it('has a plan with money left, goals, costs and reports, and asks nothing', async () => {
    const plan = await get<PlanResponse>('/api/plan');
    expect([plan.ready, plan.questions, plan.coming.filter((row) => row.short)]).toEqual([true, [], []]);
    expect(plan.month.left).toBeGreaterThan(1000);
    expect(plan.month.fixed.open).toBeGreaterThan(1000);
    expect(plan.costs.length).toBeGreaterThanOrEqual(10);
    expect(plan.costs.find((cost) => cost.name === 'Filmabend')).toMatchObject({ amount: 18.9, before: 15.9 });
    expect(plan.suggestions.map((item) => item.name)).toEqual(['Musterbote Digital Abo']);
    expect(plan.savings.goals.map((goal) => [goal.name, goal.saved >= goal.target])).toEqual([['Safety net', false], ['New bike', true], ['Three weeks in Norway', false]]);
    expect(cents(plan.savings.goals.reduce((sum, goal) => sum + goal.saved, plan.savings.taxes.saved))).toBe(cents(plan.savings.balance));
    expect(plan.reports.length).toBeGreaterThan(30);
  });

  it('has papers that open, a person and the list of banks and funds for the taxes', async () => {
    const { documents } = await get<TaxDocumentsResponse>('/api/tax/2025/documents');
    expect(documents.map((paper) => paper.fileName)).toEqual(['Lohnausweis_2025.pdf', 'Krankenkasse_2025.pdf', 'Weiterbildung_Projektleitung_2025.pdf', 'Spende_Bergrettung_2025.pdf']);
    const file = await server.inject({ url: `/api/tax/documents/${documents[0]!.id}/file` });
    expect([file.statusCode, file.body.slice(0, 5), file.body.trimEnd().slice(-5)]).toEqual([200, '%PDF-', '%%EOF']);
    const tax = await get<TaxStatusResponse>('/api/tax/2025');
    expect(tax.person.lastName).toBe('Muster');
    expect([tax.bank.securities.length, tax.bank.accounts.length, tax.bank.reload]).toEqual([3, 5, false]);
    // What the bank paid out is what the made-up list says.
    expect(tax.bank.securities.filter((row) => row.received > 0).map((row) => row.received === row.income)).toEqual([true]);
  });

  it('stays right when a visitor syncs everything', async () => {
    const before = db.prepare('SELECT count(*) FROM entry').pluck().get();
    expect((await server.inject({ method: 'POST', url: '/api/sync', payload: {} })).statusCode).toBe(200);
    await expect.poll(async () => (await get<SourcesResponse>('/api/sources')).sources.some((source) => source.status === 'syncing')).toBe(false);
    recomputeAll(db, DEMO_NOW.slice(0, 10));
    expect(db.prepare('SELECT count(*) FROM entry').pluck().get()).toBe(before);
    await expectAllRight();
  });
});

it('is the same at every start', async () => {
  const rows = (of: Db) => of.prepare('SELECT id, time, kind, asset_id, amount FROM entry ORDER BY id').all();
  expect(rows(await filled())).toEqual(rows(await filled()));
});

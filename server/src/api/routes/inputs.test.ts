// What nobody types into the app, but anybody signed in can send: each is refused in plain words, never a broken answer.
import { afterAll, beforeAll, expect, it } from 'vitest';
import type { TransactionsResponse } from '@wealthview/shared';
import { openDatabase, runMigrations } from '../../db/db';
import { seedDemo } from '../../demo/seed';
import { generateMasterKey } from '../../secrets/index';
import { createTestServer } from '../../testServer';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeAll(async () => {
  const db = openDatabase(':memory:');
  runMigrations(db);
  await seedDemo(db);
  server = await createTestServer({ db, masterKey: generateMasterKey() });
});
afterAll(() => server.app.close());

/** Makes String() throw. */
const ODD = { toString: 1 };

it('takes a name that is twice in the address once', async () => {
  for (const path of ['transactions', 'operations', 'transactions/export.csv']) for (const key of ['q', 'source', 'account', 'asset']) expect((await server.inject({ url: `/api/${path}?${key}=a&${key}=b` })).statusCode, `${path} ${key}`).toBe(200);
  const total = async (query: string) => ((await server.inject({ url: `/api/transactions?${query}` })).json() as TransactionsResponse).total;
  expect(await total('asset=ETH&asset=BTC')).toBe(await total('asset=BTC'));
});

it('refuses values of another kind', async () => {
  const cost = { party: null, kind: 'fixed', name: 'Rent', amount: 5, every: 'month', next: '2026-12-01', from: null, until: null, state: 'on' };
  const paper = await server.inject({ method: 'POST', url: '/api/tax/2025/documents', payload: { kind: 'other', name: 'a', data: Buffer.from('%PDF-1').toString('base64') } });
  const { id } = (paper.json() as { documents: { id: string }[] }).documents[0]!;
  const sent: ['POST' | 'PUT', string, object][] = [
    ...['constructor', '__proto__', ODD].map((every): ['POST', string, object] => ['POST', '/api/plan/costs', { costs: [{ ...cost, every }] }]),
    ['POST', '/api/plan/costs', { costs: [{ ...cost, name: ODD }] }],
    ['PUT', `/api/tax/documents/${id}`, { year: ODD }],
  ];
  for (const [method, url, payload] of sent) expect((await server.inject({ method, url, payload })).statusCode, `${url} ${JSON.stringify(payload)}`).toBe(400);
  for (const payload of [{ outEntryId: ODD, inEntryId: 'a', state: 'rejected' }, { outEntryId: 'a', inEntryId: ODD, state: 'rejected' }]) expect((await server.inject({ method: 'PUT', url: '/api/transfers/links', payload })).statusCode).toBe(404);
});

it('refuses a name of a source or an account that fills pages', async () => {
  const name = 'x'.repeat(101);
  const { id, account } = server.db.prepare("SELECT source.id, account.id AS account FROM source JOIN account ON account.source_id = source.id WHERE source.kind = 'onekey' LIMIT 1").get() as { id: string; account: string };
  expect((await server.inject({ method: 'POST', url: '/api/sources', payload: { kind: 'raiffeisen', name, config: {}, secrets: {} } })).statusCode).toBe(400);
  expect((await server.inject({ method: 'PUT', url: `/api/sources/${id}`, payload: { name } })).statusCode).toBe(400);
  expect((await server.inject({ method: 'PUT', url: `/api/accounts/${account}`, payload: { label: name } })).statusCode).toBe(400);
  expect((await server.inject({ method: 'PUT', url: `/api/accounts/${account}`, payload: { label: 'x'.repeat(100) } })).statusCode).toBe(200);
});

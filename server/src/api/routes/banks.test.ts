// Banks through the API: files, the permission of a bank, what the overview makes of the accounts, the tax report, and
// the bookings of one account for another service. Invented data.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AccountFeedResponse, ImportSourceResponse, OverviewResponse, SourcesResponse, TransactionsResponse, ViewsResponse } from '@wealthview/shared';
import { raiffeisenConnector } from '../../connectors/raiffeisen/index';
import { CONFIG, csvOf, IBANS, mailOf, NAMES, type Line } from '../../connectors/raiffeisen/testing';
import { insertMissingAssets } from '../../db/repo/assets';
import { upsertDailyPrices, upsertLatestPrices } from '../../db/repo/prices';
import { deleteSource, insertSource } from '../../db/repo/sources';
import { fakeConnector, rawEntry, setup } from '../../sync/testing';
import { buildTaxReport } from '../../tax/report';
import { createTestServer } from '../../testServer';
import { movedOutside } from './testing';

const KEY = 'k'.repeat(40);
const folder = mkdtempSync(join(tmpdir(), 'wv-banks-'));
const mails = join(folder, 'mails');
mkdirSync(mails);
writeFileSync(join(folder, 'key'), `${KEY}\n`);
afterAll(() => rmSync(folder, { recursive: true, force: true }));

const NOW = '2026-03-10T12:00:00.000Z';
const PRIVATE: Line[] = [
  { day: '2026-02-25', text: 'Gutschrift Muster AG', amount: 2000 },
  { day: '2026-03-01', text: `Übertrag auf ${IBANS.savings}`, amount: -300 },
  { day: '2026-03-01', text: 'Online Einkauf KRAKEN, 01.03.2026, 10:55, Visa Debit-Nr. xxxx5555', amount: -1020 },
];
const SAVINGS: Line[] = [
  { day: '2026-03-01', text: `Übertrag von ${IBANS.private}`, amount: 300 },
  { day: '2026-03-02', text: 'Gutschrift Oma', amount: 50 },
];
const FUNDS: Line[] = [{ day: '2026-03-02', text: 'Zeichnung 2, Muster Fonds Valoren-Nr. 1234567, Kurs', amount: -200 }];
const FUND = 'ISIN:CH0012345671';

const consent = { url: 'https://bank.example/allow', until: '2026-03-20T00:00:00.000Z' };

async function bankServer() {
  const parts = setup({
    now: NOW,
    connectors: {
      raiffeisen: raiffeisenConnector,
      revolut: {
        ...fakeConnector('revolut', { accounts: [{ externalId: 'main', name: 'Revolut', type: 'bank', chain: null, historyComplete: true }], balances: [], entries: [rawEntry('main', 'gift', '2026-03-03T10:00:00.000Z', 'deposit', 'CHF', '10')] }),
        consent: {
          isSetUp: () => true,
          start: async (_ctx, redirectUrl, state) => `${consent.url}?${new URLSearchParams({ redirectUrl, state }).toString()}`,
          finish: async (_ctx, code) => {
            if (code !== 'good') throw new Error('Refused');
            return { session: 'session-value' };
          },
          validUntil: (secrets) => (secrets.session ? consent.until : null),
        },
      },
    },
  });
  Object.assign(parts.config, { publicUrl: 'https://wealth.example', bankMailDir: mails, feed: { account: NAMES.savings, keyFile: join(folder, 'key') } });
  const server = await createTestServer(parts);
  const source = (id: 'kraken' | 'raiffeisen' | 'revolut', config = {}) => insertSource(parts.db, { id, kind: id, name: id, config, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: NOW });
  source('kraken');
  source('raiffeisen', CONFIG);
  source('revolut');
  insertMissingAssets(parts.db, [{ id: 'BTC', symbol: 'BTC', name: 'Bitcoin', kind: 'crypto', decimals: 8 }]);
  await parts.sync.syncNow('kraken');
  await parts.sync.idle();
  const upload = (name: string, data: Uint8Array | string) => server.inject({ method: 'POST', url: '/api/sources/raiffeisen/import', payload: { name, data: Buffer.from(data).toString('base64') } });
  const get = async <T>(url: string) => (await server.inject({ url })).json() as T;
  return { ...parts, ...server, syncConfig: parts.config, upload, get };
}
type Server = Awaited<ReturnType<typeof bankServer>>;

function addPrices({ db }: Server) {
  const price = (assetId: string, day: string, chf: number) => ({ assetId, day, chf, provider: 'test' });
  upsertDailyPrices(db, [price('BTC', '2026-03-01', 50_000), price('BTC', '2026-03-09', 55_000), price(FUND, '2026-02-20', 100), price(FUND, '2026-03-09', 110), price('USD', '2026-02-01', 0.9)]);
  upsertLatestPrices(db, [{ assetId: 'BTC', chf: 60_000, time: NOW, provider: 'test' }]);
}
async function filled(): Promise<Server> {
  const server = await bankServer();
  for (const [iban, start, lines] of [[IBANS.private, 500, PRIVATE], [IBANS.savings, 600, SAVINGS], [IBANS.funds, 250, FUNDS]] as const) {
    expect((await server.upload('konto.csv', csvOf(iban, start, [...lines]))).statusCode).toBe(200);
  }
  addPrices(server);
  await server.sync.recompute();
  return server;
}

describe('files', () => {
  it('are read once, however often they are sent', async () => {
    const server = await bankServer();
    const file = csvOf(IBANS.private, 500, PRIVATE);
    expect(((await server.upload('konto.csv', file)).json() as ImportSourceResponse).added).toBe(4);
    const again = (await server.upload('konto.csv', file)).json() as ImportSourceResponse;
    expect(again.added).toBe(0);
    expect(again.source).toMatchObject({ entriesCount: 4, accounts: [{ name: NAMES.private, backfillComplete: true }, { name: NAMES.savings }, { name: NAMES.funds }] });
    const connectors = await server.get<{ connectors: { kind: string; readsFiles: boolean }[] }>('/api/connectors');
    expect(connectors.connectors.filter((item) => item.readsFiles).map((item) => item.kind)).toEqual(['raiffeisen']);
  });

  it('that leave days out in between are told, until they come too', async () => {
    const server = await bankServer();
    const notes = async () => (await server.get<SourcesResponse>('/api/sources')).sources.find((item) => item.id === 'raiffeisen')!.notes;
    const parts = [PRIVATE.slice(0, 1), [{ day: '2026-02-27', text: 'Kauf', amount: -40 }], PRIVATE.slice(1)];
    await server.upload('februar.csv', csvOf(IBANS.private, 500, parts[0]!));
    expect(await notes()).toEqual([]);
    await server.upload('maerz.csv', csvOf(IBANS.private, 2460, parts[2]!));
    expect(await notes()).toEqual([`Transactions in ${NAMES.private} are missing between 25.02.2026 and 01.03.2026. Export this period as a CSV file and add it.`]);
    await server.upload('rest.csv', csvOf(IBANS.private, 2500, parts[1]!));
    expect(await notes()).toEqual([]);
  });

  it('of an account in euros count as euros once its currency is set', async () => {
    const server = await bankServer();
    const assets = () => server.db.prepare('SELECT DISTINCT asset_id FROM entry JOIN account ON account.id = entry.account_id WHERE account.external_id = ? UNION ALL SELECT DISTINCT asset_id FROM balance_snapshot JOIN account ON account.id = account_id WHERE external_id = ?').pluck().all(IBANS.savings, IBANS.savings);
    await server.upload('euro.csv', csvOf(IBANS.savings, 600, SAVINGS));
    expect(assets()).toEqual(['CHF', 'CHF']);
    const accounts = CONFIG.accounts.map((account) => (account.iban === IBANS.savings ? { ...account, currency: 'EUR' } : account));
    const answer = await server.inject({ method: 'PUT', url: '/api/sources/raiffeisen', payload: { config: { ...CONFIG, accounts } } });
    expect(answer.statusCode).toBe(200);
    await server.sync.idle();
    expect(assets()).toEqual(['EUR', 'EUR']);
    await server.upload('euro.csv', csvOf(IBANS.savings, 600, [...SAVINGS, { day: '2026-03-03', text: 'Gutschrift Tante', amount: 20 }]));
    expect(assets()).toEqual(['EUR', 'EUR']);
    const wrong = await server.inject({ method: 'PUT', url: '/api/sources/raiffeisen', payload: { config: { ...CONFIG, accounts: [{ ...CONFIG.accounts[0], currency: 'XYZ' }] } } });
    expect([wrong.statusCode, wrong.body]).toEqual([400, expect.stringContaining('pick one of the currencies CHF, EUR, USD, GBP')]);
  });

  it('of something else are refused with the reason', async () => {
    const server = await bankServer();
    const answer = await server.upload('foto.csv', 'hello');
    expect(answer.statusCode).toBe(400);
    expect((answer.json() as { message: string }).message).toMatch(/not a Raiffeisen account file/);
    expect((await server.inject({ method: 'POST', url: '/api/sources/kraken/import', payload: { name: 'x', data: 'eA==' } })).statusCode).toBe(400);
    expect((await server.inject({ method: 'POST', url: '/api/sources/raiffeisen/import', payload: {} })).statusCode).toBe(400);
    expect((await server.app.inject({ method: 'POST', url: '/api/sources/raiffeisen/import', payload: { name: 'x', data: 'eA==' } })).statusCode).toBe(401);
  });
});

it('refuses settings that would throw an account away', async () => {
  const server = await bankServer();
  await server.upload('konto.csv', csvOf(IBANS.savings, 600, SAVINGS));
  const twice = { ...CONFIG, accounts: CONFIG.accounts.map((account) => ({ ...account, iban: IBANS.private })) };
  const answer = await server.inject({ method: 'PUT', url: '/api/sources/raiffeisen', payload: { config: twice } });
  expect([answer.statusCode, answer.body.includes('twice')]).toEqual([400, true]);
  expect((await server.get<SourcesResponse>('/api/sources')).sources.find((item) => item.id === 'raiffeisen')!.entriesCount).toBe(3);
});

describe('permission of a bank', () => {
  it('leads to the bank and back, and the sync runs', async () => {
    const server = await bankServer();
    const source = async () => (await server.get<SourcesResponse>('/api/sources')).sources.find((item) => item.id === 'revolut')!;
    expect((await source()).consent).toEqual({ validUntil: null });
    const { url } = (await server.inject({ method: 'POST', url: '/api/sources/revolut/consent', payload: {} })).json() as { url: string };
    const { redirectUrl, state } = Object.fromEntries(new URL(url).searchParams) as { redirectUrl: string; state: string };
    expect(redirectUrl).toBe('https://wealth.example/api/bank/callback');
    // The browser comes from the bank's site: without the session.
    const back = await server.app.inject({ url: `/api/bank/callback?${new URLSearchParams({ state, code: 'good' }).toString()}` });
    expect([back.statusCode, back.headers.location]).toEqual([302, '/sources?bank=allowed']);
    await server.sync.idle();
    expect(await source()).toMatchObject({ consent: { validUntil: consent.until }, entriesCount: 1, status: 'ok' });
    expect(JSON.stringify(await source())).not.toContain('session-value');
    // It ends in ten days.
    const { warnings } = await server.get<OverviewResponse>('/api/overview');
    expect(warnings.find((item) => item.kind === 'access_ends')).toMatchObject({ ref: 'revolut', message: expect.stringContaining('2026-03-20') as string });
    // The same answer of the bank works once.
    const twice = await server.app.inject({ url: `/api/bank/callback?${new URLSearchParams({ state, code: 'good' }).toString()}` });
    expect(twice.headers.location).toContain('bankError=');
  });

  it.each([{}, { state: 'made-up', code: 'good' }, { error: 'access_denied' }])('stores nothing for %j', async (query) => {
    const server = await bankServer();
    const back = await server.app.inject({ url: `/api/bank/callback?${new URLSearchParams(query as Record<string, string>).toString()}` });
    expect(back.statusCode).toBe(302);
    expect(back.headers.location).toMatch(/^\/sources\?bankError=/);
    expect((await server.get<SourcesResponse>('/api/sources')).sources.find((item) => item.id === 'revolut')!.consent).toEqual({ validUntil: null });
  });

  it('needs the address of the app, and a source that asks for one', async () => {
    const server = await bankServer();
    Object.assign(server.syncConfig, { publicUrl: null });
    expect((await server.inject({ method: 'POST', url: '/api/sources/revolut/consent', payload: {} })).body).toContain('WV_PUBLIC_URL');
    expect((await server.inject({ method: 'POST', url: '/api/sources/kraken/consent', payload: {} })).statusCode).toBe(400);
  });
});

describe('bank accounts in the numbers', () => {
  let server: Server;
  beforeAll(async () => {
    server = await filled();
  });
  const overview = (query = '') => server.get<OverviewResponse>(`/api/overview?currency=CHF${query}`);

  it('are a row each next to the coins and funds, by the name the user gave them', async () => {
    const all = await overview();
    const values = Object.fromEntries(all.allocationByAsset.map((row) => [row.label, Math.round(row.value * 100) / 100]));
    // Private 500 + 2000 - 300 - 1020, savings 600 + 350, funds 250 - 200. The exchange holds its own CHF.
    expect(values).toMatchObject({ [NAMES.private]: 1180, [NAMES.savings]: 950, [NAMES.funds]: 50, 'Muster Fonds': 1320, BTC: 606, 'Spot CHF': 498 });
    expect(Object.fromEntries(all.allocationByAsset.map((row) => [row.label, row.group]))).toMatchObject({ [NAMES.funds]: 'bank', 'Muster Fonds': 'funds', 'Spot CHF': 'crypto' });
    const bank = await overview('&group=bank');
    expect(bank.allocationByAsset.map((row) => [row.label, row.value])).toEqual([[NAMES.private, 1180], [NAMES.savings, 950], [NAMES.funds, 50]]);
    expect(bank.allocationByAsset[0]!.account).toMatchObject({ name: NAMES.private, provider: 'raiffeisen', sourceKind: 'raiffeisen' });
    expect((await server.get<ViewsResponse>('/api/views')).groups).toEqual(['crypto', 'bank', 'funds']);
    const account = bank.allocationByAsset[1]!.account!.id;
    expect((await server.get<TransactionsResponse>(`/api/transactions?account=${account}`)).total).toBe(3);

    // Left out one by one, or by a view saved when they were one row.
    const without = (item: string) => overview(`&without=${encodeURIComponent(JSON.stringify([item]))}`);
    expect((await without(bank.allocationByAsset[1]!.key)).tiles.netWorth).toBeCloseTo(all.tiles.netWorth - 950, 6);
    for (const item of ['group:bank', `account:${account}`]) expect((await without(item)).allocationByAsset.some((row) => row.account?.id === account), item).toBe(false);

    const rename = (label: string) => server.inject({ method: 'PUT', url: `/api/accounts/${account}`, payload: { label } });
    expect((await rename(' Sparkonto ')).statusCode).toBe(200);
    const row = (await overview()).allocationByAsset.find((item) => item.account?.id === account)!;
    expect(row).toMatchObject({ label: 'Sparkonto', value: 950 });
    expect((await server.get<TransactionsResponse>(`/api/transactions?account=${account}`)).rows[0]!.accountName).toBe('Sparkonto');
    // What the mails and the feed know it by stays.
    expect(server.db.prepare('SELECT name FROM account WHERE id = ?').pluck().get(account)).toBe(NAMES.savings);
    await rename('');
    expect((await overview()).allocationByAsset.find((item) => item.account?.id === account)!.label).toBe(NAMES.savings);
    expect((await server.inject({ method: 'PUT', url: '/api/accounts/none', payload: { label: 'x' } })).statusCode).toBe(404);
  });

  it('leave the percents to what is invested', async () => {
    const without = encodeURIComponent('["group:bank"]');
    const [all, invested] = [await overview(), await overview(`&without=${without}`)];
    expect(all.tiles.changeRange.pct).toBe(invested.tiles.changeRange.pct);
    expect(all.tiles.totalPnl.pctOfMoneyIn).toBe(invested.tiles.totalPnl.pctOfMoneyIn);
    expect(all.ranges['1W'].pctOfMoneyIn).toBe(invested.ranges['1W'].pctOfMoneyIn);
    expect(all.tiles.netWorth - invested.tiles.netWorth).toBeCloseTo(2180, 6);
    // What the card payment cost went with the money: to the coin it bought, and to what is left of it at the exchange.
    expect(all.tiles.totalPnl.value!).toBeCloseTo(invested.tiles.totalPnl.value!, 6);
  });

  it('have no percents of their own', async () => {
    const bank = await overview('&group=bank');
    expect(bank.tiles.changeRange).toMatchObject({ value: 0, pct: null, pctOfMoneyIn: null });
  });

  it('give a fund the price that was paid for it', async () => {
    // Bought for 200, worth 200 then and 220 now; the 10 held before cost 1000 and are worth 1100.
    server.db.prepare("UPDATE price_daily SET chf = 95 WHERE asset_id = ? AND day = '2026-02-20'").run(FUND);
    await server.sync.recompute();
    const funds = await overview('&group=funds');
    expect(funds.tiles.netInvested).toBeCloseTo(1200, 6);
    expect(funds.tiles.totalPnl.value).toBeCloseTo(120, 6);
    server.db.prepare("UPDATE price_daily SET chf = 100 WHERE asset_id = ? AND day = '2026-02-20'").run(FUND);
    await server.sync.recompute();
  });

  it('never count money that moves between own accounts', async () => {
    const { rows } = await server.get<TransactionsResponse>('/api/transactions?limit=500');
    const kinds = (note: string) => rows.filter((row) => row.note?.startsWith(note)).map((row) => row.kind);
    expect([kinds('Übertrag').sort(), kinds('Online Einkauf KRAKEN'), kinds('Gutschrift Oma')]).toEqual([['transfer_in', 'transfer_out'], ['transfer_out'], ['deposit']]);
    // What the accounts and the depot started with, the wage and the gift.
    expect(movedOutside(server.db, server.config.now())).toEqual({ deposited: 500 + 600 + 250 + 1000 + 2000 + 50, withdrawn: 0 });
  });

  it('are left out by name in a saved view', async () => {
    const [account] = (await overview('&group=bank')).allocationByAsset;
    const view = await overview(`&group=bank&without=${encodeURIComponent(JSON.stringify([account!.key]))}`);
    expect(view.view!.without).toEqual([{ key: account!.key, label: NAMES.private }]);
    expect(view.tiles.netWorth).toBeCloseTo(1000, 6);
    expect((await overview(`&without=${encodeURIComponent('["group:bank"]')}`)).view!.without).toEqual([{ key: 'group:bank', label: 'Bank' }]);
    expect((await server.inject({ url: `/api/overview?without=${encodeURIComponent('["group:gold"]')}` })).statusCode).toBe(400);
  });

  it('change nothing in the tax report', async () => {
    const later = new Date('2027-02-01T00:00:00Z');
    const other = await filled();
    const withBanks = JSON.stringify(buildTaxReport(other.db, 2026, later, null));
    for (const id of ['raiffeisen', 'revolut']) deleteSource(other.db, id);
    await other.sync.recompute();
    expect(JSON.stringify(buildTaxReport(other.db, 2026, later, null))).toBe(withBanks);
    expect(withBanks).toContain('BTC');
    expect(withBanks).not.toMatch(/raiffeisen|Muster Fonds/i);
  });
});

describe('bookings of one account for another service', () => {
  const headers = { authorization: `Bearer ${KEY}` };

  it('has the bookings of this account only, with the balance and whether one is missing', async () => {
    const server = await filled();
    const feed = async (query = '') => (await server.app.inject({ url: `/api/feed/account${query}`, headers })).json() as AccountFeedResponse;
    expect(await feed()).toEqual({
      account: NAMES.savings,
      currency: 'CHF',
      bookings: [
        { id: '2026-03-01|300.00|900.00', day: '2026-03-01', amount: '300', ownAccount: NAMES.private },
        { id: '2026-03-02|50.00|950.00', day: '2026-03-02', amount: '50', ownAccount: null },
      ],
      balance: { amount: '950', time: '2026-03-02T23:59:59.000Z' },
      complete: true,
    });
    expect((await feed('?from=2026-03-02')).bookings).toHaveLength(1);

    // A mail brings the next one, and one whose text cannot be read shows as missing until it can.
    const next = mailOf({ account: NAMES.savings, day: '09.03.2026', time: '08:00', amount: '100.00', balance: "1'050.00", text: `Übertrag von ${IBANS.private}` });
    const odd = mailOf({ account: NAMES.savings, day: '09.03.2026', time: '09:00', amount: '10.00', balance: "1'060.00", text: 'Zins' });
    const sync = async () => {
      await server.sync.syncNow('raiffeisen');
      await server.sync.idle();
      return feed();
    };
    writeFileSync(join(mails, '1.json'), JSON.stringify(next));
    expect(await sync()).toMatchObject({ bookings: [{}, {}, { id: '2026-03-09|100.00|1050.00', ownAccount: NAMES.private }], balance: { amount: '1050', time: '2026-03-09T23:59:59.000Z' }, complete: true });
    writeFileSync(join(mails, '2.json'), JSON.stringify({ ...odd, text: odd.text.replace('Neuer Saldo', 'Stand') }));
    expect(await sync()).toMatchObject({ complete: false, balance: { amount: '1050' } });
    writeFileSync(join(mails, '2.json'), JSON.stringify(odd));
    expect(await sync()).toMatchObject({ complete: true, balance: { amount: '1060' } });
    // The mail of one booking never came, however small it is next to the balance: the balance of the next one shows it.
    writeFileSync(join(mails, '3.json'), JSON.stringify(mailOf({ account: NAMES.savings, day: '10.03.2026', time: '09:00', amount: '5.00', balance: "1'075.00", text: 'Zins' })));
    expect((await sync()).complete).toBe(false);
  });

  it('is there only with the key and never through a proxy', async () => {
    const server = await filled();
    const ask = (more: Record<string, string>) => server.app.inject({ url: '/api/feed/account', headers: more }).then((answer) => answer.statusCode);
    expect(await ask({})).toBe(401);
    expect(await ask({ authorization: 'Bearer wrong' })).toBe(401);
    expect(await ask({ ...headers, 'x-forwarded-for': '1.2.3.4' })).toBe(404);
    expect(await ask(headers)).toBe(200);
    expect((await server.inject({ url: '/api/feed/account' })).statusCode).toBe(401);
    // The key opens nothing else.
    expect((await server.app.inject({ url: '/api/overview', headers })).statusCode).toBe(401);
    expect((await server.app.inject({ url: '/api/feed/account?from=x', headers })).statusCode).toBe(400);
    Object.assign(server.config, { feed: null });
    expect(await ask(headers)).toBe(404);
  });
});

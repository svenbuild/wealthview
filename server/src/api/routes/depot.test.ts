// A depot at a broker through the API: the bank's payments are transfers to it, every sync replaces what was worked out
// before, and the tax report does not know it. Invented data.
import { beforeAll, describe, expect, it } from 'vitest';
import type { AccountDetailResponse, AssetDetailResponse, AssetsResponse, InvestmentsResponse, OverviewResponse, ReconciliationResponse, TransactionsResponse } from '@wealthview/shared';
import { finanzenInvestConnector } from '../../connectors/finanzeninvest/index';
import { raiffeisenConnector } from '../../connectors/raiffeisen/index';
import { csvOf, IBANS } from '../../connectors/raiffeisen/testing';
import { upsertDailyPrices } from '../../db/repo/prices';
import { insertSource } from '../../db/repo/sources';
import { fakeHttp, jsonResponse } from '../../prices/testSupport';
import { setup } from '../../sync/testing';
import { buildTaxReport } from '../../tax/report';
import { createTestServer } from '../../testServer';
import { gainBy, loadPortfolio } from './portfolio';
import { movedOutside } from './testing';

const WORLD = 'IE00AAAAAAA1';
const NOW = '2026-08-16T12:00:00.000Z';
const LINES = [
  { day: '2026-05-04', text: `SEPA LSV Anna Muster EUR 50.00, Umrechnungskurs 0.9000 Einzug Sparplan mit ISIN ${WORLD} inkl. Gebühr SEPA Basislastschriftverfahren CHF 2.00 EUR 50.00`, amount: -47 },
  { day: '2026-07-20', text: 'Zahlung Ausland Anna Muster EUR 100.00, Umrechnungskurs 0.9000, SEPA Einzahlung Sparplan inkl. Gebühr E-Banking Zahlung SEPA CHF 1.00 EUR 100.00', amount: -91 },
];
const POSITIONS = `Name;ISIN;WKN;Art;Anzahl;Verfügbar;Kaufkurs;Kaufwert;Kurs;Kurszeit;Kursdatum;Wert\r\nWelt;${WORLD};A1;ETF;2,51;2,51;20;50;20;13:00:00;30.06.2026;50\r\n`;
const PLAN = { isin: WORLD, amount: '70', day: '7', from: '2026-08-01' };

async function depotServer() {
  const { http } = fakeHttp((url) => {
    if (url.pathname.endsWith('/search')) return jsonResponse({ quotes: [{ symbol: 'W.DE', longname: 'Muster Welt UCITS ETF' }] });
    const own = url.pathname.endsWith('W.DE');
    const rows = Array.from({ length: 1000 }, (_, index) => Date.parse('2024-01-01T12:00:00Z') + index * 86_400_000);
    return jsonResponse({ chart: { result: [{ meta: { currency: own ? 'EUR' : 'CHF', exchangeTimezoneName: 'UTC' }, timestamp: rows.map((time) => time / 1000), indicators: { quote: [{ close: rows.map(() => (own ? 20 : 0.9)) }] } }] } });
  });
  const parts = setup({ now: NOW, http, connectors: { raiffeisen: raiffeisenConnector, finanzeninvest: finanzenInvestConnector } });
  const server = await createTestServer(parts);
  const source = (id: 'raiffeisen' | 'finanzeninvest', config: Record<string, unknown>) => insertSource(parts.db, { id, kind: id, name: id, config, secretEnc: null, enabled: true, syncIntervalMin: 60, createdAt: NOW });
  source('raiffeisen', { accounts: [{ name: 'Alltag', iban: IBANS.private }] });
  source('finanzeninvest', { cash: '100', cashDay: '2026-07-31', plans: [PLAN] });
  const upload = (id: string, data: Uint8Array | string) => server.inject({ method: 'POST', url: `/api/sources/${id}/import`, payload: { name: 'x.csv', data: Buffer.from(data).toString('base64') } });
  expect((await upload('raiffeisen', csvOf(IBANS.private, 500, LINES))).statusCode).toBe(200);
  expect((await upload('finanzeninvest', POSITIONS)).body).toContain('"added"');
  upsertDailyPrices(parts.db, [{ assetId: `ISIN:${WORLD}`, day: '2026-01-01', chf: 18, provider: 'test' }, { assetId: 'EUR', day: '2026-01-01', chf: 0.9, provider: 'test' }, { assetId: 'USD', day: '2026-01-01', chf: 0.8, provider: 'test' }]);
  await parts.sync.recompute();
  const get = async <T>(url: string) => (await server.inject({ url })).json() as T;
  return { ...parts, ...server, upload, get };
}

describe('a depot at a broker', () => {
  let server: Awaited<ReturnType<typeof depotServer>>;
  beforeAll(async () => {
    server = await depotServer();
  });
  const rows = async () => (await server.get<TransactionsResponse>('/api/transactions?limit=500')).rows;

  it('gets the payments of the bank as transfers, with the fee as a fee', async () => {
    const kinds = (await rows()).filter((row) => row.accountName === 'Alltag' && !row.note?.startsWith('Held')).map((row) => [row.kind, row.amount]);
    expect(kinds.sort()).toEqual([['fee', '-1'], ['fee', '-2'], ['transfer_out', '-45'], ['transfer_out', '-90']]);
    // Only what the bank account held at the start.
    expect(movedOutside(server.db, new Date(NOW))).toEqual({ deposited: 500, withdrawn: 0 });
  });

  it('is worth its shares and its money, and is a view of its own', async () => {
    const all = await server.get<OverviewResponse>('/api/overview?currency=CHF');
    const invest = await server.get<OverviewResponse>('/api/overview?currency=CHF&group=funds');
    // 2.51 of the file and 3.5 of the plan at 18, and 30 EUR left.
    expect(invest.tiles.netWorth).toBeCloseTo((2.51 + 3.5) * 18 + 30 * 0.9, 4);
    expect(all.tiles.netWorth).toBeCloseTo(invest.tiles.netWorth + 500 - 47 - 91, 4);
    expect(all.allocationByAsset.map((row) => row.label).sort()).toEqual(['Alltag', 'Muster Welt', 'Verrechnungskonto']);
    expect((await server.get<ReconciliationResponse>('/api/reconciliation')).rows.every((row) => row.status === 'ok')).toBe(true);
  });

  it('shows the purchases of a fund, its savings plan, and its account at the broker', async () => {
    const { fund } = await server.get<AssetDetailResponse>(`/api/assets/ISIN:${WORLD}?currency=CHF`);
    expect(fund!.savingsPlan).toEqual({ amount: '70', currency: 'EUR', dayOfMonth: 7, next: '2026-09-07' });
    expect(fund!.purchases.map((row) => [row.time.slice(0, 10), row.heldBefore])).toEqual([['2026-08-07', false], ['2026-05-04', false]]);
    // 70 EUR at 0.9.
    expect(fund!.purchases[0]!.paid).toBeCloseTo(63, 6);
    const { rows } = await server.get<AssetsResponse>('/api/assets?currency=CHF');
    const { id } = rows.find((row) => row.account?.name === 'Verrechnungskonto')!.account!;
    const account = await server.get<AccountDetailResponse>(`/api/accounts/${id}/EUR?currency=CHF`);
    expect(account).toMatchObject({ quantity: '30', group: 'funds', reconciliation: { status: 'ok', reported: '100' } });
    expect(account.inflow - account.outflow).toBeCloseTo(account.value!, 6);
  });

  it('pays its fees from its own gain, wherever the bank charged them, and shows the gains without them on request', async () => {
    const world = async (query: string) => (await server.get<AssetsResponse>(`/api/assets?currency=CHF${query}`)).rows.find((row) => row.assetId === `ISIN:${WORLD}`)!;
    const [after, before, invest] = await Promise.all(['', '&fees=before', '&group=funds'].map(world));
    // 2 CHF for the purchase the bank names, and of the franc for 100 EUR the part of the 70 EUR spent so far.
    expect(after!.fees).toBeCloseTo(2 + 0.7, 6);
    expect(before!.gain.value! - after!.gain.value!).toBeCloseTo(2.7, 6);
    expect(before!.priceGain).toBeCloseTo(after!.priceGain!, 6);
    expect(invest!.gain).toEqual(after!.gain);
    for (const fees of ['', '&fees=before']) {
      const [all, ...groups] = await Promise.all(['', '&group=bank', '&group=funds'].map((group) => server.get<OverviewResponse>(`/api/overview?currency=CHF${group}${fees}`)));
      const sum = (value: (answer: OverviewResponse) => number) => groups.reduce((total, answer) => total + value(answer), 0);
      expect(sum((answer) => answer.tiles.totalPnl.value!)).toBeCloseTo(all!.tiles.totalPnl.value!, 6);
      expect(sum((answer) => answer.tiles.feesPaid)).toBeCloseTo(3, 6);
      expect(all!.tiles.priceGain + all!.tiles.income - (fees ? 0 : all!.tiles.feesPaid)).toBeCloseTo(all!.tiles.totalPnl.value!, 6);
      expect(all!.allocationByAsset.reduce((total, row) => total + row.gain, 0)).toBeCloseTo(all!.tiles.totalPnl.value!, 6);
      const { gain, sum: parts, rows, rest } = await server.get<InvestmentsResponse>(`/api/investments?currency=CHF${fees}`);
      expect(rows.reduce((total, row) => total + (row.gain ?? 0), rest)).toBeCloseTo(gain.value, 6);
      expect(parts.value - parts.before + parts.dividends + parts.fees - parts.paidIn).toBeCloseTo(gain.value, 6);
      const p = loadPortfolio(server.db, 'CHF', new Date(NOW), null, fees !== '');
      const byAsset = gainBy(p, { from: p.firstDay, to: p.today }, (row) => row.assetId);
      expect([...byAsset.values()].reduce((total, value) => total + value, 0)).toBeCloseTo(all!.tiles.changeRange.value!, 6);
    }
    const worth = await Promise.all(['', '?fees=before'].map(async (query) => (await server.get<OverviewResponse>(`/api/overview${query}`)).tiles.netWorth));
    expect(worth[0]).toBe(worth[1]);
    expect((await server.inject({ url: '/api/overview?fees=never' })).statusCode).toBe(400);
  });

  it('replaces what it worked out, and keeps what the user entered', async () => {
    const depot = (await rows()).find((row) => row.accountName === 'Depot')!.accountId;
    const manual = { localTime: '2026-08-01T10:00', kind: 'income', account: { id: depot }, asset: { id: 'EUR' }, quantity: '5', chfValue: null, note: null };
    expect((await server.inject({ method: 'POST', url: '/api/manual', payload: manual })).statusCode).toBe(200);
    const count = async () => (await rows()).filter((row) => row.accountName === 'Depot').length;
    const before = await count();
    expect((await server.inject({ method: 'PUT', url: '/api/sources/finanzeninvest', payload: { config: { cash: '100', cashDay: '2026-07-31', plans: [] } } })).statusCode).toBe(200);
    await server.sync.syncNow('finanzeninvest');
    await server.sync.idle();
    expect(await count()).toBe(before - 2);
    expect((await rows()).filter((row) => row.origin === 'manual')).toHaveLength(1);
    expect((await rows()).some((row) => row.accountName === 'Depot' && row.note?.includes('estimated') && row.time.startsWith('2026-08'))).toBe(false);
  });

  it('follows a new booking of the bank at once', async () => {
    const more = { ...LINES[1]!, day: '2026-08-14' };
    expect((await server.upload('raiffeisen', csvOf(IBANS.private, 500, [...LINES, more]))).statusCode).toBe(200);
    await server.sync.idle();
    const paid = (await rows()).filter((row) => row.accountName === 'Alltag' && row.time.startsWith('2026-08-14'));
    expect(paid.map((row) => row.kind).sort()).toEqual(['fee', 'transfer_out']);
  });

  it('is no part of the tax report', () => {
    const report = JSON.stringify(buildTaxReport(server.db, 2026, new Date('2027-02-01T00:00:00Z'), null));
    expect(report).not.toMatch(/Welt|Depot|finanzeninvest|raiffeisen/i);
  });
});

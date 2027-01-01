import { describe, expect, it } from 'vitest';
import type { EntryPage, RawEntry } from '@wealthview/shared';
import apiKeyQueryFromCamel from './__fixtures__/apikey-query-from-camel.json';
import apiKeyQueryFromSnake from './__fixtures__/apikey-query-from-snake.json';
import apiKeyReadOnly from './__fixtures__/apikey-readonly.json';
import apiKeyWriteCamel from './__fixtures__/apikey-write-camel.json';
import balanceEx from './__fixtures__/balanceex.json';
import ledgerFixture from './__fixtures__/ledger.json';
import { collect } from '../testing';
import { createKrakenConnector, krakenConnector, MAPPING_VERSION, type KrakenCheckpoint } from './index';
import { ledgerTime, type LedgerRow } from './ledger';
import { fakeKraken, TEST_SECRETS, type FakeKrakenOptions, type KrakenCall } from './testing';

const ledger = ledgerFixture as Record<string, LedgerRow>;

/** Seconds read before a window, so a split move's earlier half is there (SPLIT_MOVE_MS). */
const CONTEXT = 300;

function setup(options: FakeKrakenOptions = {}) {
  const kraken = fakeKraken({ ...options, methods: { GetApiKeyInfo: apiKeyReadOnly, BalanceEx: balanceEx, ...options.methods } });
  return { kraken, connector: createKrakenConnector(kraken.clientOptions), ctx: kraken.context() };
}

/** `count` deposits, one per second. */
const deposits = (count: number): Record<string, LedgerRow> =>
  Object.fromEntries(Array.from({ length: count }, (_, i) => [`L${i}`, { refid: `R${i}`, time: 1700000000 + i, type: 'deposit', asset: 'ZCHF', amount: '1', fee: '0' }]));

/** Compact view of an entry: externalId, kind, asset, amount, groupId. */
function view(entry: RawEntry): string[] {
  return [entry.externalId, entry.kind, entry.asset, entry.amount, entry.groupId];
}

describe('Kraken key check (GetApiKeyInfo)', () => {
  it('accepts a read-only key', async () => {
    const { connector, ctx } = setup();
    const result = await connector.test(ctx);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual([]);
  });

  it('rejects a key with write permissions in test() and before every sync call (camelCase answer)', async () => {
    const { connector, ctx } = setup({ methods: { GetApiKeyInfo: apiKeyWriteCamel } });
    const result = await connector.test(ctx);
    expect(result.ok).toBe(false);
    expect(result.message).toContain('Remove these permissions in Kraken: Funds "Withdraw", Orders and trades "Create & modify orders"');
    expect(result.warnings).toContain('Key has no IP allowlist; restricting it to the server IP is recommended');
    await expect(connector.listAccounts(ctx)).rejects.toThrow('The Kraken key cannot be used: it is not read-only');
    await expect(connector.fetchBalances!(ctx)).rejects.toThrow('The Kraken key cannot be used: it is not read-only');
    await expect(collect(connector, ctx)).rejects.toThrow('The Kraken key cannot be used: it is not read-only');
  });

  it.each([
    ['snake_case', apiKeyQueryFromSnake],
    ['camelCase', apiKeyQueryFromCamel],
  ])('warns about query_from (%s) and keeps the account incomplete', async (_name, info) => {
    const { connector, ctx } = setup({ methods: { GetApiKeyInfo: info } });
    const result = await connector.test(ctx);
    expect(result.ok).toBe(true);
    expect(result.warnings).toEqual(['Key only sees history from 2025-01-01; older entries are missing']);
    const [account] = await connector.listAccounts(ctx);
    expect(account).toMatchObject({ externalId: 'spot', historyComplete: false });
    const balances = await connector.fetchBalances!(ctx);
    expect(balances.every((balance) => !balance.aligned)).toBe(true);
  });

  it('reports a full-history key as complete', async () => {
    const { connector, ctx } = setup();
    expect(await connector.listAccounts(ctx)).toMatchObject([{ externalId: 'spot', name: 'Kraken', type: 'exchange', chain: null, historyComplete: true }, { externalId: 'futures', balanceUnknown: true }]);
  });

  it('refuses expired keys and keys without the query permissions', async () => {
    const expired = { error: [], result: { ...apiKeyReadOnly.result, valid_until: '1700000000' } };
    const one = setup({ methods: { GetApiKeyInfo: expired } });
    expect((await one.connector.test(one.ctx)).message).toBe('The Kraken key cannot be used: it expired on 2023-11-14. Create a new one');
    const noLedger = setup({ methods: { GetApiKeyInfo: { error: [], result: { ...apiKeyReadOnly.result, permissions: ['query-funds'] } } } });
    expect((await noLedger.connector.test(noLedger.ctx)).message).toBe('The Kraken key cannot be used: a permission is missing. Add it in Kraken: Data "Query ledger entries", Orders and trades "Query closed orders & trades"');
    const noTrades = setup({ methods: { GetApiKeyInfo: { error: [], result: { ...apiKeyReadOnly.result, permissions: ['query-funds', 'query-ledger'] } } } });
    expect((await noTrades.connector.test(noTrades.ctx)).message).toBe('The Kraken key cannot be used: a permission is missing. Add it in Kraken: Orders and trades "Query closed orders & trades"');
  });

  it('turns an API error into a failed test with the message', async () => {
    const { connector, ctx } = setup({ methods: { GetApiKeyInfo: { error: ['EAPI:Invalid key'] } } });
    expect(await connector.test(ctx)).toEqual({ ok: false, message: expect.stringMatching(/^Kraken doesn't recognize this API key.*\(EAPI:Invalid key\)$/) as string });
  });

  it('removes the key and secret from a message that echoes them', async () => {
    const echo = (call: KrakenCall) => ({ error: [`EGeneral:Bad key ${call.headers['API-Key']} ${TEST_SECRETS.apiSecret}`] });
    const { connector, ctx } = setup({ methods: { GetApiKeyInfo: echo } });
    expect(await connector.test(ctx)).toEqual({ ok: false, message: 'Kraken rejected the request (EGeneral:Bad key [redacted] [redacted])' });
  });

  it('checks the key again before every sync call, so a permission added later is refused at once', async () => {
    let info: unknown = apiKeyReadOnly;
    const { kraken, connector, ctx } = setup({ methods: { GetApiKeyInfo: () => info } });
    await connector.listAccounts(ctx);
    await connector.fetchBalances!(ctx);
    expect(kraken.calls.map((call) => call.method)).toEqual(['GetApiKeyInfo', 'GetApiKeyInfo', 'BalanceEx']);
    info = apiKeyWriteCamel;
    await expect(connector.listAccounts(ctx)).rejects.toThrow('The Kraken key cannot be used: it is not read-only');
  });

  it('refuses a key with invalid characters without showing it', async () => {
    const { kraken, connector } = setup();
    const ctx = kraken.context({ apiKey: 'abc\nsecretpart', apiSecret: 'c2VjcmV0' });
    const result = await connector.test(ctx);
    expect(result).toEqual({ ok: false, message: 'Kraken API key or private key has invalid characters' });
    await expect(connector.listAccounts(ctx)).rejects.toThrow('invalid characters');
    expect(kraken.calls).toHaveLength(0);
  });
});

describe('Kraken balances (BalanceEx)', () => {
  it('sums codes of one asset, uses the owned balance and skips KFEE', async () => {
    const { connector, ctx } = setup();
    const balances = await connector.fetchBalances!(ctx);
    const amounts = Object.fromEntries(balances.map((balance) => [balance.asset, balance.amount]));
    expect(amounts).toEqual({ CHF: '397.7', BTC: '0.00648', ETH: '0.5301', USDT: '12.5', USD: '26.8' });
    expect(balances[0]).toMatchObject({ accountExternalId: 'spot', aligned: true, time: '2026-11-21T06:00:00.000Z' });
    expect(balances.find((balance) => balance.asset === 'CHF')!.assetInfo).toMatchObject({ kind: 'fiat' });
  });

  it('fails on a balance it cannot read instead of counting it as 0', async () => {
    for (const result of [{ XXBT: { hold_trade: '0' } }, { XXBT: { balance: ['1'] } }]) {
      const { connector, ctx } = setup({ methods: { BalanceEx: { error: [], result } } });
      await expect(connector.fetchBalances!(ctx)).rejects.toThrow('Kraken sent an unreadable balance for XXBT');
    }
    const { connector, ctx } = setup({ methods: { BalanceEx: { error: [], result: [] } } });
    await expect(connector.fetchBalances!(ctx)).rejects.toThrow('Kraken sent an unreadable balance report');
  });
});

describe('Kraken ledger entries', () => {
  const expected = [
    ['L01AAA-DEPOS-IT0001', 'deposit', 'CHF', '1000', 'RDEP01'],
    ['L02AAA-TRADE-CHF001', 'trade', 'CHF', '-500', 'TRADE1'],
    ['L02AAA-TRADE-CHF001:fee', 'fee', 'CHF', '-0.8', 'TRADE1'],
    ['L03AAA-TRADE-BTC001', 'trade', 'BTC', '0.0125', 'TRADE1'],
    ['L04AAA-SPEND-CHF001', 'trade', 'CHF', '-100', 'BUYCR1'],
    ['L04AAA-SPEND-CHF001:fee', 'fee', 'CHF', '-1.5', 'BUYCR1'],
    ['L05AAA-RECEI-ETH001', 'trade', 'ETH', '0.04', 'BUYCR1'],
    ['L06AAA-CONVE-ETH001', 'trade', 'ETH', '-0.01', 'CONV01'],
    ['L07AAA-CONVE-DOT001', 'trade', 'DOT', '5', 'CONV01'],
    ['L08AAA-WITHD-BTC001', 'withdrawal', 'BTC', '-0.005', 'WDBTC1'],
    ['L08AAA-WITHD-BTC001:fee', 'fee', 'BTC', '-0.00002', 'WDBTC1'],
    ['L09AAA-STAKI-DOT001', 'income', 'DOT', '0.05', 'STAKE1'],
    ['L10AAA-EARNR-ETH001', 'income', 'ETH', '0.0001', 'EARNR1'],
    ['L11AAA-EARNA-ETH001', 'internal', 'ETH', '-0.02', 'EARNA1'],
    ['L12AAA-EARNA-ETH002', 'internal', 'ETH', '0.02', 'EARNA1'],
    ['L13AAA-MARGI-USD001', 'adjustment', 'USD', '-3.2', 'MARGN1'],
    ['L15AAA-TRADE-BTC002', 'trade', 'BTC', '-0.001', 'TRADE2'],
    ['L16AAA-TRADE-USD002', 'trade', 'USD', '30', 'TRADE2'],
    ['L17AAA-TRANS-DOT001', 'internal', 'DOT', '-2', 'STKTR1'],
    ['L18AAA-TRANS-DOT002', 'internal', 'DOT', '2', 'STKTR1'],
    ['L19AAA-TRANS-ETW001', 'adjustment', 'ETHW', '0.5', 'AIRDR1'],
  ];

  it('maps every fixture row to the right entries, oldest first, with distinct :fee ids', async () => {
    const { connector, ctx } = setup({ ledger });
    const pages = await collect(connector, ctx);
    const entries = pages.flatMap((page) => page.entries);
    expect(entries.map(view)).toEqual(expected);
    expect(new Set(entries.map((entry) => entry.externalId)).size).toBe(entries.length);
    expect(entries.every((entry) => entry.accountExternalId === 'spot')).toBe(true);
    expect(entries[1]!.time).toBe('2023-11-14T22:15:00.123Z');
    expect(entries[1]!.raw).toMatchObject({ id: 'L02AAA-TRADE-CHF001', refid: 'TRADE1' });
    const times = entries.map((entry) => entry.time);
    expect([...times].sort()).toEqual(times);
    const last = pages.at(-1)!;
    expect(last.windowDone).toBe(true);
    expect(last.checkpoint).toEqual({ lastTime: '2026-11-21T06:00:00.000Z', queryFrom: null, queryTo: null, mapping: MAPPING_VERSION });
    expect(pages.flatMap((page) => page.assets ?? []).map((asset) => asset.id)).toEqual(
      expect.arrayContaining(['CHF', 'BTC', 'ETH', 'DOT', 'USD', 'ETHW']),
    );
  });

  it('emits a refid split across two Kraken pages as one complete group, and only after the window is read', async () => {
    const { kraken, connector, ctx } = setup({ ledger, pageSize: 2 });
    const pages = await collect(connector, ctx);
    // TRADE2 has 3 rows, so it spans two Kraken pages of 2.
    const tradePages = kraken.ledgerPages.filter((ids) => ids.some((id) => ['L14AAA-TRADE-KFE001', 'L15AAA-TRADE-BTC002', 'L16AAA-TRADE-USD002'].includes(id)));
    expect(tradePages.length).toBe(2);
    const withEntries = pages.filter((page) => page.entries.length > 0);
    const trade2 = withEntries.filter((page) => page.entries.some((entry) => entry.groupId === 'TRADE2'));
    expect(trade2).toHaveLength(1);
    expect(trade2[0]!.entries.filter((entry) => entry.groupId === 'TRADE2')).toHaveLength(2);
    // Progress pages while reading carry no entries; every entry page comes after the last Kraken call.
    const firstEntryPage = pages.findIndex((page) => page.entries.length > 0);
    expect(pages.slice(0, firstEntryPage).every((page) => page.entries.length === 0 && !page.windowDone)).toBe(true);
    expect(firstEntryPage).toBe(kraken.ledgerPages.length - 1);
    expect(pages.flatMap((page) => page.entries).map(view)).toEqual(expected);
  });

  it('queries one window from the checkpoint minus one day to now, read from 5 minutes and one second earlier (context, exclusive start)', async () => {
    const { kraken, connector, ctx } = setup({ ledger });
    const checkpoint: KrakenCheckpoint = { lastTime: ledgerTime(1700000900 + 86_400), queryFrom: null, queryTo: null, mapping: MAPPING_VERSION };
    const pages = await collect(connector, ctx, { checkpoint, window: null, cursor: null });
    const call = kraken.calls.find((item) => item.method === 'Ledgers')!;
    expect(call.params.get('with_cursor')).toBe('true');
    expect(call.params.get('start')).toBe(String(1700000900 - CONTEXT - 1));
    expect(call.params.get('end')).toBe(String(Math.floor(kraken.clock.now() / 1000)));
    expect(pages[0]!.window).toEqual({ from: '2023-11-14T22:28:20.000Z', to: '2026-11-21T06:00:00.000Z' });
    // The group at exactly the window start (1700000900) is read again.
    expect(pages.flatMap((page) => page.entries).map((entry) => entry.groupId)).toEqual(['TRADE2', 'TRADE2', 'STKTR1', 'STKTR1', 'AIRDR1']);
  });

  it('reads on from now when the clock was ahead at the last sync', async () => {
    const { connector, ctx } = setup({ ledger: {} });
    const checkpoint: KrakenCheckpoint = { lastTime: '2027-06-01T00:00:00.000Z', queryFrom: null, queryTo: null, mapping: MAPPING_VERSION };
    expect((await collect(connector, ctx, { checkpoint, window: null, cursor: null }))[0]!.window).toEqual({ from: '2026-11-20T06:00:00.000Z', to: '2026-11-21T06:00:00.000Z' });
  });

  it('sends one windowDone page with a checkpoint for an empty window', async () => {
    const { connector, ctx } = setup({ ledger: {} });
    const pages = await collect(connector, ctx);
    expect(pages).toHaveLength(1);
    expect(pages[0]).toMatchObject({ entries: [], windowDone: true, checkpoint: { lastTime: '2026-11-21T06:00:00.000Z' } });
  });

  it('holds back a group near the window end until the next sync, so a leg after the end is never cut off', async () => {
    const now = Date.parse('2026-11-21T06:00:00Z') / 1000;
    const late: Record<string, LedgerRow> = {
      LOUT: { refid: 'EDGE', time: now - 1, type: 'earn', subtype: 'allocation', asset: 'XETH', amount: '-1', fee: '0' },
      LIN: { refid: 'EDGE', time: now + 1, type: 'earn', subtype: 'allocation', asset: 'ETH.S', amount: '1', fee: '0' },
      LDEP: { refid: 'DEP', time: now - 300, type: 'deposit', asset: 'ZCHF', amount: '100', fee: '0' },
      LREW: { refid: 'REW', time: now - 200, type: 'earn', subtype: 'reward', asset: 'ETH.S', amount: '0.001', fee: '0.0001' },
      LAIR: { refid: 'AIR', time: now - 100, type: 'transfer', subtype: '', asset: 'ETHW', amount: '0.5', fee: '0' },
      LSELL: { refid: 'BUY', time: now - 60, type: 'trade', asset: 'ZCHF', amount: '-100', fee: '0.2' },
      LBUY: { refid: 'BUY', time: now - 60, type: 'trade', asset: 'XXBT', amount: '0.001', fee: '0' },
    };
    const { kraken, connector, ctx } = setup({ ledger: late });
    const first = await collect(connector, ctx);
    // Deposit, reward with fee, airdrop and the complete trade are emitted at once, so reconciliation does not miss them; only the
    // lone Earn row waits for its other side.
    const emitted = ['LDEP', 'LREW', 'LREW:fee', 'LAIR', 'LBUY', 'LSELL', 'LSELL:fee'];
    expect(first.flatMap((page) => page.entries).map((entry) => entry.externalId)).toEqual(emitted);
    await kraken.clock.sleep(60 * 60 * 1000);
    const second = await collect(connector, ctx, { checkpoint: first.at(-1)!.checkpoint, window: null, cursor: null });
    expect(second.flatMap((page) => page.entries).map((entry) => entry.externalId)).toEqual([...emitted, 'LOUT', 'LIN']);
  });

  it('does not hold back a lone row when query_to ends what the key can read', async () => {
    const now = Date.parse('2026-11-21T06:00:00Z') / 1000;
    const info = { error: [], result: { ...apiKeyReadOnly.result, query_to: String(now - 30) } };
    const lone = { LOUT: { refid: 'EDGE', time: now - 60, type: 'earn', subtype: 'allocation', asset: 'XETH', amount: '-1', fee: '0' } };
    const { connector, ctx } = setup({ ledger: lone, methods: { GetApiKeyInfo: info } });
    const pages = await collect(connector, ctx);
    expect(pages.flatMap((page) => page.entries).map((entry) => entry.externalId)).toEqual(['LOUT']);
  });

  it('runs a full backfill when the key limits changed since the last window', async () => {
    const restricted = setup({ ledger, methods: { GetApiKeyInfo: apiKeyQueryFromSnake } });
    const pages = await collect(restricted.connector, restricted.ctx);
    const checkpoint = pages.at(-1)!.checkpoint as KrakenCheckpoint;
    expect(checkpoint).toMatchObject({ queryFrom: '2025-01-01T00:00:00.000Z', queryTo: null });
    const full = setup({ ledger });
    await collect(full.connector, full.ctx, { checkpoint, window: null, cursor: null });
    expect(full.kraken.calls.find((call) => call.method === 'Ledgers')!.params.get('start')).toBe(FULL_START);
  });

  const FULL_START = String(Date.parse('2013-01-01T00:00:00Z') / 1000 - CONTEXT - 1);

  it('drops a saved window and runs a full backfill when the key limits changed since the checkpoint', async () => {
    const { kraken, connector, ctx } = setup({ ledger });
    const checkpoint: KrakenCheckpoint = {
      lastTime: '2026-11-20T06:00:00.000Z',
      queryFrom: '2025-01-01T00:00:00.000Z',
      queryTo: null,
      mapping: MAPPING_VERSION,
    };
    const window = { from: '2026-11-19T06:00:00.000Z', to: '2026-11-21T05:00:00.000Z' };
    const pages = await collect(connector, ctx, { checkpoint, window, cursor: null });
    expect(kraken.calls.find((call) => call.method === 'Ledgers')!.params.get('start')).toBe(FULL_START);
    expect(pages[0]!.window.from).toBe('2013-01-01T00:00:00.000Z');
  });

  it('resumes a saved window when the limits are unchanged', async () => {
    const { kraken, connector, ctx } = setup({ ledger });
    const checkpoint: KrakenCheckpoint = { lastTime: '2026-11-20T06:00:00.000Z', queryFrom: null, queryTo: null, mapping: MAPPING_VERSION };
    const window = { from: '2026-11-19T06:00:00.000Z', to: '2026-11-21T05:00:00.000Z' };
    const pages = await collect(connector, ctx, { checkpoint, window, cursor: null });
    expect(pages.every((page) => page.window === window)).toBe(true);
    expect(kraken.calls.find((call) => call.method === 'Ledgers')!.params.get('start')).toBe(String(Date.parse(window.from) / 1000 - CONTEXT - 1));
  });

  it.each([
    ['without limits', { lastTime: '2026-11-20T06:00:00.000Z' }],
    ['with a broken time', { lastTime: 'yesterday', queryFrom: null, queryTo: null, mapping: MAPPING_VERSION }],
    ['of an older mapping', { lastTime: '2026-11-20T06:00:00.000Z', queryFrom: null, queryTo: null }],
  ])('treats a checkpoint %s as unknown and runs a full backfill', async (_name, checkpoint) => {
    const { kraken, connector, ctx } = setup({ ledger });
    await collect(connector, ctx, { checkpoint, window: null, cursor: null });
    expect(kraken.calls.find((call) => call.method === 'Ledgers')!.params.get('start')).toBe(FULL_START);
  });

  it.each([
    ['there is no ledger', { error: [], result: { cursor: null } }, 'no ledger'],
    ['the cursor is not an object', { error: [], result: { ledger: {}, cursor: 'next-page', count: null } }, 'invalid cursor'],
    ['cursor.next is not a string', { error: [], result: { ledger: {}, cursor: { next: false } } }, 'invalid cursor'],
    ['ledger is an array', { error: [], result: { ledger: [], cursor: null } }, 'no ledger'],
    ['count says more entries but no cursor', { error: [], result: { ledger: {}, count: 120 } }, 'no cursor before the last entry'],
  ])('fails instead of ending the window when %s', async (_name, answer, message) => {
    const { connector, ctx } = setup({ methods: { Ledgers: answer } });
    await expect(collect(connector, ctx)).rejects.toThrow(message);
  });

  it('fails when a cursor comes back again (A, B, A)', async () => {
    const order = ['A', 'B', 'A'];
    const { connector, ctx } = setup({ methods: { Ledgers: () => ({ error: [], result: { ledger: {}, cursor: { next: order.shift() ?? null } } }) } });
    await expect(collect(connector, ctx)).rejects.toThrow('Kraken Ledgers returned a cursor twice');
  });

  it('never splits a group across pages and emits a resumed window again from its start', async () => {
    const many: Record<string, LedgerRow> = {};
    for (let i = 0; i < 600; i++) {
      const refid = `T${String(i).padStart(4, '0')}`;
      many[`LA${refid}`] = { refid, time: 1700000000 + i, type: 'trade', asset: 'ZCHF', amount: '-10', fee: '0.01' };
      many[`LB${refid}`] = { refid, time: 1700000000 + i, type: 'trade', asset: 'XXBT', amount: '0.0001', fee: '0' };
    }
    const { connector, ctx } = setup({ ledger: many });
    const pages = (await collect(connector, ctx)).filter((page) => page.entries.length > 0);
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.slice(0, -1).every((page) => !('checkpoint' in page))).toBe(true);
    for (const page of pages) {
      const groups = new Set(page.entries.map((entry) => entry.groupId));
      for (const group of groups) expect(page.entries.filter((entry) => entry.groupId === group)).toHaveLength(3);
    }
    const all = pages.flatMap((page) => page.entries.map((entry) => entry.externalId));
    expect(all).toHaveLength(1800);

    // Every page keeps the rows read as its cursor; the last one ends the window.
    expect(pages.every((page) => Object.keys((page.cursor as { rows: object }).rows).length === 1200)).toBe(true);
    expect(pages.at(-1)!.windowDone).toBe(true);
  });

  it('resumes a first import after a restart from the rows already read instead of from the end', async () => {
    const many: Record<string, LedgerRow> = {};
    for (let i = 0; i < 300; i++) {
      // Two rows per second, so a Kraken page of 50 often ends inside a second.
      many[`L${String(i).padStart(4, '0')}`] = { refid: `D${i}`, time: 1700000000 + Math.floor(i / 2), type: 'deposit', asset: 'ZCHF', amount: '1', fee: '0' };
    }
    const first = setup({ ledger: many, pageSize: 45 });
    const read: EntryPage[] = [];
    for await (const page of first.connector.fetchEntries!(first.ctx, { checkpoint: null, window: null, cursor: null })) {
      read.push(page);
      if (read.length === 3) break; // the server restarts here: 3 Kraken pages read, nothing emitted
    }
    const saved = read.at(-1)!;
    expect(saved.entries).toEqual([]);
    expect(Object.keys((saved.cursor as { rows: object }).rows)).toHaveLength(135);

    const second = setup({ ledger: many, pageSize: 45 });
    const pages = await collect(second.connector, second.ctx, { checkpoint: null, window: saved.window, cursor: saved.cursor });
    // It goes on at the oldest second read (end is inclusive), so it needs fewer Kraken calls than a new start.
    const firstCall = second.kraken.calls.find((call) => call.method === 'Ledgers')!;
    const oldest = Math.min(...Object.values((saved.cursor as { rows: Record<string, LedgerRow> }).rows).map((row) => row.time));
    expect(firstCall.params.get('end')).toBe(String(oldest + 1));
    // 168 rows are left (the oldest second and the one after it again included): 4 calls of 45 instead of 7 for all 300.
    expect(second.kraken.ledgerPages).toHaveLength(4);
    const ids = pages.flatMap((page) => page.entries.map((entry) => entry.externalId));
    expect(ids).toEqual(Object.keys(many).sort());
    expect(pages.at(-1)!.windowDone).toBe(true);
    expect(pages.every((page) => page.window === saved.window)).toBe(true);
  });

  it('misses no row of the oldest second read when row times have fractions', async () => {
    // Kraken row times have fractions: the restart came after .8 of a second was read, .4 of the same second was not.
    const rows: Record<string, LedgerRow> = {
      LA: { refid: 'A', time: 1700000000.4, type: 'deposit', asset: 'ZCHF', amount: '1', fee: '0' },
      LB: { refid: 'B', time: 1700000000.8, type: 'deposit', asset: 'ZCHF', amount: '2', fee: '0' },
      LC: { refid: 'C', time: 1700000005.1, type: 'deposit', asset: 'ZCHF', amount: '3', fee: '0' },
    };
    const { connector, ctx } = setup({ ledger: rows });
    const window = { from: '2013-01-01T00:00:00.000Z', to: '2026-11-21T06:00:00.000Z' };
    const cursor = { rows: { LB: rows.LB, LC: rows.LC }, mapping: MAPPING_VERSION, queryFrom: null, queryTo: null };
    const pages = await collect(connector, ctx, { checkpoint: null, window, cursor });
    expect(pages.every((page) => page.window === window)).toBe(true); // resumed, not a new window
    expect(pages.flatMap((page) => page.entries.map((entry) => entry.externalId))).toEqual(['LA', 'LB', 'LC']);
  });

  it('saves a large ledger now and then instead of with every page', async () => {
    const ledger = Object.fromEntries(Array.from({ length: 5000 }, (_, index) => [`L${index}`, { refid: `R${index}`, time: 1_700_000_000 + index, type: 'deposit', asset: 'XXBT', amount: '1', fee: '0' }]));
    const { connector, ctx } = setup({ ledger });
    const pages = await collect(connector, ctx);
    const saved = pages.filter((page) => page.progress?.label === 'Kraken ledger entries read').map((page) => Object.keys((page.cursor as { rows: object }).rows).length);
    // Every one of the first 50 calls, then only when 2 % more came.
    expect(saved.slice(0, 50)).toEqual(Array.from({ length: 50 }, (_, index) => (index + 1) * 50));
    expect(saved.length).toBeLessThan(90);
    expect(pages.flatMap((page) => page.entries)).toHaveLength(5000);
  });

  it('never reads past the end of a resumed window', async () => {
    const end = Date.parse('2026-11-21T05:00:00Z') / 1000;
    const rows: Record<string, LedgerRow> = {
      LA: { refid: 'A', time: end - 10, type: 'deposit', asset: 'ZCHF', amount: '1', fee: '0' },
      LB: { refid: 'B', time: end, type: 'deposit', asset: 'ZCHF', amount: '2', fee: '0' },
      LC: { refid: 'C', time: end + 0.5, type: 'deposit', asset: 'ZCHF', amount: '3', fee: '0' },
    };
    const { kraken, connector, ctx } = setup({ ledger: rows });
    const window = { from: '2013-01-01T00:00:00.000Z', to: '2026-11-21T05:00:00.000Z' };
    const cursor = { rows: { LB: rows.LB }, mapping: MAPPING_VERSION, queryFrom: null, queryTo: null };
    const pages = await collect(connector, ctx, { checkpoint: null, window, cursor });
    expect(kraken.calls.find((call) => call.method === 'Ledgers')!.params.get('end')).toBe(String(end));
    expect(pages.flatMap((page) => page.entries.map((entry) => entry.externalId))).toEqual(['LA', 'LB']);
  });

  it('keeps a split move joined when the window starts between its two halves', async () => {
    const half = (refid: string, time: number, subtype: string, asset: string, amount: string): LedgerRow => ({ refid, time, type: 'transfer', subtype, asset, amount, fee: '0' });
    const rows = { L1: half('R1', 1700000000, 'spottostaking', 'XETH.F', '-0.25'), L2: half('R2', 1700000017, 'stakingfromspot', 'ETH2.S', '0.25') };
    const { connector, ctx } = setup({ ledger: rows });
    // The last window ended so that this one starts 10 seconds after the first half.
    const checkpoint: KrakenCheckpoint = { lastTime: ledgerTime(1700000010 + 86_400), queryFrom: null, queryTo: null, mapping: MAPPING_VERSION };
    const pages = await collect(connector, ctx, { checkpoint, window: null, cursor: null });
    expect(pages.flatMap((page) => page.entries).map((entry) => [entry.externalId, entry.groupId])).toEqual([
      ['L1', 'R1'],
      ['L2', 'R1'],
    ]);
  });

  it('resumes the full re-read after a mapping change, although the old checkpoint is still stored', async () => {
    const { kraken, connector, ctx } = setup({ ledger, pageSize: 3 });
    const old = { lastTime: '2026-11-20T06:00:00.000Z', queryFrom: null, queryTo: null, mapping: MAPPING_VERSION - 1 };
    const read: EntryPage[] = [];
    for await (const page of connector.fetchEntries!(ctx, { checkpoint: old, window: null, cursor: null })) {
      read.push(page);
      if (read.length === 2) break; // restart while the re-read runs
    }
    const saved = read.at(-1)!;
    expect(saved.window.from).toBe('2013-01-01T00:00:00.000Z');
    const calls = kraken.calls.length;
    const pages = await collect(connector, ctx, { checkpoint: old, window: saved.window, cursor: saved.cursor });
    expect(pages.every((page) => page.window === saved.window)).toBe(true);
    const resumedEnd = kraken.calls.slice(calls).find((call) => call.method === 'Ledgers')!.params.get('end');
    expect(Number(resumedEnd)).toBeLessThan(Date.parse(saved.window.to) / 1000);
    expect(pages.flatMap((page) => page.entries).map(view)).toEqual(expected);
  });

  it('does not reuse saved rows read with other key limits: a first import starts a new full window', async () => {
    const { kraken, connector, ctx } = setup({ ledger });
    const window = { from: '2013-01-01T00:00:00.000Z', to: '2026-11-21T05:00:00.000Z' };
    const cursor = { rows: { L19AAA: ledger['L19AAA-TRANS-ETW001'] }, mapping: MAPPING_VERSION, queryFrom: '2025-01-01T00:00:00.000Z', queryTo: null };
    const pages = await collect(connector, ctx, { checkpoint: null, window, cursor });
    // A new window up to now (06:00), read from its end, not the saved one resumed at its oldest row.
    expect(pages[0]!.window).toEqual({ from: window.from, to: '2026-11-21T06:00:00.000Z' });
    expect(kraken.calls.find((call) => call.method === 'Ledgers')!.params.get('end')).toBe(String(Date.parse('2026-11-21T06:00:00Z') / 1000));
    expect(pages.flatMap((page) => page.entries).map(view)).toEqual(expected);
  });

  it('starts the window over when a saved cursor cannot be read', async () => {
    const { kraken, connector, ctx } = setup({ ledger });
    const window = { from: '2013-01-01T00:00:00.000Z', to: '2026-11-21T06:00:00.000Z' };
    const pages = await collect(connector, ctx, { checkpoint: null, window, cursor: { rows: 'broken' } });
    expect(kraken.calls.find((call) => call.method === 'Ledgers')!.params.get('end')).toBe(String(Date.parse(window.to) / 1000));
    expect(pages.flatMap((page) => page.entries).map(view)).toEqual(expected);
  });

  it('throws when the sync is aborted between Kraken pages', async () => {
    const abort = new AbortController();
    const { kraken, connector } = setup({ ledger, pageSize: 2 });
    const ctx = kraken.context(undefined, abort.signal);
    const pages: unknown[] = [];
    const run = async () => {
      for await (const page of connector.fetchEntries!(ctx, { checkpoint: null, window: null, cursor: null })) {
        pages.push(page);
        abort.abort(new Error('stopped'));
      }
    };
    await expect(run()).rejects.toThrow('stopped');
    expect(pages).toHaveLength(1);
  });

  it('throws when the sync is aborted while the entry pages are sent', async () => {
    const abort = new AbortController();
    const { kraken, connector } = setup({ ledger: deposits(1200) });
    const ctx = kraken.context(undefined, abort.signal);
    const pages: { windowDone: boolean; entries: unknown[] }[] = [];
    const run = async () => {
      for await (const page of connector.fetchEntries!(ctx, { checkpoint: null, window: null, cursor: null })) {
        pages.push(page);
        if (page.entries.length > 0) abort.abort(new Error('stopped'));
      }
    };
    await expect(run()).rejects.toThrow('stopped');
    expect(pages.some((page) => page.windowDone)).toBe(false);
  });

  it('asks a key with query_from only for history from that time', async () => {
    const { kraken, connector, ctx } = setup({ ledger, methods: { GetApiKeyInfo: apiKeyQueryFromSnake } });
    const pages = await collect(connector, ctx);
    expect(kraken.calls.find((call) => call.method === 'Ledgers')!.params.get('start')).toBe('1735689599');
    expect(pages[0]!.window.from).toBe('2013-01-01T00:00:00.000Z');
  });

  it('keeps the Starter counter under 15 with history calls costed at +4 in a simulated backfill', async () => {
    const { kraken, connector, ctx } = setup({ ledger: deposits(1000) });
    await connector.test(ctx);
    await connector.listAccounts(ctx);
    await connector.fetchBalances!(ctx);
    const pages = await collect(connector, ctx);
    const ledgerCalls = kraken.calls.filter((call) => call.method === 'Ledgers');
    expect(ledgerCalls).toHaveLength(20);
    expect(kraken.maxCounter()).toBeLessThan(15);
    expect(pages.flatMap((page) => page.entries)).toHaveLength(1000);
    // After the first burst, history calls come about every 12 s (4 / 0.33 per s).
    const gaps = ledgerCalls.slice(4).map((call, i) => call.time - ledgerCalls[i + 3]!.time);
    // 4 / 0.33 = 12.1 s: pins the +4 cost (+5 would give 15.2 s).
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(12_000);
    expect(Math.max(...gaps)).toBeLessThanOrEqual(12_200);
  });

  it('reads the ledger even when the futures cannot be read, and says so at the end', async () => {
    const fake = fakeKraken({ methods: { GetApiKeyInfo: { error: [], result: { permissions: ['query-funds', 'query-ledger', 'query-closed-trades'] } } }, ledger: { L1: { refid: 'R1', time: 1_795_000_000, type: 'deposit', asset: 'CHF', amount: '5', fee: '0' } } });
    const connector = createKrakenConnector(fake.clientOptions);
    const entries: string[] = [];
    const run = async () => {
      // The fake allows no other host: every call to the futures fails.
      const ctx = fake.context({ ...TEST_SECRETS, futuresKey: 'a', futuresSecret: 'b' });
      for await (const page of connector.fetchEntries!(ctx, { checkpoint: null, window: null, cursor: null })) entries.push(...page.entries.map((entry) => entry.externalId));
    };
    await expect(run()).rejects.toThrow(/futures/i);
    expect(entries).toEqual(['L1']);
    // A later run reads from the same time again until the futures answer: what was closed meanwhile is in the ledger.
    const last = { lastTime: ledgerTime(1_795_000_000), queryFrom: null, queryTo: null, mapping: MAPPING_VERSION };
    const pages: EntryPage[] = [];
    await expect(collect(connector, fake.context({ ...TEST_SECRETS, futuresKey: 'a', futuresSecret: 'b' }), { checkpoint: last, window: null, cursor: null }, { pages })).rejects.toThrow(/futures/i);
    expect(pages.at(-1)!.checkpoint).toMatchObject({ lastTime: last.lastTime });
  });

  it('lets go of a position when the futures key is gone', async () => {
    const fake = fakeKraken({ methods: { GetApiKeyInfo: { error: [], result: { permissions: ['query-funds', 'query-ledger', 'query-closed-trades'] } } }, ledger: {} });
    const ctx = { ...fake.context(), knownIds: () => ['position|PF_XBTUSD|2026-11-20T00:00:00.000Z|0.01'] };
    const pages = await collect(createKrakenConnector(fake.clientOptions), ctx);
    expect(pages.flatMap((page) => page.entries).map((entry) => [entry.asset, entry.amount])).toEqual([['KRAKEN-FUTURES:PF_XBTUSD', '-0.01']]);
  });

  it('the default connector is registered under the kind kraken', () => {
    expect(krakenConnector.kind).toBe('kraken');
    expect(krakenConnector.configFields.filter((field) => field.secret).map((field) => field.key)).toEqual(['apiKey', 'apiSecret', 'futuresKey', 'futuresSecret']);
  });
});

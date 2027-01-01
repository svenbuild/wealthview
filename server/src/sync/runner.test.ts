// Sync runner: idempotent storage, page transactions, crash resume, checkpoints, isKnown, assets, snapshots, errors.
import type { Connector, EntryPage, FetchStart, SyncContext } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import { listAccounts } from '../db/repo/accounts';
import { getAsset } from '../db/repo/assets';
import { listEntries } from '../db/repo/entries';
import { latestSnapshots } from '../db/repo/snapshots';
import { getSource, getSyncState } from '../db/repo/sources';
import { createHttp } from '../http/index';
import { fakeClock } from '../http/testing';
import { reconcile } from './reconcile';
import { runSourceSync } from './runner';
import { addSource, EXCHANGE_DATA, fakeConnector, rawEntry, setup } from './testing';

const signal = () => new AbortController().signal;

function rows(db: ReturnType<typeof setup>['db']) {
  return db.prepare('SELECT * FROM entry ORDER BY external_id').all();
}

/** Wraps a connector so that fetchEntries throws after `pages` pages (a crash in the middle of a window). */
function crashingAfter(connector: Connector, pages: number): Connector {
  return {
    ...connector,
    async *fetchEntries(ctx: SyncContext, start: FetchStart) {
      let count = 0;
      for await (const page of connector.fetchEntries!(ctx, start)) {
        if (count++ === pages) throw new Error('crash');
        yield page;
      }
    },
  };
}

describe('sync runner', () => {
  it('reads balances before entries, so entries settled meanwhile never look like a drift', async () => {
    const context = setup();
    const calls: string[] = [];
    const base = context.connectors.kraken;
    context.connectors.kraken = {
      ...base,
      async fetchBalances(ctx) {
        calls.push('balances');
        return base.fetchBalances!(ctx);
      },
      async *fetchEntries(ctx, start) {
        calls.push('entries');
        yield* base.fetchEntries!(ctx, start);
      },
    };
    const id = addSource(context, 'kraken');
    expect((await runSourceSync(context, getSource(context.db, id)!, signal())).error).toBeNull();
    expect(calls).toEqual(['balances', 'entries']);
  });

  it.each([['no number', 'abc'], ['nothing', ''], ['an exponent', '1e500'], ['401 digits', `1${'0'.repeat(400)}`]])('stores nothing of a page or report with %s as an amount: no number could be worked out any more', async (_what, amount) => {
    const [first, ...others] = EXCHANGE_DATA.entries;
    const context = setup({ connectors: { kraken: fakeConnector('kraken', { ...EXCHANGE_DATA, entries: [{ ...first!, amount }, ...others] }), revolutx: fakeConnector('revolutx', { ...EXCHANGE_DATA, balances: [{ ...EXCHANGE_DATA.balances[0]!, amount }] }) } });
    expect((await runSourceSync(context, getSource(context.db, addSource(context, 'kraken'))!, signal())).error).toContain('unreadable amount');
    expect(rows(context.db)).toHaveLength(0);
    expect((await runSourceSync(context, getSource(context.db, addSource(context, 'revolutx'))!, signal())).error).toContain('unreadable amount');
    expect(latestSnapshots(context.db)).toHaveLength(0);
  });

  it('stores an error and a time to try again also when a service asks for a wait without an end', async () => {
    const http = createHttp({ allowedHosts: ['api.kraken.com'], clock: fakeClock(), fetch: (async () => new Response('', { status: 429, headers: { 'retry-after': '1e300' } })) as typeof fetch });
    const asking = { ...setup().connectors.kraken, listAccounts: async (ctx: SyncContext) => ctx.http.json<never>('https://api.kraken.com/x') };
    const context = setup({ http, connectors: { kraken: asking } });
    const id = addSource(context, 'kraken');
    expect((await runSourceSync(context, getSource(context.db, id)!, signal())).error).toContain('Too many requests');
    expect(getSyncState(context.db, id)!.retryAt).toBe('2026-03-13T12:00:00.000Z');
  });

  it('keeps only the start of a long error', async () => {
    const failing = { ...setup().connectors.kraken, listAccounts: async () => Promise.reject(new Error('x'.repeat(100_000))) };
    const context = setup({ connectors: { kraken: failing } });
    const id = addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(getSyncState(context.db, id)!.lastError!.length).toBeLessThanOrEqual(1000);
  });

  it('stores accounts, entries, assets and snapshots; a second run keeps the same rows', async () => {
    const context = setup();
    const id = addSource(context, 'kraken');
    const first = await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(first).toEqual({ aborted: false, added: 5, pages: 1, error: null });
    const before = rows(context.db);
    expect(before).toHaveLength(5);
    const second = await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(second.added).toBe(0);
    expect(rows(context.db)).toEqual(before);

    expect(listAccounts(context.db, id)).toMatchObject([{ externalId: 'spot', backfillComplete: true }]);
    expect(getAsset(context.db, 'BTC')).toMatchObject({ name: 'Bitcoin', kind: 'crypto' });
    expect(latestSnapshots(context.db).map((item) => [item.assetId, item.amount])).toEqual([
      ['BTC', '0.0101'],
      ['CHF', '498'],
    ]);
    expect(getSyncState(context.db, id)).toMatchObject({ lastError: null, lastOkAt: '2026-03-10T12:00:00.000Z', window: null, cursor: null });
  });

  it('writes page, window and cursor together and resumes after a crash', async () => {
    const paged = fakeConnector('kraken', EXCHANGE_DATA, { pageSize: 1 });
    const context = setup({ connectors: { kraken: crashingAfter(paged, 2) } });
    const id = addSource(context, 'kraken');
    const crashed = await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(crashed).toMatchObject({ aborted: false, error: 'crash' });
    // Two pages stored: d1, then the whole trade group t1 (groups are never split).
    expect(listEntries(context.db).rows.map((entry) => entry.externalId).sort()).toEqual(['d1', 't1-btc', 't1-chf', 't1-fee']);
    const state = getSyncState(context.db, id)!;
    expect(state).toMatchObject({ cursor: 2, checkpoint: null, lastError: 'crash' });
    expect(state.window).not.toBeNull();
    expect(listAccounts(context.db, id)[0]!.backfillComplete).toBe(false);

    context.connectors.kraken = paged;
    const resumed = await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(resumed).toMatchObject({ aborted: false, error: null, added: 1 });
    expect(listEntries(context.db).total).toBe(5);
    expect(getSyncState(context.db, id)).toMatchObject({ window: null, cursor: null, checkpoint: { lastTime: '2026-03-05T10:00:00.000Z' }, lastError: null });
    expect(listAccounts(context.db, id)[0]!.backfillComplete).toBe(true);
  });

  it('stores the checkpoint and clears window and cursor only with windowDone', async () => {
    const pages: EntryPage[] = [
      { window: { from: 'a', to: 'b' }, entries: [rawEntry('spot', 'd1', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '1')], cursor: 'c1', windowDone: false, checkpoint: 'ignored' },
    ];
    const states: unknown[] = [];
    const context = setup();
    const connector: Connector = {
      ...fakeConnector('kraken', EXCHANGE_DATA),
      async *fetchEntries() {
        yield pages[0]!;
        states.push(getSyncState(context.db, 'src-kraken'));
        yield { window: { from: 'a', to: 'b' }, entries: [], cursor: 'c2', windowDone: true, checkpoint: { at: 'b' } };
      },
    };
    context.connectors.kraken = connector;
    addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, 'src-kraken')!, signal());
    expect(states[0]).toMatchObject({ checkpoint: null, window: { from: 'a', to: 'b' }, cursor: 'c1' });
    expect(getSyncState(context.db, 'src-kraken')).toMatchObject({ checkpoint: { at: 'b' }, window: null, cursor: null });
  });

  it('stores nothing of a page that fails (unknown account, missing checkpoint)', async () => {
    for (const bad of [
      { window: { from: 'a', to: 'b' }, entries: [rawEntry('spot', 'ok', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '1'), rawEntry('ghost', 'x', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '1')], cursor: 1, windowDone: false },
      { window: { from: 'a', to: 'b' }, entries: [rawEntry('spot', 'ok', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '1')], cursor: 1, windowDone: true },
    ] satisfies EntryPage[]) {
      const context = setup();
      context.connectors.kraken = {
        ...fakeConnector('kraken', EXCHANGE_DATA),
        async *fetchEntries() {
          yield bad;
        },
      };
      addSource(context, 'kraken');
      const outcome = await runSourceSync(context, getSource(context.db, 'src-kraken')!, signal());
      expect(outcome.error).not.toBeNull();
      expect(listEntries(context.db).total).toBe(0);
      expect(getSyncState(context.db, 'src-kraken')).toMatchObject({ window: null, cursor: null });
    }
  });

  it('answers isKnown from the entry table and passes deployment settings', async () => {
    const context = setup();
    const answers: boolean[] = [];
    const base = fakeConnector('kraken', EXCHANGE_DATA);
    context.connectors.kraken = {
      ...base,
      async *fetchEntries(ctx, start) {
        answers.push(ctx.isKnown('spot', 'd1'), ctx.isKnown('nope', 'd1'));
        expect(ctx.deployment).toEqual({ esploraUrl: null, bankMailDir: null, allowPrivateServers: false });
        yield* base.fetchEntries!(ctx, start);
      },
    };
    const id = addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, id)!, signal());
    await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(answers).toEqual([false, false, true, false]);
  });

  it('keeps backfill incomplete for a restricted history and adds minimal rows for undescribed assets', async () => {
    const data = {
      accounts: [{ externalId: 'spot', name: 'Spot', type: 'exchange' as const, chain: null, historyComplete: false }],
      entries: [rawEntry('spot', 'e1', '2026-03-01T10:00:00.000Z', 'deposit', 'EUR', '5'), rawEntry('spot', 'e2', '2026-03-01T11:00:00.000Z', 'deposit', 'DOGE', '5')],
      balances: [{ accountExternalId: 'spot', asset: 'EVM:1:0xabc', amount: '1', time: '2026-03-02T00:00:00.000Z', aligned: false, assetInfo: { id: 'EVM:1:0xabc', symbol: 'TOK', name: 'Token', kind: 'crypto' as const, decimals: 18 } }],
    };
    const context = setup({ connectors: { kraken: fakeConnector('kraken', data) } });
    const id = addSource(context, 'kraken');
    expect((await runSourceSync(context, getSource(context.db, id)!, signal())).error).toBeNull();
    expect(listAccounts(context.db, id)[0]!.backfillComplete).toBe(false);
    expect(getAsset(context.db, 'EUR')).toMatchObject({ kind: 'fiat', decimals: 2 });
    // A coin of the price registry gets its name and decimals from there.
    expect(getAsset(context.db, 'DOGE')).toMatchObject({ kind: 'crypto', symbol: 'DOGE', name: 'Dogecoin', decimals: 8 });
    expect(getAsset(context.db, 'EVM:1:0xabc')).toMatchObject({ symbol: 'TOK', decimals: 18 });
    expect(latestSnapshots(context.db).find((item) => item.assetId === 'EVM:1:0xabc')).toMatchObject({ amount: '1', aligned: false });
    // Ledger assets the report leaves out are stored as 0 at the report time, with the report's alignment.
    expect(latestSnapshots(context.db).find((item) => item.assetId === 'EUR')).toMatchObject({ amount: '0', time: '2026-03-02T00:00:00.000Z', aligned: false });
  });

  it('stores errors with secrets redacted and fails without a master key', async () => {
    const context = setup();
    context.connectors.kraken = { ...fakeConnector('kraken', EXCHANGE_DATA), listAccounts: async (ctx) => Promise.reject(new Error(`bad key ${ctx.secrets.apiKey}`)) };
    const id = addSource(context, 'kraken', 'src-kraken', { apiKey: 'super-secret-key' });
    const outcome = await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(outcome.error).toBe('bad key [redacted]');
    expect(getSyncState(context.db, id)!.lastError).toBe('bad key [redacted]');

    const noKey = { ...context, masterKey: null };
    expect((await runSourceSync(noKey, getSource(context.db, id)!, signal())).error).toMatch(/WV_MASTER_KEY_FILE/);
  });

  it('stops between pages when aborted, without storing an error', async () => {
    const context = setup({ connectors: { kraken: fakeConnector('kraken', EXCHANGE_DATA, { pageSize: 1 }) } });
    const id = addSource(context, 'kraken');
    const controller = new AbortController();
    const outcome = await runSourceSync(context, getSource(context.db, id)!, controller.signal, () => controller.abort());
    expect(outcome).toMatchObject({ aborted: true, error: null });
    expect(listEntries(context.db).total).toBe(1);
    expect(getSyncState(context.db, id)!.lastError).toBeNull();
  });

  it('stores each balance at its own normalized time and left-out assets as zeros, also for an empty report', async () => {
    const data = { ...EXCHANGE_DATA, balances: [...EXCHANGE_DATA.balances] };
    const context = setup({ connectors: { kraken: fakeConnector('kraken', data) } });
    const id = addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, id)!, signal());
    // Next report: only BTC, stamped without milliseconds; CHF was sold out and is no longer listed.
    data.balances = [{ accountExternalId: 'spot', asset: 'BTC', amount: '0.0101', time: '2026-03-10T00:00:00Z', aligned: true }];
    context.connectors.kraken = fakeConnector('kraken', { ...data, entries: [...EXCHANGE_DATA.entries, rawEntry('spot', 'late', '2026-03-09T10:00:00Z', 'deposit', 'BTC', '0')] });
    await runSourceSync(context, getSource(context.db, id)!, signal());
    // CHF, left out of the newest report, is stored as 0 at the report time.
    expect(latestSnapshots(context.db).map((item) => [item.assetId, item.amount, item.time])).toEqual([
      ['BTC', '0.0101', '2026-03-10T00:00:00.000Z'],
      ['CHF', '0', '2026-03-10T00:00:00.000Z'],
    ]);
    expect(reconcile(context.db).find((row) => row.symbol === 'CHF')).toMatchObject({ reported: '0', status: 'drift', snapshotTime: '2026-03-10T00:00:00.000Z' });
    expect(listEntries(context.db, { text: 'late' }).rows[0]!.time).toBe('2026-03-09T10:00:00.000Z');

    // An empty report still records its time: every earlier asset is stored as 0 again.
    context.connectors.kraken = fakeConnector('kraken', { ...EXCHANGE_DATA, balances: [] });
    context.clock.now = '2026-03-11T08:00:00.000Z';
    await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(latestSnapshots(context.db).map((item) => [item.assetId, item.amount, item.time])).toEqual([
      ['BTC', '0', '2026-03-11T08:00:00.000Z'],
      ['CHF', '0', '2026-03-11T08:00:00.000Z'],
    ]);
  });

  it('stores no balance for an account whose source names none', async () => {
    const futures = { externalId: 'futures', name: 'Kraken Futures', type: 'exchange', chain: null, historyComplete: true, balanceUnknown: true } as const;
    const data = { ...EXCHANGE_DATA, accounts: [...EXCHANGE_DATA.accounts, futures], entries: [...EXCHANGE_DATA.entries, rawEntry('futures', 'f', '2026-03-02T10:00:00Z', 'deposit', 'CHF', '50')] };
    const reporting = { ...data, accounts: [...EXCHANGE_DATA.accounts, { ...futures, balanceUnknown: false }], balances: [{ accountExternalId: 'futures', asset: 'CHF', amount: '50', time: '2026-03-02T10:00:00Z', aligned: false }] };
    const context = setup({ connectors: { kraken: fakeConnector('kraken', reporting) } });
    const id = addSource(context, 'kraken');
    // Named once, while there was a key for it: gone with the key.
    await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(reconcile(context.db).find((item) => item.accountName === futures.name)).toMatchObject({ reported: '50' });
    context.connectors.kraken = fakeConnector('kraken', data);
    await runSourceSync(context, getSource(context.db, id)!, signal());
    const row = reconcile(context.db).find((item) => item.accountName === futures.name);
    expect(row).toMatchObject({ computed: '50', reported: null, status: 'unavailable' });
    expect(row!.note).toContain('open position');
  });

  it('still stores the entries when the balance read fails, and fails the run with that error', async () => {
    const context = setup();
    context.connectors.kraken = { ...context.connectors.kraken, fetchBalances: () => Promise.reject(new Error('balance endpoint down')) };
    const id = addSource(context, 'kraken');
    const outcome = await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(outcome).toMatchObject({ added: 5, error: 'balance endpoint down' });
    expect(listEntries(context.db).total).toBe(5);
    expect(getSyncState(context.db, id)).toMatchObject({ lastError: 'balance endpoint down', lastOkAt: null });
  });

  it('dates the zeros of an empty report at the balance read, not after the entry fetch', async () => {
    const context = setup();
    const id = addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, id)!, signal());
    const base = fakeConnector('kraken', { ...EXCHANGE_DATA, balances: [] });
    context.connectors.kraken = {
      ...base,
      async *fetchEntries(ctx, start) {
        // The ledger scan takes a while: the clock moves on meanwhile.
        context.clock.now = '2026-03-11T09:00:00.000Z';
        yield* base.fetchEntries!(ctx, start);
      },
    };
    context.clock.now = '2026-03-11T08:00:00.000Z';
    await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(latestSnapshots(context.db).map((item) => item.time)).toEqual(['2026-03-11T08:00:00.000Z', '2026-03-11T08:00:00.000Z']);
  });

  it('replaces an earlier balance of the same time', async () => {
    const data = { ...EXCHANGE_DATA, balances: [...EXCHANGE_DATA.balances] };
    const context = setup({ connectors: { kraken: fakeConnector('kraken', data) } });
    const id = addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, id)!, signal());
    // Same time as before, CHF no longer listed: the old CHF row of that time must not survive.
    context.connectors.kraken = fakeConnector('kraken', { ...data, balances: [EXCHANGE_DATA.balances[1]!] });
    await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(latestSnapshots(context.db).map((item) => [item.assetId, item.amount])).toEqual([
      ['BTC', '0.0101'],
      ['CHF', '0'],
    ]);
    expect(reconcile(context.db).find((row) => row.symbol === 'CHF')).toMatchObject({ reported: '0', status: 'drift' });
  });

  it('compares each balance with the entries up to its own observation time', async () => {
    const data = {
      accounts: EXCHANGE_DATA.accounts,
      entries: [rawEntry('spot', 'd1', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100'), rawEntry('spot', 'd2', '2026-03-09T12:00:00.000Z', 'deposit', 'CHF', '50')],
      balances: [
        { accountExternalId: 'spot', asset: 'CHF', amount: '100', time: '2026-03-09T11:00:00.000Z', aligned: true },
        { accountExternalId: 'spot', asset: 'BTC', amount: '0', time: '2026-03-09T13:00:00.000Z', aligned: true },
      ],
      assets: EXCHANGE_DATA.assets,
    };
    const context = setup({ connectors: { kraken: fakeConnector('kraken', data) } });
    const id = addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, id)!, signal());
    // CHF was read at 11:00, before the noon deposit.
    expect(reconcile(context.db)).toMatchObject([{ symbol: 'CHF', computed: '100', reported: '100', status: 'ok', snapshotTime: '2026-03-09T11:00:00.000Z' }]);
  });

  it('lets a newer report win over an earlier empty one, even with an older observation time', async () => {
    const data = { accounts: EXCHANGE_DATA.accounts, entries: [rawEntry('spot', 'd1', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '100')], balances: [] };
    const context = setup({ connectors: { kraken: fakeConnector('kraken', data) }, now: '2026-03-10T12:00:00.000Z' });
    const id = addSource(context, 'kraken');
    await runSourceSync(context, getSource(context.db, id)!, signal());
    context.clock.now = '2026-03-10T13:00:00.000Z';
    context.connectors.kraken = fakeConnector('kraken', { ...data, balances: [{ accountExternalId: 'spot', asset: 'CHF', amount: '100', time: '2026-03-10T11:00:00.000Z', aligned: true }] });
    await runSourceSync(context, getSource(context.db, id)!, signal());
    expect(reconcile(context.db)).toMatchObject([{ symbol: 'CHF', reported: '100', status: 'ok' }]);
  });

  it('accepts empty progress pages inside a window and stores each page before asking for the next', async () => {
    const context = setup();
    const known: boolean[] = [];
    const window = { from: '2026-03-01T00:00:00.000Z', to: '2026-03-10T00:00:00.000Z' };
    context.connectors.kraken = {
      ...fakeConnector('kraken', EXCHANGE_DATA),
      async *fetchEntries(ctx) {
        // Kraken style: pages with progress only while a window is read.
        yield { window, entries: [], cursor: 'a', windowDone: false, progress: { done: 1, total: 3, label: 'ledger' } };
        yield { window, entries: [rawEntry('spot', 'd1', '2026-03-01T10:00:00.000Z', 'deposit', 'CHF', '1000')], cursor: 'b', windowDone: false };
        known.push(ctx.isKnown('spot', 'd1'));
        yield { window, entries: [], cursor: 'c', windowDone: false, progress: { done: 2, total: 3, label: 'ledger' } };
        known.push(ctx.isKnown('spot', 'd1'));
        yield { window, entries: [], cursor: 'd', windowDone: true, checkpoint: { at: window.to } };
      },
    };
    const id = addSource(context, 'kraken');
    const states: unknown[] = [];
    await runSourceSync(context, getSource(context.db, id)!, signal(), (progress) => {
      if (progress) states.push(getSyncState(context.db, id)!.cursor);
    });
    // The page with d1 was stored before the connector asked isKnown for it.
    expect(known).toEqual([true, true]);
    expect(states).toEqual(['a', 'c']);
    expect(getSyncState(context.db, id)).toMatchObject({ checkpoint: { at: window.to }, window: null, cursor: null, lastError: null });
  });

  it('stores no error when a run is stopped inside a connector call', async () => {
    const context = setup();
    const controller = new AbortController();
    context.connectors.kraken = {
      ...fakeConnector('kraken', EXCHANGE_DATA),
      listAccounts: async () => {
        controller.abort();
        throw new Error('This operation was aborted');
      },
    };
    const id = addSource(context, 'kraken');
    expect(await runSourceSync(context, getSource(context.db, id)!, controller.signal)).toMatchObject({ aborted: true, error: null });
    expect(getSyncState(context.db, id)!.lastError).toBeNull();
  });
});

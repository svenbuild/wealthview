// Sync service: overrides before recompute, both currencies in one transaction, serialized recompute, source locks,
// no overlapping runs, failing sources, config changes, the scheduler (intervals, prices, top-up, backup, demo).
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { RetryLaterError, type Connector, type SyncContext } from '@wealthview/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { listBackups } from '../backup/index';
import { asXpub, ZPUB } from '../connectors/hardwarewallet/__fixtures__/fakes';
import { onekeyConnector } from '../connectors/hardwarewallet/index';
import apiKeyWriteCamel from '../connectors/kraken/__fixtures__/apikey-write-camel.json';
import { createKrakenConnector } from '../connectors/kraken/index';
import { fakeKraken, TEST_SECRETS } from '../connectors/kraken/testing';
import { listAccounts, upsertAccount } from '../db/repo/accounts';
import { readEngineMeta } from '../db/repo/derived';
import { listEntries, setOverride, upsertEntries } from '../db/repo/entries';
import { insertSnapshots } from '../db/repo/snapshots';
import { getSource, getSyncState, insertSource, saveSyncState } from '../db/repo/sources';
import { readPositions } from '../db/testing';
import { duplicateNotes } from './duplicates';
import { createSyncService } from './index';
import { fakeInputs } from './fakeEngine';
import { createLock } from './lock';
import { reconcile } from './reconcile';
import { TEST_DATA_DIR } from '../testServer';
import { addPrices, addSource, EXCHANGE_DATA, fakeConnector, rawEntry, setup, silentLog } from './testing';

vi.mock('../engine/index', () => import('./fakeEngine'));

afterEach(() => {
  fakeInputs.length = 0;
  vi.restoreAllMocks();
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => (resolve = done));
  return { promise, resolve };
}

async function syncAndWait(context: ReturnType<typeof setup>, sourceId: string) {
  const answer = await context.sync.syncNow(sourceId);
  await context.sync.idle();
  return answer;
}

describe('lock', () => {
  it('runs tasks one after another, also after a failure', async () => {
    const lock = createLock();
    const events: string[] = [];
    const task = (name: string, fail = false) => async () => {
      events.push(`start ${name}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
      events.push(`end ${name}`);
      if (fail) throw new Error(name);
    };
    await Promise.allSettled([lock.run(task('a', true)), lock.run(task('b'))]);
    expect(events).toEqual(['start a', 'end a', 'start b', 'end b']);
  });
});

describe('recompute', () => {
  it('applies overrides first and publishes CHF and USD', async () => {
    const context = setup();
    addPrices(context.db);
    const id = addSource(context, 'kraken');
    await syncAndWait(context, id);
    const entries = listEntries(context.db).rows;
    const reward = entries.find((entry) => entry.externalId === 'r1')!;
    const deposit = entries.find((entry) => entry.externalId === 'd1')!;
    setOverride(context.db, { entryId: reward.id, kindOverride: null, chfValueOverride: null, ignored: true });
    setOverride(context.db, { entryId: deposit.id, kindOverride: 'adjustment', chfValueOverride: 999, ignored: false });
    fakeInputs.length = 0;
    await context.sync.recompute();

    expect(fakeInputs.map((input) => input.currency)).toEqual(['CHF', 'USD']);
    const input = fakeInputs[0]!;
    expect(input.today).toBe('2026-03-10');
    expect(input.entries.map((entry) => entry.externalId)).not.toContain('r1');
    expect(input.entries.find((entry) => entry.id === deposit.id)).toMatchObject({ kind: 'adjustment', chfValueOverride: 999 });
    expect(input.accounts.map((account) => account.id)).toContain('transit');
    // USD run: prices converted (BTC 49'000 CHF / 0.9 on the first day), CHF priced too.
    expect(fakeInputs[1]!.prices.find((price) => price.assetId === 'BTC' && price.day === '2026-03-01')!.price).toBeCloseTo(49_000 / 0.9);
    expect(fakeInputs[1]!.prices.some((price) => price.assetId === 'CHF')).toBe(true);
    expect(readPositions(context.db, 'CHF').length).toBeGreaterThan(0);
    expect(readPositions(context.db, 'USD').length).toBeGreaterThan(0);
  });

  it('writes nothing when one currency fails, so the last complete result stays', async () => {
    const context = setup();
    addPrices(context.db);
    await syncAndWait(context, addSource(context, 'kraken'));
    const before = readPositions(context.db, 'CHF');
    const engine = await import('./fakeEngine');
    const original = engine.recompute;
    const spy = vi.spyOn(engine, 'recompute').mockImplementation((input) => {
      if (input.currency === 'USD') throw new Error('USD failed');
      return { ...original(input), positions: [] };
    });
    await expect(context.sync.recompute()).rejects.toThrow('USD failed');
    expect(spy).toHaveBeenCalledTimes(2);
    expect(readPositions(context.db, 'CHF')).toEqual(before);
  });

  it('does not wait for a running price refresh; price refreshes run one at a time', async () => {
    const context = setup();
    const id = addSource(context, 'kraken');
    await syncAndWait(context, id);
    context.clock.now = '2026-03-11T00:50:00.000Z';
    saveSyncState(context.db, id, { lastRunAt: context.clock.now });
    const gate = deferred();
    const order: string[] = [];
    context.prices.refresh = async (kind) => {
      order.push(`${kind} start`);
      if (kind === 'latest') await gate.promise;
      order.push(`${kind} end`);
      return { daily: 0, latest: 0, unpriced: [] };
    };
    fakeInputs.length = 0;
    await context.sync.tick();
    // Latest refresh blocks; the top-up's daily refresh waits for it, an explicit recompute does not.
    await context.sync.recompute();
    order.push('recompute');
    await context.sync.changeSource(id, { name: 'Renamed' });
    expect(order).toEqual(['latest start', 'recompute']);
    gate.resolve();
    await context.sync.idle();
    expect(order).toEqual(['latest start', 'recompute', 'latest end', 'daily start', 'daily end']);
    // The explicit recompute and the one after the top-up: two runs of two currencies each.
    expect(fakeInputs).toHaveLength(4);
  });
});

describe('sync runs', () => {
  it('refreshes daily prices and recomputes after a sync', async () => {
    const context = setup();
    const id = addSource(context, 'kraken');
    expect(await syncAndWait(context, id)).toEqual({ started: true, message: null });
    expect(context.prices.calls).toEqual(['daily']);
    expect(fakeInputs).toHaveLength(2);
    expect(readEngineMeta(context.db, 'USD')).not.toBeNull();
  });

  /** A price service whose daily run stores the needed days, then hangs in the market history until the gate opens. */
  function hangingHistory() {
    const context = setup();
    const gate = deferred();
    const order: string[] = [];
    context.prices.refresh = async (kind, onNeeded) => {
      order.push(`${kind} start`);
      onNeeded?.();
      if (kind === 'daily') await gate.promise;
      order.push(`${kind} end`);
      return { daily: 0, latest: 0, unpriced: [] };
    };
    return { context, gate, order };
  }
  const pause = () => new Promise((resolve) => setTimeout(resolve, 10));

  it('a sync ends with its numbers published while the market history still loads; idle and stop wait for it', async () => {
    const { context, gate, order } = hangingHistory();
    const id = addSource(context, 'kraken');
    await context.sync.syncNow(id);
    await vi.waitFor(() => expect(context.sync.running()).toEqual([]));
    expect(readEngineMeta(context.db, 'CHF')).not.toBeNull();
    const ended: string[] = [];
    const idle = context.sync.idle().then(() => ended.push('idle'));
    const stop = context.sync.stop().then(() => ended.push('stop'));
    await pause();
    expect(ended).toEqual([]);
    expect(order).toEqual(['daily start']);
    gate.resolve();
    await Promise.all([idle, stop]);
    expect(order).toEqual(['daily start', 'daily end']);
    expect(fakeInputs).toHaveLength(2);
  });

  it('another sync and a latest refresh wait for the running market history; removing the source does not', async () => {
    const { context, gate, order } = hangingHistory();
    const id = addSource(context, 'kraken');
    const other = addSource(context, 'revolutx');
    await context.sync.syncNow(id);
    await vi.waitFor(() => expect(context.sync.running()).toEqual([]));
    saveSyncState(context.db, id, { lastRunAt: context.clock.now });
    // Due: the other source and the latest prices (and the top-up of the day).
    await context.sync.tick();
    await context.sync.removeSource(id);
    await pause();
    expect(order).toEqual(['daily start']);
    expect(context.sync.running()).toEqual([other]);
    gate.resolve();
    await context.sync.idle();
    expect(order.length).toBe(8);
    for (let index = 0; index < order.length; index += 2) expect(order[index + 1]).toBe(order[index]!.replace('start', 'end'));
  });

  it.each([
    ['once when it ends on the same day', '2026-03-10T23:59:00.000Z', ['2026-03-10']],
    ['once more when midnight UTC passed meanwhile', '2026-03-11T00:01:00.000Z', ['2026-03-10', '2026-03-11']],
  ])('a sync whose market history loads on recomputes %s', async (_, end, days) => {
    const { context, gate } = hangingHistory();
    context.clock.now = '2026-03-10T23:58:00.000Z';
    await context.sync.syncNow(addSource(context, 'kraken'));
    await vi.waitFor(() => expect(context.sync.running()).toEqual([]));
    context.clock.now = end;
    gate.resolve();
    await context.sync.idle();
    // Each recompute runs the engine for CHF and USD.
    expect(fakeInputs.map((input) => input.today)).toEqual(days.flatMap((day) => [day, day]));
  });

  // The top-up, a manual entry and Settings ask without a sync: the one running source is another one then too.
  it.each(['a sync', 'no sync'])('while another source syncs, the numbers wait for the market history (asked for by %s)', async (by) => {
    const { context, gate, order } = hangingHistory();
    const other = deferred();
    const base = context.connectors.revolutx;
    context.connectors.revolutx = { ...base, listAccounts: async (ctx) => (await other.promise, base.listAccounts(ctx)) };
    await context.sync.syncNow(addSource(context, 'revolutx'));
    if (by === 'a sync') await context.sync.syncNow(addSource(context, 'kraken'));
    else void context.sync.refreshAndRecompute();
    await vi.waitFor(() => expect(order).toEqual(['daily start']));
    await pause();
    expect(fakeInputs).toHaveLength(0);
    gate.resolve();
    // The other source still syncs.
    await vi.waitFor(() => expect(fakeInputs).toHaveLength(2));
    other.resolve();
    await context.sync.idle();
  });

  it('a price refresh that fails before the needed days are stored still ends the sync with a recompute', async () => {
    const context = setup();
    context.prices.refresh = () => Promise.reject(new Error('no prices'));
    await syncAndWait(context, addSource(context, 'kraken'));
    expect(context.sync.running()).toEqual([]);
    expect(fakeInputs).toHaveLength(2);
  });

  it('never overlaps runs of one source and refuses unknown or disabled sources', async () => {
    const context = setup();
    const gate = deferred();
    const base = fakeConnector('kraken', EXCHANGE_DATA);
    context.connectors.kraken = { ...base, listAccounts: async (ctx) => (await gate.promise, base.listAccounts(ctx)) };
    const id = addSource(context, 'kraken');
    expect(await context.sync.syncNow(id)).toEqual({ started: true, message: null });
    expect(context.sync.running()).toEqual([id]);
    expect(await context.sync.syncNow(id)).toMatchObject({ started: false });
    gate.resolve();
    await context.sync.idle();
    expect(context.sync.running()).toEqual([]);
    expect(listEntries(context.db).total).toBe(5);
    expect(await context.sync.syncNow('nope')).toMatchObject({ started: false, message: 'Unknown source' });
    await context.sync.changeSource(id, { enabled: false });
    expect(await context.sync.syncNow(id)).toMatchObject({ started: false, message: 'The source is disabled' });
  });

  it('one failing source does not stop the others', async () => {
    const context = setup({ connectors: { revolutx: fakeConnector('revolutx', EXCHANGE_DATA, { failWith: 'HTTP 503' }) } });
    const good = addSource(context, 'kraken');
    const bad = addSource(context, 'revolutx');
    await context.sync.tick();
    await context.sync.idle();
    expect(getSyncState(context.db, bad)!.lastError).toBe('HTTP 503');
    expect(getSyncState(context.db, good)).toMatchObject({ lastError: null, lastOkAt: '2026-03-10T12:00:00.000Z' });
    expect(listEntries(context.db, { sourceId: good }).total).toBe(5);
  });
});

describe('config changes', () => {
  function walletConnector(): Connector {
    const base = fakeConnector('onekey', { accounts: [], balances: [], entries: [] });
    return {
      ...base,
      listAccounts: async (ctx) =>
        ((ctx.config.wallets as string[] | undefined) ?? []).map((wallet) => ({ externalId: wallet, name: wallet, type: 'wallet', chain: 'btc', historyComplete: true })),
    };
  }

  it('reset the sync state and delete removed wallets with their entries; other changes keep the state', async () => {
    const context = setup({ connectors: { onekey: walletConnector() } });
    const id = addSource(context, 'onekey');
    await context.sync.changeSource(id, { config: { wallets: ['a', 'b'] } });
    await syncAndWait(context, id);
    expect(listAccounts(context.db, id).map((account) => account.externalId)).toEqual(['a', 'b']);
    saveSyncState(context.db, id, { checkpoint: { height: 5 } });

    await context.sync.changeSource(id, { name: 'Renamed', syncIntervalMin: 30 });
    expect(getSyncState(context.db, id)!.checkpoint).toEqual({ height: 5 });

    fakeInputs.length = 0;
    await context.sync.changeSource(id, { config: { wallets: ['a'] } });
    expect(listAccounts(context.db, id).map((account) => account.externalId)).toEqual(['a']);
    expect(getSyncState(context.db, id)).toMatchObject({ checkpoint: null, window: null, cursor: null });
    // Accounts were deleted, so the derived tables are recomputed.
    expect(fakeInputs).toHaveLength(2);
  });

  it('wait for a running sync of the same source', async () => {
    const context = setup({ connectors: { onekey: walletConnector() } });
    const id = addSource(context, 'onekey');
    await context.sync.changeSource(id, { config: { wallets: ['a'] } });
    const gate = deferred();
    const connector = context.connectors.onekey;
    // The run waits in fetchBalances, before any entry is fetched.
    context.connectors.onekey = {
      ...connector,
      async fetchBalances() {
        await gate.promise;
        return [];
      },
      async *fetchEntries() {
        yield { window: { from: 'a', to: 'b' }, entries: [], cursor: null, windowDone: true, checkpoint: { height: 9 } };
      },
    };
    await context.sync.syncNow(id);
    let changed = false;
    const change = context.sync.changeSource(id, { config: { wallets: ['a', 'c'] } }).then(() => (changed = true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(changed).toBe(false);
    gate.resolve();
    await change;
    // The reset ran after the sync stored its checkpoint.
    expect(getSyncState(context.db, id)!.checkpoint).toBeNull();
  });

  it('refuse settings the connector cannot list accounts for, and secrets without a master key', async () => {
    const context = setup({ connectors: { onekey: { ...walletConnector(), listAccounts: () => Promise.reject(new Error('bad xpub')) } }, masterKey: null });
    const id = addSource(context, 'onekey');
    await expect(context.sync.changeSource(id, { config: { wallets: ['x'] } })).rejects.toMatchObject({ statusCode: 400, message: /bad xpub/ });
    await expect(context.sync.changeSource(id, { secrets: { apiKey: 'k' } })).rejects.toMatchObject({ statusCode: 400 });
    await expect(context.sync.changeSource('nope', { name: 'x' })).rejects.toMatchObject({ statusCode: 404 });
  });

  it('delete a source after stopping its sync', async () => {
    const context = setup({ connectors: { kraken: fakeConnector('kraken', EXCHANGE_DATA, { pageSize: 1 }) } });
    const id = addSource(context, 'kraken');
    await context.sync.syncNow(id);
    await context.sync.removeSource(id);
    await context.sync.idle();
    expect(listEntries(context.db).total).toBe(0);
    expect(listAccounts(context.db, id)).toEqual([]);
  });
});

describe('scheduler', () => {
  it('stores pages a connector has at hand in one go, so a price refresh at the same time knows every new coin', async () => {
    const coins = Array.from({ length: 30 }, (_, index) => `COIN${index}`);
    const entries = coins.map((coin, index) => rawEntry('spot', coin, `2026-03-0${1 + (index % 9)}T10:00:00.000Z`, 'deposit', coin, '1'));
    const kraken = fakeConnector('kraken', { ...EXCHANGE_DATA, entries, balances: [] }, { pageSize: 1 });
    // Like a real one: the balances come over the network first, then the pages follow without another wait.
    const slow = { ...kraken, fetchBalances: async () => (await new Promise((resolve) => setTimeout(resolve, 5)), []) };
    const context = setup({ connectors: { kraken: slow }, now: '2026-03-10T00:40:00.000Z' });
    const id = addSource(context, 'kraken');
    // Other work of the server looks at the coins again and again while the sync runs.
    const seen = new Set<number>();
    const look = () => seen.add((context.db.prepare("SELECT COUNT(*) FROM asset WHERE id LIKE 'COIN%'").pluck().get() as number));
    const timer = { stop: false };
    const watch = (): void => {
      look();
      if (!timer.stop) setImmediate(watch);
    };
    watch();
    await context.sync.syncNow(id);
    await context.sync.idle();
    timer.stop = true;
    look();
    expect([...seen]).toEqual([0, coins.length]);
  });

  it('syncs due sources, refreshes latest prices every 15 minutes and tops up daily prices after 00:45 UTC', async () => {
    const context = setup({ now: '2026-03-10T00:40:00.000Z' });
    const id = addSource(context, 'kraken');
    await context.sync.tick();
    await context.sync.idle();
    expect(getSyncState(context.db, id)!.lastRunAt).toBe('2026-03-10T00:40:00.000Z');
    // Latest refresh, then the post-sync daily refresh; no top-up before 00:45.
    expect(context.prices.calls).toEqual(['latest', 'daily']);

    context.clock.now = '2026-03-10T00:50:00.000Z';
    fakeInputs.length = 0;
    await context.sync.tick();
    await context.sync.idle();
    // Not due again (interval 60 min), latest not due (10 min), the top-up runs with a recompute.
    expect(context.prices.calls).toEqual(['latest', 'daily', 'daily']);
    expect(fakeInputs).toHaveLength(2);

    context.clock.now = '2026-03-10T01:41:00.000Z';
    await context.sync.tick();
    await context.sync.idle();
    expect(getSyncState(context.db, id)!.lastRunAt).toBe('2026-03-10T01:41:00.000Z');
    expect(context.prices.calls).toEqual(['latest', 'daily', 'daily', 'latest', 'daily']);
  });

  it('after a provider asked to wait, the scheduler starts the source only once the pause is over', async () => {
    const context = setup({ now: '2026-03-10T10:00:00.000Z' });
    const id = addSource(context, 'kraken');
    const base = context.connectors.kraken;
    let refusing = true;
    let runs = 0;
    context.connectors.kraken = {
      ...base,
      async fetchBalances(ctx) {
        runs++;
        if (refusing) throw new RetryLaterError('The data service is rate-limiting requests.', new Date('2026-03-10T11:30:00.000Z'));
        return base.fetchBalances!(ctx);
      },
    };
    await context.sync.tick();
    await context.sync.idle();
    expect(getSyncState(context.db, id)).toMatchObject({ lastError: 'The data service is rate-limiting requests.', retryAt: '2026-03-10T11:30:00.000Z' });
    // Interval of 60 min is over, the pause is not.
    context.clock.now = '2026-03-10T11:05:00.000Z';
    await context.sync.tick();
    await context.sync.idle();
    expect(runs).toBe(1);
    refusing = false;
    context.clock.now = '2026-03-10T11:30:00.000Z';
    await context.sync.tick();
    await context.sync.idle();
    expect(runs).toBe(2);
    expect(getSyncState(context.db, id)).toMatchObject({ lastError: null, retryAt: null, lastOkAt: '2026-03-10T11:30:00.000Z' });
  });

  it('writes the nightly backup once a day from 02:00 UTC on, never in demo mode', async () => {
    for (const demo of [false, true]) {
      const context = setup({ demo, now: '2026-03-10T01:59:00.000Z' });
      context.config.dataDir = mkdtempSync(join(TEST_DATA_DIR, 'backup-'));
      await context.sync.tick();
      await context.sync.idle();
      expect(listBackups(context.config)).toEqual([]);
      context.clock.now = '2026-03-10T02:00:00.000Z';
      await context.sync.tick();
      await context.sync.idle();
      expect(listBackups(context.config)).toEqual(demo ? [] : ['wealthview-2026-03-10.db']);
    }
  });

  it('does nothing in demo mode and skips disabled sources', async () => {
    const demo = setup({ demo: true });
    addSource(demo, 'kraken');
    await demo.sync.tick();
    expect(demo.sync.running()).toEqual([]);
    expect(demo.prices.calls).toEqual([]);

    const context = setup();
    const id = addSource(context, 'kraken');
    await context.sync.changeSource(id, { enabled: false });
    await context.sync.tick();
    expect(context.sync.running()).toEqual([]);
  });

  it('start recomputes once', async () => {
    const context = setup({ demo: true });
    context.sync.start();
    await vi.waitFor(() => expect(fakeInputs).toHaveLength(2));
    await context.sync.stop();
  });

  it('stop ends a running sync and waits for it; no sync starts afterwards', async () => {
    const gate = deferred();
    const kraken = fakeConnector('kraken', EXCHANGE_DATA);
    const context = setup({ connectors: { kraken: { ...kraken, fetchBalances: async () => (await gate.promise, []) } } });
    const id = addSource(context, 'kraken');
    await context.sync.syncNow(id);
    let stopped = false;
    const stop = context.sync.stop().then(() => (stopped = true));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(stopped).toBe(false);
    gate.resolve();
    await stop;
    expect(context.sync.running()).toEqual([]);
    // Aborted while it waited: no entry was fetched any more.
    expect(listEntries(context.db).total).toBe(0);
    expect(await context.sync.syncNow(id)).toEqual({ started: false, message: 'The server is shutting down' });
  });
});

describe('source changes during a sync', () => {
  /** A source whose sync blocks in listAccounts until the gate opens. */
  function blockedSync() {
    const context = setup();
    const gate = deferred();
    const base = fakeConnector('kraken', EXCHANGE_DATA);
    context.connectors.kraken = { ...base, listAccounts: async (ctx) => (await gate.promise, base.listAccounts(ctx)) };
    return { context, gate, id: addSource(context, 'kraken') };
  }

  it('rename and disable at once without waiting for the running sync', async () => {
    const { context, gate, id } = blockedSync();
    await context.sync.syncNow(id);
    await context.sync.changeSource(id, { name: 'Renamed', enabled: false, syncIntervalMin: 15 });
    expect(getSource(context.db, id)).toMatchObject({ name: 'Renamed', enabled: false, syncIntervalMin: 15 });
    gate.resolve();
    await context.sync.idle();
  });

  it('a sync queued behind a config change does not run once the change disabled the source', async () => {
    const context = setup();
    const gate = deferred();
    const base = fakeConnector('kraken', EXCHANGE_DATA);
    // Listing the accounts of the new config blocks, so the change holds the source lock.
    context.connectors.kraken = { ...base, listAccounts: async (ctx) => (ctx.config.a ? (await gate.promise, base.listAccounts(ctx)) : base.listAccounts(ctx)) };
    const id = addSource(context, 'kraken');
    const change = context.sync.changeSource(id, { config: { a: 1 }, enabled: false });
    expect(await context.sync.syncNow(id)).toMatchObject({ started: true });
    gate.resolve();
    await change;
    await context.sync.idle();
    expect(getSyncState(context.db, id)!.lastRunAt).toBeNull();
    expect(listEntries(context.db).total).toBe(0);
  });

  it('a rename that repeats the unchanged config needs no readable secrets', async () => {
    const context = setup({ masterKey: null });
    const id = addSource(context, 'kraken');
    context.db.prepare('UPDATE source SET secret_enc = ? WHERE id = ?').run(Buffer.from('{"apiKey":"sealed"}'), id);
    await context.sync.changeSource(id, { name: 'Renamed', config: {} });
    expect(getSource(context.db, id)!.name).toBe('Renamed');
  });

  it('an explicit config that restores the stored one waits for a pending change and wins', async () => {
    const context = setup();
    const gate = deferred();
    const base = fakeConnector('kraken', EXCHANGE_DATA);
    context.connectors.kraken = { ...base, listAccounts: async (ctx) => (ctx.config.b ? (await gate.promise, base.listAccounts(ctx)) : base.listAccounts(ctx)) };
    const id = addSource(context, 'kraken');
    const first = context.sync.changeSource(id, { config: { b: 1 } });
    const second = context.sync.changeSource(id, { config: {} });
    gate.resolve();
    await Promise.all([first, second]);
    expect(getSource(context.db, id)!.config).toEqual({});
  });

  it('a config change stops the running sync, and the same config in another key order is no change', async () => {
    const context = setup({ connectors: { kraken: fakeConnector('kraken', EXCHANGE_DATA, { pageSize: 1 }) } });
    const id = addSource(context, 'kraken');
    await context.sync.changeSource(id, { config: { a: 1, b: 2 } });
    saveSyncState(context.db, id, { checkpoint: { keep: true } });
    await context.sync.changeSource(id, { config: { b: 2, a: 1 } });
    expect(getSyncState(context.db, id)!.checkpoint).toEqual({ keep: true });
    // An empty object and an empty list are different settings.
    await context.sync.changeSource(id, { config: { a: 1, b: {} } });
    saveSyncState(context.db, id, { checkpoint: { keep: true } });
    await context.sync.changeSource(id, { config: { a: 1, b: [] } });
    expect(getSyncState(context.db, id)!.checkpoint).toBeNull();

    // A sync that stored its first page and then waits for the connector.
    const gate = deferred();
    const paged = context.connectors.kraken;
    context.connectors.kraken = {
      ...paged,
      async *fetchEntries(ctx, start) {
        let first = true;
        for await (const page of paged.fetchEntries!(ctx, start)) {
          if (!first) await gate.promise;
          first = false;
          yield page;
        }
      },
    };
    await context.sync.syncNow(id);
    await vi.waitFor(() => expect(listEntries(context.db).total).toBeGreaterThan(0), { interval: 5 });
    const change = context.sync.changeSource(id, { config: { a: 2 } });
    gate.resolve();
    await change;
    await context.sync.idle();
    // Stopped after its next page, then reset by the change; no error stored. The stored pages are published.
    expect(listEntries(context.db).total).toBeLessThan(5);
    expect(fakeInputs.at(-1)!.entries).toHaveLength(listEntries(context.db).total);
    expect(getSyncState(context.db, id)).toMatchObject({ checkpoint: null, window: null, cursor: null, lastError: null });
  });
});

describe('checks before a source is saved', () => {
  const ADDRESS = '0x8ba1f109551bD432803012645Ac136ddd64DBA72';
  /** The same key written as xpub. */
  const XPUB = asXpub(ZPUB, 0x04b24746);
  const ONEKEY_CONFIG = {
    btcWallets: [{ label: 'Savings', xpub: ZPUB, scriptType: 'p2wpkh' }],
    evmAddresses: [{ label: 'Main', address: ADDRESS.toLowerCase(), chains: ['1'] }],
  };

  /** Real wallet connectors and a OneKey source whose accounts are stored, as after its first sync. */
  async function walletSetup() {
    const context = setup({ // Without its question to the explorers.
      connectors: { onekey: { ...onekeyConnector, checkSettings: undefined } } });
    const id = 'src-onekey';
    insertSource(context.db, { id, kind: 'onekey', name: 'OneKey', config: ONEKEY_CONFIG, secretEnc: null, enabled: true, syncIntervalMin: 360, createdAt: '2026-01-01T00:00:00.000Z' });
    for (const account of await onekeyConnector.listAccounts({ config: ONEKEY_CONFIG } as unknown as SyncContext)) upsertAccount(context.db, id, account);
    return { context, id };
  }

  it('refuse a wallet another source reads: the same key as xpub or zpub, the same EVM address in any case', async () => {
    const { context, id } = await walletSetup();
    expect(XPUB.startsWith('xpub')).toBe(true);
    const sameKey = { btcWallets: [{ label: 'Cold', xpub: XPUB, scriptType: 'p2wpkh' }] };
    await expect(context.sync.checkNewSource('onekey', sameKey, {})).rejects.toMatchObject({
      statusCode: 400,
      message: 'The source was not saved: "Cold" is already connected through the source "OneKey". Adding it again would count its data twice',
    });
    await expect(context.sync.checkNewSource('onekey', { evmAddresses: [{ label: 'Hot', address: ADDRESS, chains: ['1'] }] }, {})).rejects.toMatchObject({
      message: expect.stringContaining('"Hot Ethereum" is already connected through the source "OneKey"'),
    });
    // Another address type of the same key and the address on another chain are other accounts.
    const other = { btcWallets: [{ label: 'Taproot', xpub: XPUB, scriptType: 'p2tr' }], evmAddresses: [{ label: 'Arb', address: ADDRESS, chains: ['42161'] }] };
    await expect(context.sync.checkNewSource('onekey', other, {})).resolves.toBeUndefined();
    // A config change of another source is refused the same way; the source's own stored accounts pass.
    const secondId = addSource(context, 'onekey', 'src-second');
    await expect(context.sync.changeSource(secondId, { config: sameKey })).rejects.toMatchObject({ message: /^The new settings were not saved: "Cold" is already read/ });
    await context.sync.changeSource(id, { config: { ...ONEKEY_CONFIG, btcWallets: [{ label: 'Renamed', xpub: ZPUB, scriptType: 'p2wpkh' }] } });
    expect(getSource(context.db, id)!.config).toMatchObject({ btcWallets: [{ label: 'Renamed' }] });
  });

  it('a sync never adds an account another source reads (two sources stored before either synced)', async () => {
    const { context } = await walletSetup();
    const id = 'src-second';
    const config = { btcWallets: [{ label: 'Cold', xpub: XPUB, scriptType: 'p2wpkh' }] };
    insertSource(context.db, { id, kind: 'onekey', name: 'Second', config, secretEnc: null, enabled: true, syncIntervalMin: 360, createdAt: '2026-01-01T00:00:00.000Z' });
    await syncAndWait(context, id);
    expect(getSyncState(context.db, id)!.lastError).toMatch(/"Cold" is already connected through the source "OneKey"/);
    expect(listAccounts(context.db, id)).toEqual([]);
  });

  it('refuse a Kraken key with more than read permissions when it is stored', async () => {
    const kraken = fakeKraken({ methods: { GetApiKeyInfo: apiKeyWriteCamel } });
    const context = setup({ now: '2026-11-21T06:00:00.000Z', connectors: { kraken: createKrakenConnector(kraken.clientOptions) } });
    const sync = createSyncService({ ...context, http: kraken.http, log: silentLog });
    await expect(sync.checkNewSource('kraken', {}, TEST_SECRETS)).rejects.toMatchObject({
      statusCode: 400,
      message: expect.stringContaining('it is not read-only'),
    });
  });

  it('the scheduler never starts a source more often than its connector allows', async () => {
    const context = setup({ connectors: { onekey: { ...fakeConnector('onekey', { accounts: [], balances: [], entries: [] }), minSyncIntervalMin: 60 } } });
    const id = addSource(context, 'onekey');
    context.db.prepare('UPDATE source SET sync_interval_min = 15 WHERE id = ?').run(id);
    saveSyncState(context.db, id, { lastRunAt: '2026-03-10T11:30:00.000Z', lastOkAt: '2026-03-10T11:30:00.000Z' });
    await context.sync.tick();
    await context.sync.idle();
    expect(getSyncState(context.db, id)!.lastRunAt).toBe('2026-03-10T11:30:00.000Z');
    context.clock.now = '2026-03-10T12:30:00.000Z';
    await context.sync.tick();
    await context.sync.idle();
    expect(getSyncState(context.db, id)!.lastRunAt).toBe('2026-03-10T12:30:00.000Z');
  });

  it('the scheduler goes on soon with a sync that a restart cut off, but not at once', async () => {
    const context = setup();
    const id = addSource(context, 'kraken');
    context.db.prepare('UPDATE source SET sync_interval_min = 360 WHERE id = ?').run(id);
    // What a run leaves that a restart or an update ended: begun, neither well nor failed.
    saveSyncState(context.db, id, { lastRunAt: '2026-03-10T11:57:00.000Z', lastOkAt: '2026-03-10T05:57:00.000Z' });
    for (const [now, ran] of [['2026-03-10T12:01:00.000Z', '2026-03-10T11:57:00.000Z'], ['2026-03-10T12:02:00.000Z', '2026-03-10T12:02:00.000Z'], ['2026-03-10T12:30:00.000Z', '2026-03-10T12:02:00.000Z']] as const) {
      context.clock.now = now;
      await context.sync.tick();
      await context.sync.idle();
      expect(getSyncState(context.db, id)!.lastRunAt).toBe(ran);
    }
  });

  it('the scheduler gives a source that failed a rest, however short its interval', async () => {
    const context = setup({ connectors: { kraken: fakeConnector('kraken', EXCHANGE_DATA, { failWith: 'The key is gone' }) } });
    const id = addSource(context, 'kraken');
    context.db.prepare('UPDATE source SET sync_interval_min = 1 WHERE id = ?').run(id);
    await syncAndWait(context, id);
    for (const [now, ran] of [['2026-03-10T12:14:00.000Z', '2026-03-10T12:00:00.000Z'], ['2026-03-10T12:15:00.000Z', '2026-03-10T12:15:00.000Z']] as const) {
      context.clock.now = now;
      await context.sync.tick();
      await context.sync.idle();
      expect(getSyncState(context.db, id)!.lastRunAt).toBe(ran);
    }
  });

  it('leave out an account an older source reads too (stored before these checks) from entries, balances and the engine; delete nothing', async () => {
    const { context, id } = await walletSetup();
    addPrices(context.db);
    const secondId = 'src-second';
    const config = { btcWallets: [{ label: 'Cold', xpub: XPUB, scriptType: 'p2wpkh' }] };
    insertSource(context.db, { id: secondId, kind: 'onekey', name: 'Second', config, secretEnc: null, enabled: true, syncIntervalMin: 360, createdAt: '2026-02-01T00:00:00.000Z' });
    const repeated = upsertAccount(context.db, secondId, { externalId: `btc:p2wpkh:${XPUB}`, name: 'Cold', type: 'wallet', chain: 'btc', historyComplete: true });
    const original = listAccounts(context.db, id).find((account) => account.externalId.startsWith('btc:'))!;
    for (const account of [original, repeated]) upsertEntries(context.db, account.id, [rawEntry(account.externalId, 'tx1', '2026-03-01T00:00:00.000Z', 'deposit', 'BTC', '1')]);
    insertSnapshots(context.db, [{ accountId: repeated.id, assetId: 'BTC', time: '2026-03-02T00:00:00.000Z', amount: '1', aligned: true }]);

    fakeInputs.length = 0;
    await context.sync.recompute();
    expect(fakeInputs[0]!.entries.map((entry) => entry.accountId)).toEqual([original.id]);
    expect(listEntries(context.db).rows.map((entry) => entry.accountId)).toEqual([original.id]);
    expect(reconcile(context.db).map((row) => row.accountId)).not.toContain(repeated.id);
    expect(duplicateNotes(context.db, secondId)).toEqual([
      '"Cold" is also connected through the source "OneKey", which was added earlier. Its data is ignored here so nothing counts twice. Remove it from this source, or remove one of the two sources.',
    ]);
    expect(duplicateNotes(context.db, id)).toEqual([]);
    // Nothing is deleted: without the older source the other one counts again.
    await context.sync.removeSource(id);
    expect(listEntries(context.db).rows.map((entry) => entry.accountId)).toEqual([repeated.id]);
    expect(duplicateNotes(context.db, secondId)).toEqual([]);
  });

  it('count an exchange account once that two sources read with keys of their own', async () => {
    const context = setup();
    addPrices(context.db);
    const first = addSource(context, 'kraken');
    await syncAndWait(context, first);
    const counted = listEntries(context.db).total;
    const second = addSource(context, 'kraken', 'src-z-second');
    await syncAndWait(context, second);
    expect(listEntries(context.db).total).toBe(counted);
    expect(duplicateNotes(context.db, second)).toEqual([expect.stringContaining('"Spot" is also connected through the source "Kraken"')]);
    // The old one goes (its key has expired): the new one counts.
    await context.sync.removeSource(first);
    expect(listEntries(context.db).total).toBe(counted);
    expect(duplicateNotes(context.db, second)).toEqual([]);
  });

  it('count two accounts at one exchange that only share a payment', async () => {
    const context = setup();
    const other = { ...EXCHANGE_DATA, entries: [EXCHANGE_DATA.entries[0]!, ...EXCHANGE_DATA.entries.slice(1).map((entry) => ({ ...entry, externalId: `other-${entry.externalId}` }))] };
    await syncAndWait(context, addSource(context, 'kraken'));
    context.connectors.kraken = fakeConnector('kraken', other);
    const second = addSource(context, 'kraken', 'src-z-second');
    await syncAndWait(context, second);
    expect(duplicateNotes(context.db, second)).toEqual([]);
    expect(listEntries(context.db).total).toBe(2 * EXCHANGE_DATA.entries.length);
  });
});

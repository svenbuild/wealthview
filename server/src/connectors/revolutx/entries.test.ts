import type { EntryPage, FetchStart } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import fixtures from './__fixtures__/transactions.json';
import { BACKFILL_START, OVERLAP_MS, WINDOW_MS } from './entries';
import { createFakeApi } from './fakeApi';
import { revolutxConnector } from './index';
import type { Transaction } from './mapping';

const tx = fixtures as unknown as Record<Exclude<keyof typeof fixtures, '_note'>, Transaction>;
const all = Object.values(tx);
const NOW = '2025-03-15T12:00:00.000Z';
const FRESH: FetchStart = { checkpoint: null, window: null, cursor: null };

type Api = ReturnType<typeof createFakeApi>;

/** Runs one sync like the runner: stores every page before asking for the next; stops after `stopAfter` pages. */
async function sync(api: Api, start: FetchStart = FRESH, stopAfter = Infinity): Promise<EntryPage[]> {
  const pages: EntryPage[] = [];
  for await (const page of revolutxConnector.fetchEntries!(api.ctx, start)) {
    pages.push(page);
    api.store(page.entries);
    if (pages.length >= stopAfter) break;
  }
  return pages;
}

/** What the runner would store after a crash: last checkpoint, and window + cursor of the last page unless it closed its window. */
function stateAfter(pages: EntryPage[]): FetchStart {
  const last = pages.at(-1)!;
  const checkpoint = pages.filter((page) => page.windowDone).at(-1)?.checkpoint ?? null;
  return last.windowDone ? { checkpoint, window: null, cursor: null } : { checkpoint, window: last.window, cursor: last.cursor };
}

const ids = (pages: EntryPage[]) => pages.flatMap((page) => page.entries.map((entry) => entry.externalId));
const lastCheckpoint = (pages: EntryPage[]) => pages.filter((page) => page.windowDone).at(-1)!.checkpoint;

describe('Revolut X window walker', () => {
  it('covers 2024-01-01 to now in 30-day windows oldest first; empty windows still end with windowDone', async () => {
    const api = createFakeApi({ now: NOW });
    const pages = await sync(api);
    const expected = Math.ceil((Date.parse(NOW) - BACKFILL_START) / WINDOW_MS);
    expect(pages).toHaveLength(expected);
    expect(pages[0]!.window.from).toBe('2024-01-01T00:00:00.000Z');
    expect(pages.at(-1)!.window.to).toBe(NOW);
    pages.forEach((page, index) => {
      expect(page.windowDone).toBe(true);
      expect(page.entries).toEqual([]);
      expect(page.checkpoint).toEqual({ to: page.window.to, pending: [] });
      expect(Date.parse(page.window.to) - Date.parse(page.window.from)).toBeLessThanOrEqual(WINDOW_MS);
      if (index > 0) expect(page.window.from).toBe(pages[index - 1]!.window.to);
      expect(page.progress).toMatchObject({ done: index + 1, total: expected });
    });
    expect(api.listCalls().map((call) => [call.query.start_date, call.query.end_date])).toEqual(
      pages.map((page) => [String(Date.parse(page.window.from)), String(Date.parse(page.window.to))]),
    );
    expect(api.state.signatureFailures).toBe(0);
  });

  it('emits complete groups per page, keeps pending ids in cursor and checkpoint, and sends asset metadata', async () => {
    const api = createFakeApi({ now: NOW, transactions: all });
    const pages = await sync(api);
    const emitted = ids(pages);
    expect(emitted).toHaveLength(new Set(emitted).size);
    expect(emitted).toContain(`${tx.buyFunded.id}:EUR:funding`);
    expect(emitted.some((id) => id.startsWith(tx.pendingSend.id) || id.startsWith(tx.stake.id) || id.startsWith(tx.unStake.id))).toBe(false);
    // Every transaction's legs sit in one page.
    const pageOfTx = new Map<string, number>();
    pages.forEach((page, index) =>
      page.entries.forEach((entry) => {
        const id = entry.externalId.split(':')[0]!;
        expect(pageOfTx.get(id) ?? index).toBe(index);
        pageOfTx.set(id, index);
      }),
    );
    expect(pages.some((page) => !page.windowDone)).toBe(true);
    expect(lastCheckpoint(pages)).toEqual({ to: NOW, pending: [tx.pendingSend.id] });
    expect(pages.flatMap((page) => page.assets ?? []).find((asset) => asset.id === 'EUR')).toMatchObject({ kind: 'fiat' });
    // Details fetched once per new completed transaction; never for stake/un_stake or pending ones.
    expect(api.detailCalls().sort()).toEqual([tx.buyFee, tx.buyFunded, tx.sell, tx.receiveFromApp, tx.sendExternal, tx.reward].map((item) => item.id).sort());
    expect(api.state.signatureFailures).toBe(0);
  });

  it('resumes from window + cursor after a crash inside a window; the encoded cursor is passed through unchanged', async () => {
    const full = await sync(createFakeApi({ now: NOW, transactions: all }));
    const crashAt = full.findIndex((page) => !page.windowDone) + 1;
    const api = createFakeApi({ now: NOW, transactions: all });
    const before = await sync(api, FRESH, crashAt);
    const start = stateAfter(before);
    expect(start.window).not.toBeNull();
    const listCallsBefore = api.listCalls().length;
    const after = await sync(api, start);
    expect(api.listCalls()[listCallsBefore]!.query.cursor).toBe((start.cursor as { next: string }).next);
    expect(after[0]!.window).toEqual(start.window);
    expect([...ids(before), ...ids(after)]).toEqual(ids(full));
  });

  it('reads on from now when the clock was ahead at the last sync', async () => {
    const api = createFakeApi({ now: '2026-11-21T06:00:00.000Z' });
    const pages = await sync(api, { checkpoint: { to: '2027-06-01T00:00:00.000Z', pending: [] }, window: null, cursor: null });
    expect(pages[0]!.window).toEqual({ from: '2026-11-14T06:00:00.000Z', to: '2026-11-21T06:00:00.000Z' });
  });

  it('resumes right after windowDone from the checkpoint minus 7 days, without re-emitting known transactions', async () => {
    const full = await sync(createFakeApi({ now: NOW, transactions: all }));
    const crashAt = full.findIndex((page, index) => page.windowDone && page.entries.length > 0 && index < full.length - 1) + 1;
    const api = createFakeApi({ now: NOW, transactions: all });
    const before = await sync(api, FRESH, crashAt);
    const start = stateAfter(before);
    expect(start).toMatchObject({ window: null, cursor: null });
    const after = await sync(api, start);
    const checkpointTo = Date.parse((start.checkpoint as { to: string }).to);
    expect(Date.parse(after[0]!.window.from)).toBe(checkpointTo - OVERLAP_MS);
    expect([...ids(before), ...ids(after)].sort()).toEqual(ids(full).sort());
    // Transactions of the overlap were known: no transaction was fetched in detail twice.
    expect(new Set(api.detailCalls()).size).toBe(api.detailCalls().length);
  });

  it('second sync neither fetches details for nor re-emits known transactions (buys and sends)', async () => {
    const api = createFakeApi({ now: NOW, transactions: all });
    const first = await sync(api);
    // Everything of sync 1 lies within the overlap of sync 2.
    api.setNow('2025-03-15T13:00:00.000Z');
    const detailsBefore = api.detailCalls().length;
    const second = await sync(api, { checkpoint: lastCheckpoint(first), window: null, cursor: null });
    expect(Date.parse(second[0]!.window.from)).toBe(Date.parse(NOW) - OVERLAP_MS);
    expect(ids(second)).toEqual([]);
    expect(api.detailCalls().length).toBe(detailsBefore);
    expect(lastCheckpoint(second)).toEqual({ to: '2025-03-15T13:00:00.000Z', pending: [tx.pendingSend.id] });

    // A buy and a send inside the overlap of a later sync are skipped too.
    const lateBuy = { ...tx.buyFee, id: 'late-buy', created_date: Date.parse('2025-03-15T12:30:00Z'), processed_date: Date.parse('2025-03-15T12:30:01Z') };
    const lateSend = { ...tx.sendExternal, id: 'late-send', created_date: Date.parse('2025-03-15T12:40:00Z'), processed_date: Date.parse('2025-03-15T12:40:01Z') };
    api.state.transactions.push(lateBuy, lateSend);
    api.setNow('2025-03-15T14:00:00.000Z');
    const third = await sync(api, { checkpoint: lastCheckpoint(second), window: null, cursor: null });
    expect(ids(third).sort()).toEqual(['late-buy:BTC', 'late-buy:USD', 'late-buy:USD:fee', 'late-send:BTC', 'late-send:BTC:fee']);
    api.setNow('2025-03-15T15:00:00.000Z');
    const details = api.detailCalls().length;
    const fourth = await sync(api, { checkpoint: lastCheckpoint(third), window: null, cursor: null });
    expect(ids(fourth)).toEqual([]);
    expect(api.detailCalls().length).toBe(details);
  });

  it('picks up a transaction that settles later inside the overlap', async () => {
    const api = createFakeApi({ now: NOW, transactions: all });
    const first = await sync(api);
    const settled = api.state.transactions.find((item) => item.id === tx.pendingSend.id)!;
    settled.status = 'completed';
    settled.processed_date = Date.parse('2025-03-15T15:00:00Z');
    api.setNow('2025-03-16T00:00:00.000Z');
    const second = await sync(api, { checkpoint: lastCheckpoint(first), window: null, cursor: null });
    expect(ids(second)).toEqual([`${tx.pendingSend.id}:ETH`]);
    expect(second.flatMap((page) => page.entries)[0]).toMatchObject({ kind: 'withdrawal', amount: '-0.1', time: '2025-03-15T15:00:00.000Z' });
    expect(lastCheckpoint(second)).toEqual({ to: '2025-03-16T00:00:00.000Z', pending: [] });
  });

  it('re-checks pending ids older than the overlap through their details; drops cancelled and vanished ones', async () => {
    const old = (id: string): Transaction => ({ ...tx.pendingSend, id, created_date: Date.parse('2025-03-01T10:00:00Z') });
    const api = createFakeApi({ now: NOW, transactions: [old('old-settles'), old('old-cancelled'), old('old-vanishes'), old('old-stays')] });
    const first = await sync(api);
    expect((lastCheckpoint(first) as { pending: string[] }).pending.sort()).toEqual(['old-cancelled', 'old-settles', 'old-stays', 'old-vanishes']);
    const find = (id: string) => api.state.transactions.find((item) => item.id === id)!;
    Object.assign(find('old-settles'), { status: 'completed', processed_date: Date.parse('2025-03-15T20:00:00Z') });
    find('old-cancelled').status = 'cancelled';
    api.state.transactions.splice(api.state.transactions.indexOf(find('old-vanishes')), 1);
    api.setNow('2025-03-16T00:00:00.000Z');
    const second = await sync(api, { checkpoint: lastCheckpoint(first), window: null, cursor: null });
    // Sync 2 starts at 2025-03-08: the old transactions are not listed any more, only re-checked.
    expect(ids(second)).toEqual(['old-settles:ETH']);
    expect(lastCheckpoint(second)).toEqual({ to: '2025-03-16T00:00:00.000Z', pending: ['old-stays'] });
  });

  it('stays within the Revolut X limit of 1000 tokens per minute and 100 per second (history = 1 token per day)', async () => {
    // Three years of backfill with 400 rewards spread over it: many history and detail calls.
    const start = Date.parse('2024-01-02T00:00:00Z');
    const many = Array.from({ length: 400 }, (_, n) => ({ ...tx.reward, id: `reward-${n}`, created_date: start + n * 2.5 * 24 * 3600 * 1000 }));
    const api = createFakeApi({ now: '2026-11-21T06:00:00.000Z', transactions: many, pageSize: 7 });
    await sync(api);
    const costs = api.state.calls.map((call) => ({
      time: call.time,
      tokens: call.path === '/api/1.0/transactions' ? Math.ceil((Number(call.query.end_date) - Number(call.query.start_date)) / 86_400_000) : 1,
    }));
    expect(costs.filter((call) => call.tokens === 30).length).toBeGreaterThan(20);
    expect(costs.filter((call) => call.tokens === 1)).toHaveLength(400);
    const maxIn = (spanMs: number) =>
      Math.max(...costs.map((first) => costs.filter((call) => call.time >= first.time && call.time < first.time + spanMs).reduce((sum, call) => sum + call.tokens, 0)));
    expect(maxIn(60_000)).toBeLessThanOrEqual(1000);
    expect(maxIn(1000)).toBeLessThanOrEqual(100);
    // Detail calls alone: at most 5 in any second.
    const details = costs.filter((call) => call.tokens === 1).map((call) => call.time);
    for (let i = 5; i < details.length; i++) expect(details[i]! - details[i - 5]!).toBeGreaterThanOrEqual(1000);
  });

  it('carries a pending id from an early window to the final checkpoint and through a resume mid-window', async () => {
    const early: Transaction = { ...tx.pendingSend, id: 'early-pending', created_date: Date.parse('2024-02-10T10:00:00Z') };
    const neighbour: Transaction = { ...tx.reward, id: 'early-reward', created_date: Date.parse('2024-02-11T10:00:00Z') };
    const full = await sync(createFakeApi({ now: NOW, transactions: [early, neighbour], pageSize: 1 }));
    expect(lastCheckpoint(full)).toEqual({ to: NOW, pending: ['early-pending'] });
    // Crash right after the page that added the pending id (its window is not done yet).
    const crashAt = full.findIndex((page) => (page.cursor as { pending: string[] }).pending.length > 0) + 1;
    expect(full[crashAt - 1]!.windowDone).toBe(false);
    const api = createFakeApi({ now: NOW, transactions: [early, neighbour], pageSize: 1 });
    const before = await sync(api, FRESH, crashAt);
    const after = await sync(api, stateAfter(before));
    // (The rate limiter's waits moved the fake clock a little, so only `pending` is compared.)
    expect((lastCheckpoint(after) as { pending: string[] }).pending).toEqual(['early-pending']);
    expect([...ids(before), ...ids(after)]).toEqual(['early-reward:ETH']);
  });

  it('counts progress from the resumed window', async () => {
    const api = createFakeApi({ now: '2025-03-20T00:00:00.000Z' });
    const pages = await sync(api, { checkpoint: null, window: { from: '2025-03-10T00:00:00.000Z', to: NOW }, cursor: null });
    expect(pages.map((page) => page.progress)).toEqual([
      { done: 1, total: 2, label: '2025-03-10 to 2025-03-15' },
      { done: 2, total: 2, label: '2025-03-15 to 2025-03-20' },
    ]);
  });

  it('fails instead of closing a window on a malformed answer or a repeated cursor', async () => {
    const malformed = createFakeApi({ now: '2024-01-20T00:00:00.000Z', queued: [new Response('{"items":[]}')] });
    const seen: EntryPage[] = [];
    await expect(
      (async () => {
        for await (const page of revolutxConnector.fetchEntries!(malformed.ctx, FRESH)) seen.push(page);
      })(),
    ).rejects.toThrow('unexpected response');
    expect(seen).toEqual([]);
    for (const body of [
      '{"data":[]}',
      '{"data":[],"metadata":{"next_cursor":7}}',
      '{"data":[],"metadata":{"next_cursor":null}}',
      '{"data":[],"metadata":[]}',
      '{"data":[{"status":"completed","type":"buy"}],"metadata":{"next_cursor":""}}',
    ]) {
      const api = createFakeApi({ now: '2024-01-20T00:00:00.000Z', queued: [new Response(body)] });
      await expect(sync(api)).rejects.toThrow('unexpected response');
    }
    // The spec makes next_cursor optional: without it the page is the last one.
    const optional = createFakeApi({ now: '2024-01-20T00:00:00.000Z', queued: [new Response('{"data":[],"metadata":{"timestamp":1}}')] });
    expect((await sync(optional)).map((item) => item.windowDone)).toEqual([true]);
    const page = (cursor: string) => new Response(JSON.stringify({ data: [], metadata: { next_cursor: cursor } }));
    const looping = createFakeApi({ now: '2024-01-20T00:00:00.000Z', queued: [page('a'), page('b'), page('a')] });
    await expect(sync(looping)).rejects.toThrow('cursor again');
    // Also a cursor equal to the one a resume started with.
    const resumed = createFakeApi({ now: '2024-01-20T00:00:00.000Z', queued: [page('a')] });
    const start = { checkpoint: null, window: { from: '2024-01-01T00:00:00.000Z', to: '2024-01-20T00:00:00.000Z' }, cursor: { next: 'a', pending: [] } };
    await expect(sync(resumed, start)).rejects.toThrow('cursor again');
  });

  it('fails on details of another transaction and keeps an id pending while its details are not completed', async () => {
    const wrong = createFakeApi({ now: '2025-01-20T00:00:00.000Z', transactions: [tx.buyFee] });
    wrong.state.queued.push(
      new Response(JSON.stringify({ data: [tx.buyFee], metadata: { next_cursor: '' } })),
      new Response(JSON.stringify({ data: tx.buyFee })),
    );
    await expect(sync(wrong)).rejects.toThrow('details: unexpected response');

    const api = createFakeApi({ now: NOW, transactions: [{ ...tx.pendingSend, status: 'completed' }] });
    const detailsStillPending = new Response(JSON.stringify(tx.pendingSend));
    // The list says completed (normal answer), the details still say pending.
    const listPage = new Response(
      JSON.stringify({ data: [{ ...tx.pendingSend, status: 'completed' }], metadata: { next_cursor: '' } }),
    );
    const start = { checkpoint: null, window: { from: '2025-03-10T00:00:00.000Z', to: NOW }, cursor: null };
    api.state.queued.push(listPage, detailsStillPending);
    const pages = await sync(api, start);
    expect(ids(pages)).toEqual([]);
    expect(lastCheckpoint(pages)).toEqual({ to: NOW, pending: [tx.pendingSend.id] });
    expect(api.warnings).toEqual(['Revolut X list and detail status differ']);
  });

  it('fails the sync (keeping the checkpoint) when the re-check of a pending id answers 400', async () => {
    const old: Transaction = { ...tx.pendingSend, created_date: Date.parse('2025-03-01T10:00:00Z') };
    const api = createFakeApi({ now: '2025-03-16T00:00:00.000Z', transactions: [old] });
    const checkpoint = { to: NOW, pending: [old.id] };
    api.state.queued.push(
      new Response(JSON.stringify({ data: [], metadata: { next_cursor: '' } })),
      new Response(JSON.stringify({ message: 'Bad request' }), { status: 400 }),
    );
    await expect(sync(api, { checkpoint, window: null, cursor: null })).rejects.toThrow('HTTP 400');
  });

  it('warns when list and detail amounts differ, when a booked transaction turns reverted, and when one maps to nothing', async () => {
    // A source leg that differs by its fee is the expected shape (spec examples); a destination difference is not.
    const listed = {
      ...tx.buyFee,
      source: { amount: '1000.00', currency: 'USD', account: { type: 'revolut_x' } },
      destination: { amount: '0.0099', currency: 'BTC', account: { type: 'revolut_x' } },
    };
    const differ = createFakeApi({ now: '2025-01-20T00:00:00.000Z', transactions: [tx.buyFee] });
    differ.state.queued.push(new Response(JSON.stringify({ data: [listed], metadata: { next_cursor: '' } })));
    await sync(differ, { checkpoint: null, window: { from: '2025-01-10T00:00:00.000Z', to: '2025-01-20T00:00:00.000Z' }, cursor: null });
    expect(differ.warnings).toEqual(['Revolut X list and detail amounts differ']);

    const api = createFakeApi({ now: NOW, transactions: [tx.receiveFromApp] });
    const first = await sync(api);
    expect(ids(first)).toEqual([`${tx.receiveFromApp.id}:BTC`]);
    api.state.transactions[0]!.status = 'reverted';
    api.setNow('2025-02-06T00:00:00.000Z');
    const [again] = await sync(api, { checkpoint: { to: '2025-02-05T00:00:00.000Z', pending: [] }, window: null, cursor: null });
    expect(api.warnings).toEqual(['Revolut X transaction changed after it was booked']);
    // It stays to be seen, but moves nothing any more.
    expect(again!.entries).toMatchObject([{ externalId: `${tx.receiveFromApp.id}:BTC`, asset: 'BTC', amount: '0', kind: 'adjustment', note: 'Taken back by Revolut X' }]);

    const foreign = { ...tx.receiveFromApp, id: 'foreign', destination: { ...tx.receiveFromApp.destination!, account: { type: 'revolut' } } };
    const empty = createFakeApi({ now: NOW, transactions: [foreign] });
    expect(ids(await sync(empty))).toEqual([]);
    expect(empty.warnings).toEqual(['Revolut X transaction produced no entries']);
  });

  it('takes the account type from the list when the details leave it out (funded buy keeps its funding deposit)', async () => {
    const { account: _account, ...sourceWithoutAccount } = tx.buyFunded.source!;
    const details = { ...tx.buyFunded, source: sourceWithoutAccount };
    const api = createFakeApi({ now: '2025-01-25T00:00:00.000Z', transactions: [details] });
    const listed = { ...tx.buyFunded, source: { amount: '497.5', currency: 'EUR', account: { type: 'revolut' } } };
    api.state.queued.push(new Response(JSON.stringify({ data: [listed], metadata: { next_cursor: '' } })));
    const start = { checkpoint: null, window: { from: '2025-01-20T00:00:00.000Z', to: '2025-01-25T00:00:00.000Z' }, cursor: null };
    expect(ids(await sync(api, start))).toContain(`${tx.buyFunded.id}:EUR:funding`);
  });

  it('logs no warning for consistent data', async () => {
    const api = createFakeApi({ now: NOW, transactions: all });
    await sync(api);
    expect(api.warnings).toEqual([]);
  });

  it('stops when the sync is aborted', async () => {
    const api = createFakeApi({ now: NOW });
    const controller = new AbortController();
    controller.abort(new Error('stopped'));
    api.ctx.signal = controller.signal;
    await expect(sync(api)).rejects.toThrow('stopped');
  });
});

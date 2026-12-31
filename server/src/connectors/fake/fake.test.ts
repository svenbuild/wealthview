import type { RawEntry, SyncContext } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import { collect } from '../testing';
import { createFakeConnector } from './index';

const template = { kind: 'kraken' as const, displayName: 'Fake', configFields: [] };

function entry(n: number, groupId: string, day: number): RawEntry {
  return {
    accountExternalId: 'a',
    externalId: `e${n}`,
    time: `2026-01-${String(day).padStart(2, '0')}T10:00:00.000Z`,
    groupId,
    kind: 'trade',
    asset: 'BTC',
    amount: '1',
    raw: {},
  };
}

const ctx = {
  now: () => new Date('2026-02-01T00:00:00Z'),
  signal: new AbortController().signal,
} as SyncContext;

describe('fake connector', () => {
  const entries = [entry(1, 'g1', 1), entry(2, 'g2', 2), entry(3, 'g2', 2), entry(4, 'g3', 3), entry(5, 'g4', 20)];
  const connector = createFakeConnector(template, { accounts: [], balances: [], entries }, { pageSize: 2 });

  it('pages oldest first, never splits a group and ends with windowDone and a checkpoint', async () => {
    const result = await collect(connector, ctx);
    expect(result.map((page) => page.entries.map((item) => item.externalId))).toEqual([['e1'], ['e2', 'e3'], ['e4', 'e5']]);
    expect(result.map((page) => page.windowDone)).toEqual([false, false, true]);
    expect(result[2]!.checkpoint).toEqual({ lastTime: '2026-01-20T10:00:00.000Z' });
  });

  it('resumes from window and cursor', async () => {
    const [first] = await collect(connector, ctx);
    const resumed = await collect(connector, ctx, { checkpoint: null, window: first!.window, cursor: first!.cursor });
    expect(resumed.flatMap((page) => page.entries.map((item) => item.externalId))).toEqual(['e2', 'e3', 'e4', 'e5']);
  });

  it('re-reads one day of overlap after a checkpoint and sends windowDone for an empty window', async () => {
    const overlap = await collect(connector, ctx, { checkpoint: { lastTime: '2026-01-03T12:00:00.000Z' }, window: null, cursor: null });
    expect(overlap.flatMap((page) => page.entries.map((item) => item.externalId))).toEqual(['e4', 'e5']);
    const empty = await collect(connector, ctx, { checkpoint: { lastTime: '2026-01-30T00:00:00.000Z' }, window: null, cursor: null });
    expect(empty).toHaveLength(1);
    expect(empty[0]!.entries).toEqual([]);
    expect(empty[0]!.windowDone).toBe(true);
  });

  it('keeps a group whole when its legs have different times and another group lies between them', async () => {
    const interleaved = [entry(1, 'a', 1), entry(2, 'b', 2), { ...entry(3, 'a', 3) }];
    const paged = createFakeConnector(template, { accounts: [], balances: [], entries: interleaved }, { pageSize: 1 });
    const result = await collect(paged, ctx);
    expect(result.map((page) => page.entries.map((item) => item.externalId))).toEqual([['e1', 'e3'], ['e2']]);
  });

  it('never moves the checkpoint backwards on an overlap-only run', async () => {
    const result = await collect(connector, ctx, { checkpoint: { lastTime: '2026-01-20T12:00:00.000Z' }, window: null, cursor: null });
    expect(result.at(-1)!.checkpoint).toEqual({ lastTime: '2026-01-20T12:00:00.000Z' });
  });

  it('can simulate a failing source', async () => {
    const failing = createFakeConnector(template, { accounts: [], balances: [], entries }, { failWith: 'boom' });
    expect(await failing.test(ctx)).toEqual({ ok: false, message: 'boom' });
    await expect(failing.listAccounts(ctx)).rejects.toThrow('boom');
  });
});

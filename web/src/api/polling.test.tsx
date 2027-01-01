import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POLL_MS, usePolling } from './polling';
import type { ApiState } from './useApi';

type Answer = 'syncing' | 'done' | 'failed';

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** A polled request whose reloads `answer` decides (by the time since the start), `takes` ms later; returns when each reload came. */
function poll(answer: (time: number) => Answer, first: Answer = 'syncing', takes = 0) {
  const start = Date.now();
  const times: number[] = [];
  let state: ApiState<{ status: Answer }>;
  const load = (status: Answer) => {
    // Like useKeptApi: every answer is a new object, a failure keeps the last one.
    if (status === 'failed') state = { ...state, error: new Error('Failed to fetch') };
    else state = { data: { status }, error: null, loading: false, confirmed: true, reload, show: () => {} };
  };
  const reload = () => {
    times.push(Date.now() - start);
    const finish = () => {
      load(answer(Date.now() - start));
      view.rerender();
    };
    if (takes === 0) return finish();
    state = { ...state, loading: true };
    view.rerender();
    setTimeout(finish, takes);
  };
  load(first);
  const view = renderHook(() => usePolling(state, state.data?.status === 'syncing'));
  const show = (status: Answer) => {
    load(status);
    view.rerender();
  };
  return { times, view, show };
}

/** In small steps, so every answer renders before the clock moves on. */
async function pass(ms: number) {
  for (let moved = 0; moved < ms; moved += 100) await act(() => vi.advanceTimersByTimeAsync(100));
}

describe('usePolling', () => {
  it('looks soon at first, then every POLL_MS', async () => {
    const { times } = poll(() => 'syncing');
    await pass(60_000);
    // Never later than every 5 s from the start, and only four requests more in the whole of a long import.
    expect(times).toEqual([500, 1000, 2000, 3000, ...Array.from({ length: 12 }, (_, index) => (index + 1) * POLL_MS)]);
  });

  it('stops with the first answer that is done, and looks soon again for the next sync', async () => {
    const { times, show } = poll((time) => (time === 1000 || time >= 20_500 ? 'done' : 'syncing'));
    await pass(20_000);
    expect(times).toEqual([500, 1000]);
    show('syncing');
    await pass(10_000);
    expect(times).toEqual([500, 1000, 20_500]);
  });

  it('waits for a slow answer before the next wait begins', async () => {
    const { times } = poll(() => 'syncing', 'syncing', 1500);
    await pass(8000);
    expect(times).toEqual([500, 2500, 5000, 7500]);
  });

  it('never polls an idle page', async () => {
    const { times } = poll(() => 'done', 'done');
    await pass(60_000);
    expect(times).toEqual([]);
  });

  it('retries failures at the usual pace, also right after the start, and six times slower once the error shows', async () => {
    const { times, view } = poll((time) => (time < 40_000 ? 'failed' : 'syncing'));
    await pass(10_500);
    expect(times).toEqual([500, 5500, 10_500]);
    expect(view.result.current.error?.message).toBe('Failed to fetch');
    await pass(29_500);
    expect(times).toHaveLength(3);
    await pass(500);
    expect(times).toEqual([500, 5500, 10_500, 40_500]);
    expect(view.result.current.error).toBeNull();
  });

  it('stops when the page is left', async () => {
    const { times, view } = poll(() => 'syncing');
    await pass(600);
    view.unmount();
    await pass(20_000);
    expect(times).toEqual([500]);
  });
});

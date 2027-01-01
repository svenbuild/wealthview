import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { apiRequest } from './client';
import { forgetAnswers, keepEqualParts, rememberAnswer, answerGeneration } from './cache';
import { useApi } from './useApi';


/** A fetch whose answers the test hands out one by one; each answer is `{ n }` with a running number. */
function controlledFetch() {
  const waiting: { url: string; resolve: () => void }[] = [];
  let count = 0;
  const fetchMock = vi.fn(
    (url: string) =>
      new Promise<Response>((resolve) => {
        waiting.push({ url, resolve: () => resolve(new Response(JSON.stringify({ n: ++count }), { status: 200, headers: { 'content-type': 'application/json' } })) });
      }),
  );
  vi.stubGlobal('fetch', fetchMock);
  const answerAll = async () => {
    await act(async () => {
      for (const call of waiting.splice(0)) call.resolve();
    });
  };
  return { fetchMock, answerAll };
}

const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;

describe('useApi', () => {
  it('shows the last answer of the same request at once and replaces it with the fresh one', async () => {
    const { fetchMock, answerAll } = controlledFetch();
    const first = renderHook(() => useApi('investments', { query: { currency: 'CHF' } }), { wrapper });
    expect(first.result.current).toMatchObject({ data: null, loading: true });
    await answerAll();
    expect(first.result.current.data).toEqual({ n: 1 });
    first.unmount();

    const again = renderHook(() => useApi('investments', { query: { currency: 'CHF' } }), { wrapper });
    // Before the server answers: the kept answer, not a loading page.
    expect(again.result.current).toMatchObject({ data: { n: 1 }, loading: false });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await answerAll();
    expect(again.result.current.data).toEqual({ n: 2 });
  });

  it('draws nothing again when the fresh answer is the kept one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ chart: { days: ['a', 'b'], series: [1, null] }, asOf: 'now' }), { status: 200, headers: { 'content-type': 'application/json' } })));
    const first = renderHook(() => useApi('investments', { query: { currency: 'USD', range: 'same' } as never }), { wrapper });
    await waitFor(() => expect(first.result.current.data).not.toBeNull());
    const kept = first.result.current.data;
    first.unmount();
    const drawn: unknown[] = [];
    const again = renderHook(() => {
      const state = useApi('investments', { query: { currency: 'USD', range: 'same' } as never });
      drawn.push(state.data);
      return state;
    }, { wrapper });
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));
    expect(again.result.current.data).toBe(kept);
    // From the first drawing on, and always the same object: a chart made from it stays as it is.
    expect(new Set(drawn)).toEqual(new Set([kept]));
  });

  /** A server with tags: 304 without a body when the request names the tag of `server.body`, held back while `gate` is set. */
  function taggedServer(body: unknown) {
    const server = { body, tagged: true, gate: null as Promise<void> | null, sent: [] as (string | null)[], statuses: [] as number[] };
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const text = JSON.stringify(server.body);
        const held = new Headers(init.headers).get('if-none-match');
        if (init.method === 'GET') server.sent.push(held);
        await server.gate;
        const etag = `W/${JSON.stringify(btoa(text))}`;
        const status = init.method === 'GET' && server.tagged && held === etag ? 304 : 200;
        server.statuses.push(status);
        return new Response(status === 304 ? null : text, { status, headers: server.tagged ? { etag } : {} });
      }),
    );
    return server;
  }
  const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 5)));
  const openRisk = async () => {
    const view = renderHook(() => useApi('investments', {}), { wrapper });
    await settle();
    return view;
  };

  it('uses the kept answer on a 304 and names its tag again the next time', async () => {
    const server = taggedServer({ n: 1 });
    const first = await openRisk();
    const kept = first.result.current.data;
    first.unmount();
    for (let visit = 0; visit < 2; visit++) {
      const again = await openRisk();
      expect(again.result.current).toMatchObject({ data: { n: 1 }, error: null, loading: false });
      expect(again.result.current.data).toBe(kept);
      again.unmount();
    }
    server.body = { n: 2 };
    const changed = await openRisk();
    expect(changed.result.current.data).toEqual({ n: 2 });
    act(() => changed.result.current.reload());
    await settle();
    expect(changed.result.current.data).toEqual({ n: 2 });
    expect(server.statuses).toEqual([200, 304, 304, 200, 304]);
  });

  it('shows the full answer when a 304 comes after the kept one was forgotten, and keeps neither it nor the tag', async () => {
    const server = taggedServer({ n: 1 });
    (await openRisk()).unmount();
    let open = () => {};
    server.gate = new Promise((resolve) => (open = resolve));
    const again = await openRisk();
    // A change is sent while the request runs.
    act(() => forgetAnswers());
    open();
    await settle();
    expect(server.statuses).toEqual([200, 304]);
    expect(again.result.current).toMatchObject({ data: { n: 1 }, error: null, loading: false });
    act(() => again.result.current.reload());
    await settle();
    expect(server.sent.at(-1)).toBeNull();
    expect(server.statuses.at(-1)).toBe(200);
  });

  it('forgets the tag with an evicted answer', async () => {
    const server = taggedServer({ n: 1 });
    (await openRisk()).unmount();
    for (let index = 0; index < 80; index++) rememberAnswer(`other ${index}`, { data: index, etag: null }, answerGeneration());
    const again = await openRisk();
    expect(server.sent).toEqual([null, null]);
    expect(again.result.current.data).toEqual({ n: 1 });
  });

  it('sends no tag for forms and lookups, nor to a server that gives none', async () => {
    const server = taggedServer({ n: 1 });
    for (let visit = 0; visit < 2; visit++) {
      const form = renderHook(() => useApi('transactions', {}), { wrapper });
      await settle();
      expect(form.result.current.data).toEqual({ n: 1 });
      form.unmount();
    }
    server.tagged = false;
    for (let visit = 0; visit < 2; visit++) {
      const view = await openRisk();
      expect(view.result.current.data).toEqual({ n: 1 });
      view.unmount();
    }
    expect(server.sent).toEqual([null, null, null, null]);
  });

  it('goes on by itself while the server restarts, on every page, and says so in plain words', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let away = true;
    vi.stubGlobal('fetch', vi.fn(async () => (away ? new Response('<html>Bad gateway</html>', { status: 502 }) : Response.json({ n: 1 }))));
    // A form page: nothing of it is kept.
    const view = renderHook(() => useApi('settings'), { wrapper });
    await waitFor(() => expect(view.result.current.error?.message).toBe('WealthView is restarting, back in a moment'));
    await act(async () => vi.advanceTimersByTimeAsync(2.5 * 60_000));
    expect(view.result.current.error?.message).toBe('WealthView can\'t be reached. This page keeps trying automatically.');
    away = false;
    await act(async () => vi.advanceTimersByTimeAsync(31_000));
    expect(view.result.current).toMatchObject({ data: { n: 1 }, error: null });
    vi.useRealTimers();
  });

  it('keeps the tag usable after a lost connection', async () => {
    const server = taggedServer({ n: 1 });
    const view = await openRisk();
    const online = fetch;
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    act(() => view.result.current.reload());
    await settle();
    // The numbers on screen stay.
    expect(view.result.current).toMatchObject({ data: { n: 1 }, error: null, loading: false });
    vi.stubGlobal('fetch', online);
    act(() => view.result.current.reload());
    await settle();
    expect(server.statuses).toEqual([200, 304]);
    expect(view.result.current).toMatchObject({ data: { n: 1 }, error: null, loading: false });
  });

  it('takes equal parts over and every changed one from the fresh answer', () => {
    const shown = { a: { list: [1, 2, null] }, b: [{ x: 1 }, { x: 2 }], c: 'text', gone: 1 };
    const next = { a: { list: [1, 2, null] }, b: [{ x: 1 }, { x: 3 }], c: 'text', more: null };
    const result = keepEqualParts(shown, next);
    expect(result).toEqual(next);
    expect(result.a).toBe(shown.a);
    expect(result.b[0]).toBe(shown.b[0]);
    expect(result.b).not.toBe(shown.b);
    expect(keepEqualParts(shown, structuredClone(shown))).toBe(shown);
    for (const [before, after] of [[[1, 2], [1]], [[1], [1, 2]], [{}, []], [[], {}], [null, {}], [{ a: 1 }, { b: 1 }], [{ a: undefined }, {}], [1, '1'], [0, null]]) {
      expect(keepEqualParts(before, after)).toEqual(after);
      expect(Array.isArray(keepEqualParts(before, after))).toBe(Array.isArray(after));
    }
  });

  it('never shows the answer of other input', async () => {
    const { answerAll } = controlledFetch();
    const chf = renderHook(() => useApi('investments', { query: { currency: 'CHF' } }), { wrapper });
    await answerAll();
    chf.unmount();
    const usd = renderHook(() => useApi('investments', { query: { currency: 'USD' } }), { wrapper });
    expect(usd.result.current).toMatchObject({ data: null, loading: true });
  });

  it('forgets every kept answer after a change sent to the server', async () => {
    const { answerAll } = controlledFetch();
    const first = renderHook(() => useApi('investments', {}), { wrapper });
    await answerAll();
    first.unmount();
    const change = apiRequest('logout', { body: {} });
    await answerAll();
    await change;
    const again = renderHook(() => useApi('investments', {}), { wrapper });
    expect(again.result.current).toMatchObject({ data: null, loading: true });
  });

  it('keeps no answer of a request that was running when a change was sent', async () => {
    const { answerAll } = controlledFetch();
    const view = renderHook(() => useApi('investments', {}), { wrapper });
    // The change is answered first, the older read after it.
    const change = apiRequest('logout', { body: {} });
    await answerAll();
    await change;
    expect(view.result.current.data).not.toBeNull();
    view.unmount();
    const again = renderHook(() => useApi('investments', {}), { wrapper });
    expect(again.result.current).toMatchObject({ data: null, loading: true });
  });

  it('never keeps answers of forms and lookups', async () => {
    const { answerAll } = controlledFetch();
    const first = renderHook(() => useApi('transactions', {}), { wrapper });
    await answerAll();
    first.unmount();
    const again = renderHook(() => useApi('transactions', {}), { wrapper });
    expect(again.result.current).toMatchObject({ data: null, loading: true });
    await answerAll();
    // A reload drops the data too.
    act(() => again.result.current.reload());
    expect(again.result.current).toMatchObject({ data: null, loading: true });
  });

  it('keeps showing the answer while a reload runs', async () => {
    const { answerAll } = controlledFetch();
    const view = renderHook(() => useApi('investments', {}), { wrapper });
    await answerAll();
    // A change elsewhere empties the kept answers; the reload still shows the last one until the new one is there.
    const change = apiRequest('logout', { body: {} });
    await answerAll();
    await change;
    act(() => view.result.current.reload());
    expect(view.result.current).toMatchObject({ data: { n: 1 }, loading: false });
    await answerAll();
    await waitFor(() => expect(view.result.current.data).toEqual({ n: 3 }));
  });
});

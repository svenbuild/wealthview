import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { matchPath, MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callsOf, renderAt, stubApi, type ApiCall } from '../components/testing';
import { SCREENS } from '../screens';
import { startBoot } from './boot';
import { apiRequest } from './client';
import { ensureMark, noteSignedOut, rememberedMode, rememberMode } from './displayQuery';
import { startNumbers, takeEarly } from './early';
import { useApi } from './useApi';

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  // Asking for anything else ends what a test left over.
  takeEarly('health', {});
});

/** Like main.tsx: what the page at this address needs. */
function start(url: string) {
  const location = new URL(url, 'http://localhost');
  startNumbers(SCREENS.find((item) => matchPath(item.path, location.pathname))!, location);
}

const boot = (displayMode: string) => ({ demo: true, displayMode, logos: {}, views: { groups: [], priceSources: {}, saved: [] }, update: null });
/** Without the coin a swipe away: it is asked for once the page is there, and its answer is kept (keepAhead). */
const addresses = (calls: ApiCall[]) => calls.filter((call) => call.path !== '/api/assets/ETH').map((call) => `${call.path}?${String(call.query)}`).sort();
const settled = (container: HTMLElement) => waitFor(() => expect(container.querySelector('h1') && !container.querySelector('[data-loading],.skeleton')).toBe(true));
/** Some parts of a page ask only once it is drawn (the update check of the settings): waits until nothing more is asked for. */
const askedAll = async (calls: ApiCall[]) => {
  for (let known = -1; known !== calls.length; ) {
    known = calls.length;
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 100)));
  }
};
const wrapper = ({ children }: { children: ReactNode }) => <MemoryRouter>{children}</MemoryRouter>;
const CHF = { query: { range: 'ALL', currency: 'CHF', priceCurrency: 'CHF' } } as const;
const useOverview = () => useApi('overview', CHF);

describe('numbers asked for before the page is there', () => {
  it.each([
    ['/', 2],
    ['/?range=1Y&currency=USD', 2],
    ['/?range=custom&from=2025-01-01&to=2025-02-01', 2],
    ['/?range=nonsense&currency=EUR', 2],
    ['/investments', 1],
    ['/investments?range=1Y', 1],
    ['/money', 2],
    ['/plan', 1],
    ['/assets/BTC?range=1Y', 1],
    ['/assets/EVM%3A1%3A0xabc', 1],
    ['/accounts/a1/CHF?range=1Y', 2],
    ['/transactions', 0],
    ['/settings', 0],
  ])('%s takes them over: the same requests as without, none twice', async (url, count) => {
    const answer = (call: ApiCall) => (call.name === 'boot' ? boot('MIXED') : undefined);
    const plain = stubApi(answer);
    const without = renderAt(url);
    await settled(without.container);
    await askedAll(plain);
    without.unmount();
    const expected = addresses(plain);

    rememberMode('MIXED');
    const calls = stubApi(answer);
    start(url);
    expect(calls).toHaveLength(count);
    const { container } = renderAt(url);
    await settled(container);
    await askedAll(calls);
    expect(addresses(calls)).toEqual(expected);
  });

  it('the start page asks for the addresses the server names with it (server/src/server.test.ts)', () => {
    rememberMode('MIXED');
    const calls = stubApi(() => undefined);
    start('/');
    expect(calls.map((call) => `${call.path}${call.query.size > 0 ? '?' : ''}${String(call.query)}`)).toEqual(['/api/overview?range=ALL&currency=CHF&priceCurrency=USD', '/api/sources']);
  });

  it('never shows the guessed currency when the saved one is another', async () => {
    rememberMode('CHF');
    const calls = stubApi((call) => (call.name === 'boot' ? boot('USD') : undefined));
    start('/');
    const { container } = renderAt('/');
    const seen = new Set<string>();
    const watch = new MutationObserver(() => seen.add(container.querySelector('.hero-value')?.textContent?.slice(-3) ?? ''));
    watch.observe(container, { childList: true, subtree: true, characterData: true });
    await settled(container);
    watch.disconnect();
    expect(container.querySelector('.hero-value')!.textContent).toMatch(/USD$/);
    expect(seen.has('CHF')).toBe(false);
    expect(callsOf(calls, 'overview').map((call) => call.query.get('currency'))).toEqual(['CHF', 'USD']);
    expect(rememberedMode()).toBe('USD');
  });

  it('asks for nothing when the mode is not known: first start, an unknown one, storage blocked', () => {
    const calls = stubApi();
    start('/');
    localStorage.setItem('wealthview.lastMode', 'EUR');
    start('/');
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('blocked');
      },
      setItem: () => {
        throw new Error('blocked');
      },
    });
    rememberMode('USD');
    start('/');
    expect(calls).toEqual([]);
  });

  it('forgets the mode with a logout and with an ended session', async () => {
    let status = 200;
    stubApi(() => (status === 200 ? undefined : Response.json({ error: 'x', message: 'x' }, { status })));
    rememberMode('USD');
    await apiRequest('logout');
    expect(rememberedMode()).toBeNull();
    rememberMode('USD');
    status = 500;
    await apiRequest('logout').catch(() => {});
    expect(rememberedMode()).toBe('USD');
    status = 401;
    await apiRequest('boot').catch(() => {});
    expect(rememberedMode()).toBeNull();
  });

  it('is not used after a change was sent', async () => {
    rememberMode('CHF');
    const calls = stubApi();
    start('/');
    await apiRequest('updateSettings', { body: { displayMode: 'CHF' } });
    renderHook(useOverview, { wrapper });
    expect(callsOf(calls, 'overview')).toHaveLength(2);
    await act(async () => {});
  });

  it('is not used after a 401', async () => {
    rememberMode('CHF');
    let signedIn = false;
    const calls = stubApi(() => (signedIn ? undefined : Response.json({ error: 'unauthorized', message: 'Login required' }, { status: 401 })));
    start('/');
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));
    signedIn = true;
    const { result } = renderHook(useOverview, { wrapper });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(result.current.error).toBeNull();
    expect(callsOf(calls, 'overview')).toHaveLength(2);
  });

  it.each(['CHF', null])('is not used after another tab logged out, whatever mode a late start answer brings back (%s)', async (broughtBack) => {
    const calls = stubApi((call) => (call.name === 'boot' ? boot('CHF') : undefined));
    rememberMode('CHF');
    startBoot();
    start('/');
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));
    // Another tab: a logout, then the answer of a third tab that had started before it (or a new login).
    noteSignedOut();
    if (broughtBack) rememberMode('CHF');
    const { container } = renderAt('/');
    await settled(container);
    expect(callsOf(calls, 'boot')).toHaveLength(1);
    expect(callsOf(calls, 'overview')).toHaveLength(2);
  });

  const full = () => {
    throw new DOMException('full', 'QuotaExceededError');
  };
  it.each([
    ['the storage was cleared', () => localStorage.clear()],
    ['another tab logged out and could not write its mark', () => {
      const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(full);
      noteSignedOut();
      write.mockRestore();
    }],
  ])('is not used after %s, also when a late start answer brings the mode back', async (_what, change) => {
    rememberMode('CHF');
    let arrive = () => {};
    const slow = new Promise<void>((done) => (arrive = done));
    const calls = stubApi((call) => (call.name === 'boot' ? slow.then(() => boot('CHF')) : undefined));
    startBoot();
    start('/');
    change();
    arrive();
    const { container } = renderAt('/');
    await settled(container);
    expect(rememberedMode()).toBe('CHF');
    expect(callsOf(calls, 'overview')).toHaveLength(2);
  });

  it('stays usable when another tab starts meanwhile: the mark is made once', () => {
    const mark = ensureMark();
    expect(mark).not.toBeNull();
    expect(ensureMark()).toBe(mark);
    noteSignedOut();
    expect(ensureMark()).not.toBe(mark);
  });

  it('is used in every start after a logout and a new login, and never asked for without a mark', async () => {
    noteSignedOut();
    rememberMode('CHF');
    const calls = stubApi();
    for (const starts of [1, 2]) {
      start('/');
      const view = renderHook(useOverview, { wrapper });
      expect(callsOf(calls, 'overview')).toHaveLength(starts);
      await waitFor(() => expect(view.result.current.data).not.toBeNull());
      view.unmount();
      takeEarly('health', {});
    }
    localStorage.removeItem('wealthview.signedOut');
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(full);
    start('/');
    expect(callsOf(calls, 'overview')).toHaveLength(2);
  });

  it('is not used when it is old (the phone slept during the start)', async () => {
    rememberMode('CHF');
    const calls = stubApi();
    start('/');
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
    renderHook(useOverview, { wrapper });
    expect(callsOf(calls, 'overview')).toHaveLength(2);
    await act(async () => {});
  });

  it('is not used when it failed before the page asked', async () => {
    rememberMode('CHF');
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    start('/');
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));
    stubApi();
    const { result } = renderHook(useOverview, { wrapper });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(result.current.error).toBeNull();
  });

  it('is used once: a reload asks again', async () => {
    rememberMode('CHF');
    const calls = stubApi();
    start('/');
    const { result } = renderHook(useOverview, { wrapper });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(callsOf(calls, 'overview')).toHaveLength(1);
    act(() => result.current.reload());
    expect(callsOf(calls, 'overview')).toHaveLength(2);
    await act(async () => {});
  });

  it('is kept with its ETag: the page opened again names it and downloads nothing', async () => {
    rememberMode('CHF');
    const tags: (string | undefined)[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const tag = (init.headers as Record<string, string>)['if-none-match'];
      tags.push(tag);
      return tag ? new Response(null, { status: 304 }) : Response.json({ n: 1 }, { headers: { etag: '"one"' } });
    }));
    start('/investments');
    const useAssets = () => useApi('investments', CHF);
    const first = renderHook(useAssets, { wrapper });
    await waitFor(() => expect(first.result.current.data).toEqual({ n: 1 }));
    first.unmount();
    const again = renderHook(useAssets, { wrapper });
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 20)));
    expect(again.result.current).toMatchObject({ data: { n: 1 }, error: null });
    expect(tags).toEqual([undefined, '"one"']);
  });

  it('reports a failure like a request of the page', async () => {
    rememberMode('CHF');
    const calls = stubApi((call) => (call.name === 'overview' ? Response.json({ error: 'internal', message: 'Broken' }, { status: 500 }) : undefined));
    start('/');
    const { result } = renderHook(useOverview, { wrapper });
    await waitFor(() => expect(result.current).toMatchObject({ data: null, loading: false, error: { message: 'Broken' } }));
    expect(callsOf(calls, 'overview')).toHaveLength(1);
  });

  it('reports a dropped connection, and a reload asks again', async () => {
    rememberMode('CHF');
    const down = vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')));
    vi.stubGlobal('fetch', down);
    start('/');
    const { result } = renderHook(useOverview, { wrapper });
    await waitFor(() => expect(result.current.error?.message).toBe('WealthView is restarting, back in a moment'));
    stubApi();
    act(() => result.current.reload());
    await waitFor(() => expect(result.current.data).not.toBeNull());
  });

  it('stops with the page that took it, and when another page is opened instead', () => {
    rememberMode('CHF');
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      signals.push(init.signal!);
      return new Promise(() => {});
    }));
    start('/');
    const view = renderHook(useOverview, { wrapper });
    expect(signals.map((signal) => signal.aborted)).toEqual([false, false]);
    view.unmount();
    expect(signals.map((signal) => signal.aborted)).toEqual([true, false]);
    // The sources of the start were not asked for: another page's request ends them, they never show up later.
    renderHook(() => useApi('settings'), { wrapper });
    expect(signals.map((signal) => signal.aborted)).toEqual([true, true, false]);
    expect(takeEarly('sources', {})).toBeNull();
  });
});

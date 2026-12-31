import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { API_ROUTES, type DisplayMode } from '@wealthview/shared';
import { mockResponse } from './api/mock/index';
import { callsOf, mockFetch, renderApp, renderAt, stubApi, zoomChart } from './components/testing';
import { PAGES } from './routes';
import { SCREENS, SHOTS } from './screens';

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(mockFetch()));
});
afterEach(() => vi.restoreAllMocks());

describe('web app', () => {
  it('has a page for every screen and a screenshot for every screen', () => {
    for (const screen of SCREENS) expect(PAGES[screen.id], screen.id).toBeDefined();
    const shotIds = SHOTS.map((shot) => shot.id);
    for (const screen of SCREENS) expect(shotIds).toContain(screen.id);
    expect(shotIds).toEqual(expect.arrayContaining(['overview-usd', 'update-banner', 'update-required']));
  });

  // Each address once: shots of the same address differ only in what the screenshot run (Chromium) does with the page.
  it.each([...new Set(SHOTS.map((shot) => shot.url))])('renders %s from the mocks without errors', async (url) => {
    const errors = vi.spyOn(console, 'error');
    const { container } = renderAt(url);
    await waitFor(() => expect(container.querySelector('[data-loading]')).toBeNull());
    expect(container.querySelector('h1')?.textContent).toBeTruthy();
    expect(container.querySelector('.error')).toBeNull();
    expect(errors).not.toHaveBeenCalled();
  });

  it('zooms the chart without touching the range, the figures or the requests; another range resets the zoom', async () => {
    const calls = stubApi();
    const { container } = await renderApp('/?range=1Y');
    const before = calls.length;
    const pill = () => container.querySelector('.range button[aria-pressed="true"] b')!.textContent;
    const hero = container.querySelector('.hero-head')!.textContent;
    const over = container.querySelector<HTMLElement>('.u-over')!;
    await zoomChart(over);
    await zoomChart(over);
    expect(container.querySelector<HTMLButtonElement>('.chart-zoom-reset')!.hidden).toBe(false);
    expect(calls.length).toBe(before);
    expect(pill()).toBe('1Y');
    expect(container.querySelector('.hero-head')!.textContent).toBe(hero);
    fireEvent.click(screen.getByRole('button', { name: /^3M/ }));
    await waitFor(() => expect(callsOf(calls, 'overview').at(-1)!.query.get('range')).toBe('3M'));
    await waitFor(() => expect(container.querySelector<HTMLButtonElement>('.chart-zoom-reset')!.hidden).toBe(true));
    expect(container.querySelector('.chart-move')!.getAttribute('aria-pressed')).toBe('false');
    // Only the new range was asked for.
    expect(calls.slice(before).map((call) => call.name)).toEqual(['overview']);
  });

  it('asks for the start answer once, not again on a page change', async () => {
    const calls = stubApi();
    await renderApp('/');
    fireEvent.click(screen.getAllByRole('link', { name: 'Investments' })[0]!);
    await screen.findByRole('heading', { name: 'Gain' });
    await waitFor(() => expect(callsOf(calls, 'investments')).toHaveLength(1));
    expect(callsOf(calls, 'boot')).toHaveLength(1);
  });

  it('logs out from the navigation and returns to the login page', async () => {
    const calls = stubApi();
    await renderApp('/');
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(callsOf(calls, 'logout')).toHaveLength(1);
  });

  it('stays logged in when the logout call fails', async () => {
    stubApi((call) => (call.name === 'logout' ? Response.json({ error: 'x', message: 'x' }, { status: 500 }) : undefined));
    await renderApp('/');
    fireEvent.click(screen.getByRole('button', { name: 'Log out' }));
    expect(await screen.findByRole('button', { name: 'Log out failed, try again' })).toBeTruthy();
    expect(screen.queryByLabelText('Password')).toBeNull();
  });

  it('calls no protected route on the login page', async () => {
    const { container } = renderAt('/login');
    await waitFor(() => expect(container.querySelector('h1')).not.toBeNull());
    const publicPaths: string[] = Object.values(API_ROUTES)
      .filter((route) => route.public)
      .map((route) => route.path);
    const called = vi.mocked(fetch).mock.calls.map(([input]) => new URL(String(input), 'http://localhost').pathname);
    expect(called.filter((path) => !publicPaths.includes(path))).toEqual([]);
  });

  it('shows USD numbers when ?currency=USD is set', async () => {
    const { container } = renderAt('/?currency=USD');
    await waitFor(() => expect(container.querySelector('.hero-value')).not.toBeNull());
    const netWorth = container.querySelector('.hero-value')!.textContent!;
    expect(netWorth).toMatch(/^\d{1,3}('\d{3})+\.\d{2}USD$/);
  });

  describe('display currency', () => {
    /** The app starts with the mode `saved` and keeps what is saved. */
    const startWith = (saved: DisplayMode) =>
      stubApi((call) => {
        if (call.name === 'boot') return { demo: true, displayMode: saved, logos: {}, views: { groups: [], priceSources: {}, saved: [] } };
        return call.name === 'updateSettings' ? { ...mockResponse('settings'), ...(call.body as object) } : undefined;
      });
    const netWorth = (container: HTMLElement) => container.querySelector('.hero-value')?.textContent ?? '';

    it('starts with the saved currency', async () => {
      const calls = startWith('USD');
      const { container } = renderAt('/');
      await waitFor(() => expect(netWorth(container)).toMatch(/USD$/));
      // No CHF request before the saved currency was known.
      expect(callsOf(calls, 'overview').every((call) => call.query.get('currency') === 'USD')).toBe(true);
    });

    it('starts with a saved mixed mode: CHF amounts, USD prices, and the mode explained', async () => {
      const calls = startWith('MIXED');
      const { container, getByRole, getAllByRole } = renderAt('/assets/BTC');
      await waitFor(() => expect(container.querySelector('.sum dd')?.textContent).toMatch(/ CHF$/));
      expect(callsOf(calls, 'assetDetail').every((call) => call.query.get('currency') === 'CHF' && call.query.get('priceCurrency') === 'USD')).toBe(true);
      expect(getByRole('button', { name: 'Mixed' }).getAttribute('aria-pressed')).toBe('true');
      fireEvent.click(within(getByRole('group', { name: 'Currency' }).parentElement!).getByRole('button', { name: 'Explanation' }));
      expect(getAllByRole('tooltip')[0]!.textContent).toBe('Mixed: prices in USD, your money in CHF');
      expect(container.querySelector('.figures')!.textContent).toMatch(/ USD/);
    });

    it('saves a pick, also over a currency from the URL', async () => {
      const calls = startWith('USD');
      const { container, getByRole } = renderAt('/?currency=USD');
      await waitFor(() => expect(netWorth(container)).toMatch(/USD$/));
      fireEvent.click(getByRole('button', { name: 'CHF' }));
      await waitFor(() => expect(netWorth(container)).toMatch(/CHF$/));
      await waitFor(() => expect(callsOf(calls, 'updateSettings').map((call) => call.body)).toEqual([{ displayMode: 'CHF' }]));
    });
  });

  it('saves quick currency picks in order and shows a failed save', async () => {
    let releaseFirst = () => {};
    const firstDone = new Promise<void>((resolve) => (releaseFirst = resolve));
    const answered: string[] = [];
    const calls = stubApi(async (call) => {
      if (call.name !== 'updateSettings') return undefined;
      const { displayMode } = call.body as { displayMode: string };
      if (answered.length === 0) await firstDone;
      answered.push(displayMode);
      // The last save fails.
      return answered.length === 2 ? Response.json({ error: 'x', message: 'x' }, { status: 500 }) : mockResponse('settings');
    });
    const { container, getByRole, findByText } = renderAt('/');
    await waitFor(() => expect(container.querySelector('.hero-value')).not.toBeNull());
    fireEvent.click(getByRole('button', { name: 'USD' }));
    fireEvent.click(getByRole('button', { name: 'CHF' }));
    // The second save waits until the first one is answered.
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(callsOf(calls, 'updateSettings').map((call) => call.body)).toEqual([{ displayMode: 'USD' }]);
    releaseFirst();
    await findByText('Currency not saved');
    expect(answered).toEqual(['USD', 'CHF']);
  });

  it('shows CHF numbers with Swiss grouping by default', async () => {
    const { container } = renderAt('/');
    await waitFor(() => expect(container.querySelector('.hero-value')).not.toBeNull());
    expect(container.querySelector('.hero-value')!.textContent!).toMatch(/^\d{1,3}('\d{3})+\.\d{2}CHF$/);
  });
});

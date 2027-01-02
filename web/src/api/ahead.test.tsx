// The numbers of the next tap, asked for ahead: exactly what the pages ask for themselves, shown at once, never kept
// over a change, and asked for again with the others.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mockResponse } from './mock/index';
import { callsOf, renderApp, stubApi, type ApiCall } from '../components/testing';
import { answerGeneration, cachedAnswer, forgetAnswers, keptSince, rememberAnswer } from './cache';
import { apiRequest } from './client';
import { feeMode } from './displayQuery';

const addressOf = (call: ApiCall) => `${call.path}?${String(call.query)}`;
const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 700)));

beforeEach(() => {
  forgetAnswers();
  vi.stubGlobal('requestIdleCallback', (work: () => void) => setTimeout(work, 0));
  vi.stubGlobal('cancelIdleCallback', (id: number) => clearTimeout(id));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(navigator, 'connection');
});

describe('numbers of the next tap', () => {
  it('are the very answers the pages ask for, and show without waiting', async () => {
    let held = false;
    const calls = stubApi(() => (held ? new Promise(() => {}) : undefined));
    const { container } = await renderApp('/');
    await settle();
    const known = new Set(calls.map(addressOf));
    expect(known.size).toBe(calls.length);
    // From now on nothing is answered any more.
    held = true;
    const isThere = () => expect(container.querySelector('.hero.waiting, .hero .skeleton, main [data-loading]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Crypto' }));
    isThere();
    fireEvent.click(screen.getByRole('button', { name: 'All' }));
    fireEvent.click(screen.getByRole('button', { name: /^1Y/ }));
    isThere();
    for (const name of ['Investments', 'Money', 'Plan', 'Transactions']) {
      fireEvent.click(screen.getAllByRole('link', { name })[0]!);
      await waitFor(() => expect(container.querySelector('main h1, main .hero')).toBeTruthy());
      isThere();
    }
    // Everything but the forms' own lookups had been asked for before.
    const lookups = new Set(['settings', 'sources', 'categories', 'transferReview']);
    expect(calls.filter((call) => !known.has(addressOf(call)) && !lookups.has(call.name))).toEqual([]);
  });

  it('on Investments are also the largest assets', async () => {
    let held = false;
    const calls = stubApi(() => (held ? new Promise(() => {}) : undefined));
    const { container } = await renderApp('/investments');
    await settle();
    expect(callsOf(calls, 'assetDetail').length).toBeGreaterThan(1);
    expect(callsOf(calls, 'assetDetail').length).toBeLessThanOrEqual(6);
    held = true;
    fireEvent.click(container.querySelector('main a[href="/assets/BTC"]')!);
    await waitFor(() => expect(container.querySelector('.asset-page h1')?.textContent).toBe('Bitcoin'));
    expect(container.querySelector('.hero .skeleton, main [data-loading]')).toBeNull();
  });

  it('on Money are also the operations behind the bars', async () => {
    let held = false;
    const money = { ...mockResponse('money'), monthly: [{ month: '2026-03', in: 2000, out: 1500, invested: 0, returned: 0, interest: 0, fees: 0 }], spending: [{ month: '2026-03', category: 'food', value: 900 }, { month: '2026-03', category: 'transport', value: 600 }] };
    const calls = stubApi((call) => (held ? new Promise(() => {}) : call.name === 'money' ? money : undefined));
    const { container } = await renderApp('/money');
    await settle();
    held = true;
    const known = new Set(callsOf(calls, 'operations').map(addressOf));
    const bars = [...container.querySelectorAll<HTMLAnchorElement>('main a[href*="/transactions?category="]')];
    expect(bars.length).toBeGreaterThan(0);
    fireEvent.click(bars[0]!);
    await waitFor(() => expect(container.querySelector('main h1')?.textContent).toContain('Transactions'));
    expect(container.querySelector('main [data-loading]')).toBeNull();
    expect(callsOf(calls, 'operations').filter((call) => !known.has(addressOf(call)))).toEqual([]);
  });

  it('are asked for again after a change, and none from before it is kept', async () => {
    const calls = stubApi();
    await renderApp('/');
    await settle();
    const before = callsOf(calls, 'plan').length;
    expect(before).toBe(1);
    await act(() => apiRequest('updatePlanSettings', { body: { payday: 25 } }));
    await settle();
    expect(callsOf(calls, 'plan')).toHaveLength(2);
  });

  it('lead to the login once when the session has ended elsewhere', async () => {
    let ended = false;
    const calls = stubApi((call) => (ended && call.name !== 'health' ? Response.json({ error: 'unauthorized' }, { status: 401 }) : undefined));
    await renderApp('/');
    await settle();
    ended = true;
    // Something else empties what is kept: the numbers are asked for again.
    act(() => forgetAnswers());
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    const asked = calls.length;
    await settle();
    expect(calls.length).toBe(asked);
  });

  it('keep the answer that was asked for last, whichever arrives last', () => {
    const since = answerGeneration();
    rememberAnswer('plan {}', { data: 'new', etag: null }, since, 2000);
    rememberAnswer('plan {}', { data: 'old', etag: null }, since, 1000);
    expect(cachedAnswer('plan {}')?.data).toBe('new');
    expect([keptSince('plan {}', 2000), keptSince('plan {}', 2001)]).toEqual([true, false]);
  });

  it('never fill a form: it waits for what the server says now', async () => {
    const calls = stubApi();
    const { container } = await renderApp('/');
    await settle();
    cleanup();
    let answer = () => {};
    const held = new Promise<void>((resolve) => (answer = resolve));
    const again = stubApi((call) => (call.name === 'operations' ? held.then(() => undefined) : undefined));
    const page = await renderApp('/transactions');
    expect(callsOf(calls, 'operations')).toHaveLength(1);
    fireEvent.click(await waitFor(() => page.container.querySelector<HTMLElement>('.entries .list-row, .entries li button')!));
    await settle();
    expect(document.querySelector('dialog, [role="dialog"]')).toBeNull();
    answer();
    await waitFor(() => expect(document.querySelector('dialog, [role="dialog"]')).toBeTruthy());
    // And the list is asked for once, not twice.
    expect(callsOf(again, 'operations')).toHaveLength(1);
    expect(container).toBeTruthy();
  });

  it('use up the overview the server named when this device shows it before fees', async () => {
    act(() => feeMode.set('before'));
    window.history.replaceState(null, '', '/');
    const calls = stubApi();
    await renderApp('/');
    await waitFor(() => expect(callsOf(calls, 'overview').map(addressOf)).toContain('/api/overview?range=ALL&currency=CHF&priceCurrency=CHF'));
    act(() => feeMode.set('after'));
  });

  it('are left alone when the phone saves data', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    const calls = stubApi();
    await renderApp('/');
    await settle();
    expect(callsOf(calls, 'plan')).toHaveLength(0);
  });
});

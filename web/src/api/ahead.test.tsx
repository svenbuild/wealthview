// The numbers of the next tap, asked for ahead: exactly what the pages ask for themselves, shown at once, never kept
// over a change, and asked for again with the others.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callsOf, renderApp, stubApi, type ApiCall } from '../components/testing';
import { forgetAnswers } from './cache';
import { apiRequest } from './client';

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

  it('are left alone when the phone saves data', async () => {
    Object.defineProperty(navigator, 'connection', { configurable: true, value: { saveData: true } });
    const calls = stubApi();
    await renderApp('/');
    await settle();
    expect(callsOf(calls, 'plan')).toHaveLength(0);
  });
});

// What moves: numbers that count, pages that glide, fingers that pull, swipe and drag, and "load everything again".
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { SourceDto } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { CountingNumber } from '../CountingNumber';
import { formatValue } from '../format';
import { callsOf, renderApp, stubApi, stubPhoneWidth } from '../testing';
import { glideBetween } from './glide';
import { Sheet } from './Sheet';

/** A system that does not ask for less motion (the other tests run without any). `phone`: also as narrow as one. */
function withMotion(phone = false) {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: phone && !query.includes('reduced-motion'), media: query, addEventListener() {}, removeEventListener() {} }));
}

/** One finger on `target`: down, along the way, up. */
function drag(target: Element, way: [x: number, y: number][], lift = true) {
  const touch = (type: string, [x, y]: [number, number]) => {
    const touches = [{ identifier: 1, clientX: x, clientY: y }];
    act(() => void target.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { touches: type === 'touchend' ? [] : touches })));
  };
  touch('touchstart', way[0]!);
  for (const at of way.slice(1)) touch('touchmove', at);
  if (lift) touch('touchend', way.at(-1)!);
}

const along = (from: [number, number], to: [number, number]) => Array.from({ length: 11 }, (_, step): [number, number] => [from[0] + ((to[0] - from[0]) * step) / 10, from[1] + ((to[1] - from[1]) * step) / 10]);

afterEach(() => vi.useRealTimers());

describe('CountingNumber', () => {
  const text = (value: number) => value.toFixed(0);
  const frames = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

  beforeEach(() => vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] }));

  it('counts from the shown value to the new one and ends exactly on it', async () => {
    withMotion();
    const { container, rerender } = render(<CountingNumber value={1000} text={text} />);
    expect(container.textContent).toBe('1000');
    rerender(<CountingNumber value={2000} text={text} />);
    await frames(120);
    const midway = Number(container.textContent);
    expect(midway).toBeGreaterThan(1000);
    expect(midway).toBeLessThan(2000);
    // Another pick meanwhile: on from where it is.
    rerender(<CountingNumber value={500} text={text} />);
    expect(Number(container.textContent)).toBe(midway);
    await frames(600);
    expect(container.textContent).toBe('500');
  });

  it('shows a value under a finger at once, and every value when the system asks for less motion', () => {
    withMotion();
    const { container, rerender } = render(<CountingNumber value={1} text={text} />);
    rerender(<CountingNumber value={9} text={text} instant />);
    expect(container.textContent).toBe('9');
    vi.unstubAllGlobals();
    rerender(<CountingNumber value={77} text={text} />);
    expect(container.textContent).toBe('77');
  });
});

describe('the way a page comes in', () => {
  const to = (pathname: string, state: unknown = null) => ({ pathname, state });
  it.each([
    ['/', to('/assets/BTC'), 'over'],
    ['/assets/BTC', to('/'), 'off'],
    ['/assets/BTC', to('/assets/ETH', { swipe: 'next' }), 'swipe-next'],
    ['/assets/ETH', to('/assets/BTC', { swipe: 'previous' }), 'swipe-previous'],
    ['/', to('/investments'), 'next'],
    ['/transactions', to('/money'), 'previous'],
    ['/sources', to('/settings'), 'next'],
    ['/login', to('/'), 'fade'],
    ['/', to('/nowhere'), 'fade'],
  ] as const)('%s to %o: %s', (from, next, glide) => {
    expect(glideBetween(from, next)).toBe(glide);
  });
});

describe('from coin to coin', () => {
  const coin = () => screen.getByRole('heading', { level: 1 }).textContent;
  /** The coin of the address: BTC first, then ETH, SOL. */
  function coins() {
    const order = [['BTC', 'Bitcoin'], ['ETH', 'Ethereum'], ['SOL', 'Solana']] as const;
    return stubApi((call) => {
      if (call.name !== 'assetDetail') return undefined;
      const at = order.findIndex(([id]) => call.path.endsWith(`/${id}`));
      const side = (index: number) => (order[index] ? { assetId: order[index][0], symbol: order[index][0] } : null);
      const answer = structuredClone(mockResponse('assetDetail'));
      const [assetId, name] = order[at]!;
      return { ...answer, asset: { ...answer.asset, assetId, symbol: assetId, name }, previous: side(at - 1), next: side(at + 1) };
    });
  }

  it('swipes to the next and the one before, asked for ahead; a short swipe or one on the chart stays', async () => {
    stubPhoneWidth();
    const calls = coins();
    const { container } = await renderApp('/assets/ETH');
    expect(coin()).toBe('Ethereum');
    await waitFor(() => expect(callsOf(calls, 'assetDetail').map((call) => call.path)).toEqual(['/api/assets/ETH', '/api/assets/SOL', '/api/assets/BTC']));
    const head = () => container.querySelector('.asset-head')!;
    drag(head(), along([300, 100], [280, 100]));
    drag(container.querySelector('.chart-canvas')!, along([300, 100], [80, 100]));
    // Mostly downwards: the page scrolls.
    drag(head(), along([300, 100], [200, 300]));
    expect(coin()).toBe('Ethereum');
    drag(head(), along([300, 100], [150, 105]));
    await waitFor(() => expect(coin()).toBe('Solana'));
    // The last one: nothing on that side.
    drag(head(), along([300, 100], [100, 100]));
    expect(coin()).toBe('Solana');
    drag(head(), along([100, 100], [300, 100]));
    await waitFor(() => expect(coin()).toBe('Ethereum'));
  });

  it('does the same with the arrow keys and the links', async () => {
    coins();
    await renderApp('/assets/BTC');
    fireEvent.keyDown(document.body, { key: 'ArrowLeft' });
    expect(coin()).toBe('Bitcoin');
    fireEvent.keyDown(document.body, { key: 'ArrowRight' });
    await waitFor(() => expect(coin()).toBe('Ethereum'));
    fireEvent.click(screen.getByRole('link', { name: 'SOL' }));
    await waitFor(() => expect(coin()).toBe('Solana'));
    expect(screen.queryByRole('link', { name: 'BTC' })).toBeNull();
  });
});

describe('load everything again', () => {
  const worth = (container: HTMLElement) => container.querySelector('.hero-value .num')!.textContent;
  const withWorth = (netWorth: number) => {
    const answer = structuredClone(mockResponse('overview'));
    return { ...answer, tiles: { ...answer.tiles, netWorth } };
  };

  it('syncs every source, waits for them and shows the new numbers', async () => {
    let synced = false;
    const calls = stubApi((call) => {
      if (call.name === 'syncAll') {
        synced = true;
        return { started: 3 };
      }
      return call.name === 'overview' ? withWorth(synced ? 222_222 : 111_111) : undefined;
    });
    const { container } = await renderApp('/');
    expect(worth(container)).toBe(formatValue(111_111, 'money'));
    fireEvent.click(screen.getByRole('button', { name: 'Reload everything' }));
    // A second tap meanwhile does nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Reloading' }));
    await waitFor(() => expect(worth(container)).toBe(formatValue(222_222, 'money')));
    expect(callsOf(calls, 'syncAll')).toHaveLength(1);
    // The mocks hold one source that fails.
    expect(screen.getByText('Revolut X could not sync', { selector: '.toast' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reload everything' })).toBeTruthy();
  });

  it('starts with a page pulled down far enough', async () => {
    stubPhoneWidth();
    const calls = stubApi();
    const { container } = await renderApp('/');
    const main = container.querySelector('main')!;
    drag(main, along([100, 100], [100, 140]));
    expect(callsOf(calls, 'syncAll')).toHaveLength(0);
    drag(main, along([100, 100], [100, 260]));
    await waitFor(() => expect(callsOf(calls, 'syncAll')).toHaveLength(1));
    expect(container.querySelector<HTMLElement>('.pull-page')!.style.transform).toBe('');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload everything' })).toBeTruthy());
  });

  it('waits for syncs that were running already, and does not call a paused source up to date', async () => {
    const sources = mockResponse('sources').sources;
    const answer = (status: SourceDto['status']) => ({ sources: sources.map((source) => ({ ...source, status })) });
    let asked = 0;
    stubApi((call) => {
      if (call.name === 'syncAll') return { started: 0 };
      if (call.name === 'sources') return answer(asked++ < 2 ? 'syncing' : 'waiting');
      return undefined;
    });
    await renderApp('/investments');
    fireEvent.click(screen.getByRole('button', { name: 'Reload everything' }));
    expect(await screen.findByText(/could not sync$/, { selector: '.toast' }, { timeout: 3000 })).toBeTruthy();
    expect(asked).toBeGreaterThanOrEqual(3);
  });

  it.each([
    ['no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['a proxy whose server is away', async () => Response.json({}, { status: 502 })],
  ])('keeps the numbers with %s, says so for as long as they are old, and asks again', async (_name, answer) => {
    stubApi((call) => (call.name === 'overview' ? withWorth(111_111) : undefined));
    const { container } = await renderApp('/');
    vi.stubGlobal('fetch', vi.fn(answer));
    act(() => void window.dispatchEvent(new Event('online')));
    expect(await screen.findByText('WealthView is restarting, back in a moment. Last known numbers')).toBeTruthy();
    expect(worth(container)).toBe(formatValue(111_111, 'money'));
    stubApi((call) => (call.name === 'overview' ? withWorth(333_333) : undefined));
    act(() => void window.dispatchEvent(new Event('online')));
    await waitFor(() => expect(worth(container)).toBe(formatValue(333_333, 'money')));
    expect(screen.queryByText('WealthView is restarting, back in a moment. Last known numbers')).toBeNull();
  });

  const LINE = 'WealthView is restarting, back in a moment. Last known numbers';
  const away = () => vi.stubGlobal('fetch', vi.fn(async () => Response.json({}, { status: 502 })));

  it('keeps the numbers for a range it cannot load, and gets it by itself later', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    stubApi((call) => (call.name === 'overview' ? withWorth(111_111) : undefined));
    const { container } = await renderApp('/');
    away();
    fireEvent.click(screen.getByRole('button', { name: /^1Y/ }));
    expect(await screen.findByText(LINE)).toBeTruthy();
    expect(worth(container)).toBe(formatValue(111_111, 'money'));
    // Still away after the next try: nothing jumps.
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(screen.getByText(LINE)).toBeTruthy();
    stubApi((call) => (call.name === 'overview' ? withWorth(333_333) : undefined));
    await act(() => vi.advanceTimersByTimeAsync(30_000));
    await waitFor(() => expect(worth(container)).toBe(formatValue(333_333, 'money')));
    expect(screen.queryByText(LINE)).toBeNull();
  });

  it('keeps the numbers of the other pages too when a try does not reach the server', async () => {
    stubApi((call) => (call.name === 'overview' ? withWorth(111_111) : undefined));
    const { container } = await renderApp('/');
    away();
    fireEvent.click(screen.getByRole('button', { name: 'Reload everything' }));
    fireEvent.click(within(await waitFor(() => screen.getByText(LINE).closest<HTMLElement>('.alert')!)).getByRole('button', { name: 'Retry' }));
    fireEvent.click(screen.getAllByRole('link', { name: 'Transactions' })[0]!);
    await waitFor(() => expect(container.querySelector('.hero-value')).toBeNull());
    fireEvent.click(screen.getAllByRole('link', { name: 'Overview' })[0]!);
    await waitFor(() => expect(worth(container)).toBe(formatValue(111_111, 'money')));
    expect(await screen.findByText(LINE)).toBeTruthy();
  });

  it('goes on asking for running syncs after one question about them was lost', async () => {
    let asked = 0;
    let synced = false;
    stubApi((call) => {
      if (call.name === 'sources') {
        synced = ++asked >= 3;
        const sources = mockResponse('sources').sources.map((source) => ({ ...source, status: synced ? 'ok' : 'syncing' }));
        return asked === 1 ? new Response('{}', { status: 502 }) : { sources };
      }
      return call.name === 'investments' ? { ...mockResponse('investments'), gain: { value: synced ? 222_222 : 111_111, pct: null } } : undefined;
    });
    const { container } = await renderApp('/investments');
    fireEvent.click(screen.getByRole('button', { name: 'Reload everything' }));
    expect(await screen.findByText('Still syncing. The numbers will update shortly.')).toBeTruthy();
    await waitFor(() => expect(container.textContent).toContain(formatValue(222_222, 'money')), { timeout: 4000 });
  });

  it('shows the numbers of a quick source while a slow one still syncs', async () => {
    let asked = 0;
    let done = false;
    stubApi((call) => {
      if (call.name === 'sources') {
        asked++;
        return { sources: mockResponse('sources').sources.map((source, index) => ({ ...source, status: asked < 3 || (index === 0 && !done) ? 'syncing' : 'ok' })) };
      }
      return call.name === 'investments' ? { ...mockResponse('investments'), gain: { value: asked >= 3 ? 222_222 : 111_111, pct: null } } : undefined;
    });
    const { container } = await renderApp('/investments');
    fireEvent.click(screen.getByRole('button', { name: 'Reload everything' }));
    await waitFor(() => expect(container.textContent).toContain(formatValue(222_222, 'money')), { timeout: 4000 });
    expect(screen.getByRole('button', { name: 'Reloading' })).toBeTruthy();
    done = true;
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reload everything' })).toBeTruthy(), { timeout: 4000 });
  });

  it('does not keep numbers under another currency than the picked one', async () => {
    stubApi();
    const { container } = await renderApp('/');
    away();
    fireEvent.click(container.querySelector('.hero-value button')!);
    expect(await screen.findByText(/WealthView is restarting/)).toBeTruthy();
    expect(container.querySelector('.hero-value .num')).toBeNull();
  });

  it('does not say "up to date" above old numbers', async () => {
    stubApi((call) => (call.name === 'overview' ? withWorth(111_111) : undefined));
    await renderApp('/');
    const sources = mockResponse('sources').sources.map((source) => ({ ...source, status: 'ok' }));
    vi.stubGlobal('fetch', vi.fn(async (url: string) => (/overview/.test(url) ? Response.json({}, { status: 502 }) : Response.json(/sync/.test(url) ? { started: 1 } : /views/.test(url) ? { groups: [], priceSources: {}, saved: [] } : { sources }))));
    fireEvent.click(screen.getByRole('button', { name: 'Reload everything' }));
    expect(await screen.findByText(/last known numbers/i)).toBeTruthy();
    expect(screen.queryByText('Everything is up to date')).toBeNull();
  });
});

describe('a sheet on a phone', () => {
  it('closes when it is dragged down far enough, and slides back after a short drag', async () => {
    withMotion(true);
    const onClose = vi.fn();
    render(
      <Sheet title="More" onClose={onClose}>
        <p>Content</p>
        <input aria-label="Field" />
      </Sheet>,
    );
    const sheet = screen.getByRole('dialog');
    drag(screen.getByText('Content'), along([100, 100], [100, 150]), false);
    expect(sheet.style.transform).toBe('translateY(50px)');
    // Held still before it lifts: no flick.
    act(() => void sheet.dispatchEvent(new Event('touchcancel', { bubbles: true })));
    expect(sheet.style.transform).toBe('');
    // Quick, but held still before it lifts: no flick either.
    {
      const touch = (type: string, y: number, timeStamp: number) => {
        const touches = type === 'touchend' ? [] : [{ identifier: 1, clientX: 100, clientY: y }];
        const event = Object.defineProperty(Object.assign(new Event(type, { bubbles: true }), { touches }), 'timeStamp', { value: timeStamp });
        act(() => void screen.getByText('Content').dispatchEvent(event));
      };
      touch('touchstart', 100, 1000);
      touch('touchmove', 120, 1025);
      touch('touchmove', 140, 1050);
      touch('touchend', 140, 3000);
    }
    expect(sheet.style.transform).toBe('');
    // A field keeps its own gestures.
    drag(screen.getByLabelText('Field'), along([100, 100], [100, 400]));
    expect(onClose).not.toHaveBeenCalled();
    drag(screen.getByText('Content'), along([100, 100], [100, 300]));
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
  });
});

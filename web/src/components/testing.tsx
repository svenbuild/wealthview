// Test helpers of the page tests: a fetch that answers GET routes from the static mocks (optionally changed per call),
// answers changes plausibly and records every call, plus rendering of the whole app at a URL. Used by tests only.
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { expect, vi } from 'vitest';
import { API_ROUTES, type DisplayCurrency, type RouteName, type TaxPerson, type TaxStatusResponse, type ViewsResponse } from '@wealthview/shared';
import { App } from '../app';
import { CURRENCY_MOCK_ROUTES, mockResponse, SINGLE_MOCK_ROUTES, type MockRoute } from '../api/mock/index';
import LoginPage from '../pages/login/index';

export interface ApiCall {
  name: RouteName;
  method: string;
  path: string;
  query: URLSearchParams;
  body: unknown;
}

/** Answer of a route (or a promise of it); undefined falls back to the default answer. */
export type Answer = (call: ApiCall) => unknown;

/** Changes the mock answer of a GET route (gets a deep copy of the mock). */
type MockOverrides = Partial<Record<MockRoute, (data: never) => unknown>>;

// Taken before a test fakes the timers.
const realSetTimeout = globalThis.setTimeout;

const MOCKED = new Set<string>([...CURRENCY_MOCK_ROUTES, ...SINGLE_MOCK_ROUTES]);

function routeOf(method: string, path: string): RouteName {
  for (const [name, route] of Object.entries(API_ROUTES) as [RouteName, (typeof API_ROUTES)[RouteName]][]) {
    const pattern = new RegExp(`^${route.path.replace(/:[A-Za-z]+/g, '[^/]+')}$`);
    if (route.method === method && pattern.test(path)) return name;
  }
  throw new Error(`No route for ${method} ${path}`);
}

/** The demo holds coins only. */
const VIEWS: ViewsResponse = { groups: ['crypto'], priceSources: { crypto: ['CoinGecko'] }, saved: [] };

/** GET routes: a copy of the mock in the requested currency. Changes: a plausible answer. */
function defaultAnswer(call: ApiCall): unknown {
  const currency = (call.query.get('currency') ?? 'CHF') as DisplayCurrency;
  const priceCurrency = (call.query.get('priceCurrency') ?? currency) as DisplayCurrency;
  // The mocks are an instance with a password (no first-run setup).
  if (call.name === 'health') return { version: '0.0.0', demo: true, setupRequired: false, passkeys: false };
  if (call.name === 'boot') return { demo: true, displayMode: mockResponse('settings').displayMode, logos: mockResponse('logos').logos, views: VIEWS, newer: null, demoLook: false, lockSeconds: null };
  if (call.name === 'views') return VIEWS;
  if (MOCKED.has(call.name)) return structuredClone(mockResponse(call.name as MockRoute, currency, priceCurrency));
  const body = call.body as Record<string, unknown>;
  const source = mockResponse('sources').sources[0]!;
  switch (call.name) {
    case 'setOverride':
      return { override: { entryId: call.path.split('/')[3], ...body } };
    case 'createSource':
    case 'updateSource':
      return { source: { ...source, ...body } };
    case 'testSource':
      return { ok: true, message: 'Key is read-only.', warnings: [] };
    case 'syncSource':
      return { started: true, message: null };
    case 'publicKey':
      return { publicKey: '-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEA\n-----END PUBLIC KEY-----\n' };
    case 'importFile':
      return { source, added: 3, created: true };
    case 'taxStatus':
      return taxStatus({ year: Number(call.path.split('/').pop()) });
    case 'taxDocuments':
      return { year: Number(call.path.split('/')[3]), documents: [] };
    case 'startTwoFactor':
      return { secret: 'JBSWY3DPEHPK3PXP', uri: 'otpauth://totp/WealthView?secret=JBSWY3DPEHPK3PXP' };
    case 'updateAssetSettings': {
      const assetId = decodeURIComponent(call.path.split('/').pop()!);
      const row = mockResponse('settings').assets.find((asset) => asset.assetId === assetId)!;
      // Like the server: a mapping is the user's choice and its only source here.
      const mapped = body.coingeckoId ? { unpriced: false, priceOrigin: 'manual', priceSources: [`CoinGecko ${body.coingeckoId}`], priceNote: null } : {};
      return { ...row, ...body, ...mapped };
    }
    case 'updateSourceSettings': {
      const settings = mockResponse('settings');
      const sourceId = decodeURIComponent(call.path.split('/').pop()!);
      return { ...settings, sources: settings.sources.map((row) => (row.sourceId === sourceId ? { ...row, ...body } : row)) };
    }
    default:
      return { ok: true };
  }
}

export const TAX_PERSON: TaxPerson = { lastName: 'Muster', firstName: 'Hans', address: 'Musterstrasse 1', postcodeCity: '8000 Zürich', taxId: '' };

/** A tax year that is over, with two coins the Kursliste values and two it does not. */
export function taxStatus(change: Partial<TaxStatusResponse> & { state?: TaxStatusResponse['kursliste']['state'] } = {}): TaxStatusResponse {
  const { state = 'loaded', ...rest } = change;
  return {
    year: 2025,
    years: [2026, 2025, 2024],
    complete: true,
    kursliste: {
      state,
      source: state === 'loaded' ? 'https://www.ictax.admin.ch/extern/api/download/1/h/kursliste_2025.zip' : null,
      importedAt: state === 'loaded' ? '2026-01-12T08:00:00.000Z' : null,
      coins: state === 'loaded' ? 82 : 0,
      currencies: state === 'loaded' ? 166 : 0,
      message: null,
    },
    matched: [
      { symbol: 'BTC', name: 'Bitcoin' },
      { symbol: 'ETH', name: 'Ethereum' },
    ],
    missing: [
      { symbol: 'ARB', reason: 'Nicht in der Kursliste.', rate: 'market' },
      { symbol: 'MOON', reason: 'Nicht in der Kursliste.', rate: 'none' },
    ],
    providers: [
      { name: 'Kraken', entries: 145 },
      { name: 'OneKey', entries: 12 },
    ],
    openPoints: ['ARB: Nicht in der Kursliste. Bewertet mit dem Marktkurs per 31.12.'],
    person: TAX_PERSON,
    bank: { securities: [], accounts: [], reload: false },
    ...rest,
  };
}

/** A fetch function that records each call in `calls` and answers with `answer`, else the default answer. */
function fakeFetch(answer: Answer, calls: ApiCall[]) {
  return async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    const call: ApiCall = {
      name: routeOf(method, url.pathname),
      method,
      path: url.pathname,
      query: url.searchParams,
      // A file (the Kursliste upload) is kept as it is.
      body: init?.body instanceof Blob ? init.body : init?.body ? JSON.parse(String(init.body)) : undefined,
    };
    calls.push(call);
    // An answer may be a promise, so a test can hold a request open.
    const result = (await answer(call)) ?? defaultAnswer(call);
    return result instanceof Response ? result : Response.json(result);
  };
}

/** fetch() answering from the mocks; `overrides` change the mock of single GET routes. */
export function mockFetch(overrides: MockOverrides = {}) {
  return fakeFetch((call) => {
    const change = overrides[call.name as MockRoute] as ((value: unknown) => unknown) | undefined;
    return change && call.method === 'GET' ? change(defaultAnswer(call)) : undefined;
  }, []);
}

/** Opens the extra form or setup guide in a source sheet. */
export function openSourceDetails(): void {
  const details = document.querySelector<HTMLDetailsElement>('.source-details')!;
  details.open = true;
  fireEvent(details, new Event('toggle'));
}

/** Stubs fetch and returns the list of calls made (in order). `answer` can replace single answers. */
export function stubApi(answer: Answer = () => undefined): ApiCall[] {
  const calls: ApiCall[] = [];
  vi.stubGlobal('fetch', vi.fn(fakeFetch(answer, calls)));
  return calls;
}

/** Calls of one route. */
export function callsOf(calls: ApiCall[], name: RouteName): ApiCall[] {
  return calls.filter((call) => call.name === name);
}

/** Renders the app at `url`. */
export function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <App />
    </MemoryRouter>,
  );
}

/** Waits until nothing on the page loads any more. */
export async function pageLoaded(container: HTMLElement) {
  await waitFor(() => expect(container.querySelector('[data-loading]')).toBeNull());
}

/** Renders the app at `url` and waits until the page finished loading. */
export async function renderApp(url: string) {
  const view = renderAt(url);
  await pageLoaded(view.container);
  await waitFor(() => expect(view.container.querySelector('main h1')).not.toBeNull());
  return view;
}

/** Renders the login page alone; the overview behind it is a line of text. */
export function renderLogin(url = '/login') {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/" element={<p>Signed in</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

/**
 * The button with this name once it is enabled: a page disables its buttons while a save runs, so a click before the
 * save finished would be lost.
 */
export function enabledButton(name: string | RegExp): Promise<HTMLButtonElement> {
  return waitFor(() => {
    const button = screen.getByRole('button', { name }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    return button;
  });
}

/**
 * Waits until `count` charts are drawn. A chart draws its canvas in an effect after the data rendered; under CPU load
 * React runs that effect in a later task than the render, so the canvas can be missing right after `findBy...`.
 */
export async function chartsDrawn(container: HTMLElement, count: number) {
  await waitFor(() => expect(container.querySelectorAll('.chart canvas')).toHaveLength(count));
}

/**
 * Under fake timers: moves the clock on in steps of a second until `calls` holds `count` calls of `name`, and returns
 * how far it moved. A polling page sets its next timer only after the previous answer rendered, which under CPU load
 * can come after one big step of the clock; small steps with a short real pause between them let it catch up. The
 * distance is therefore at least the page's interval (a lower bound), plus the steps it needed to catch up.
 */
export async function advanceUntilCalls(calls: ApiCall[], name: RouteName, count: number): Promise<number> {
  let moved = 0;
  while (callsOf(calls, name).length < count) {
    if (moved >= 120_000) throw new Error(`${callsOf(calls, name).length} of ${count} ${name} calls after ${moved} ms`);
    await vi.advanceTimersByTimeAsync(1000);
    moved += 1000;
    await new Promise((resolve) => realSetTimeout(resolve, 20));
  }
  return moved;
}

/** Makes the page believe it runs at phone width (matchMedia matches). */
export function stubPhoneWidth() {
  const wide = window.matchMedia;
  vi.stubGlobal('matchMedia', (query: string) => ({ ...wide(query), matches: true }));
}

/** A percent as the app prints it ("+127.57%", "-3.2 %"). */
const PERCENT = /[+\-−]?\d[\d'.,]*\s?%/g;

/**
 * Visible text and the values of fields (a stored CHF value in an editor). Percentages are public and stay visible in
 * privacy mode, so they are taken out: a percent such as +127.57% must not count as the amount 127.57. Each text node
 * on its own, so an amount printed right before a percent ("1'234.56" "45.3%") is never removed with it.
 */
export function visibleText(container: HTMLElement): string {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  const texts: string[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push((node.textContent ?? '').replace(PERCENT, ' '));
  const fields = [...container.querySelectorAll('input')].map((input) => input.value);
  return [...texts, ...fields].join(' ');
}

/**
 * Zooms a time chart as a person does: its Move button on, the wheel over the middle of the plot. Returns once the
 * chart has drawn the zoom; Move stays on.
 */
export async function zoomChart(over: HTMLElement): Promise<void> {
  const move = over.closest('figure')!.querySelector<HTMLButtonElement>('.chart-move')!;
  if (move.getAttribute('aria-pressed') !== 'true') act(() => move.click());
  const width = parseFloat(over.style.width) || 600;
  vi.spyOn(over, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 0, y: 0, width, height: 100 }));
  act(() => void over.dispatchEvent(new WheelEvent('wheel', { deltaY: -600, clientX: width / 2, bubbles: true, cancelable: true })));
  // The zoom is drawn on the next frame.
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

/**
 * What the readouts and hero heads show while a finger moves across each chart, step by step (the touch path of
 * charts/uplot.ts followTouch), and after it lifts. `zoomed`: each time chart is zoomed in first (zoomChart) and set
 * back to its Values mode, so the finger scrubs the zoomed part.
 */
export async function scrubbedText(container: HTMLElement, zoomed = false): Promise<string> {
  // uPlot sets up its scales right after the first render.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  const seen = new Set<string>();
  const look = () => container.querySelectorAll<HTMLElement>('.hero-head, .chart-readout').forEach((element) => seen.add(visibleText(element)));
  for (const over of container.querySelectorAll<HTMLElement>('.u-over')) {
    const move = over.closest('figure')?.querySelector<HTMLButtonElement>('.chart-move');
    if (zoomed && move) {
      await zoomChart(over);
      look();
      act(() => move.click());
    }
    const width = parseFloat(over.style.width) || 600;
    vi.spyOn(over, 'getBoundingClientRect').mockReturnValue(DOMRect.fromRect({ x: 0, y: 0, width, height: 100 }));
    const finger = (type: string, left: number) => act(() => void over.dispatchEvent(new PointerEvent(type, { pointerType: 'touch', clientX: left, clientY: 50, bubbles: true, cancelable: true })));
    finger('pointerdown', 0);
    for (let step = 0; step <= 100; step++) {
      finger('pointermove', (width * step) / 100);
      look();
    }
    finger('pointerup', width);
    look();
  }
  return [...seen].join(' ');
}

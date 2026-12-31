// Privacy mode: every page rendered with amounts hidden must not show one amount of the mock data. The amounts are
// collected from every mock answer (money and quantities, formatted as the app formats them with privacy off);
// market prices per unit are public and stay visible, so `price` fields and price series are not collected.
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { type Warning } from '@wealthview/shared';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CURRENCY_MOCK_ROUTES, MIXED_MOCK_ROUTES, mockResponse, SINGLE_MOCK_ROUTES } from './api/mock/index';
import { formatMoney, formatQuantity } from './components/format';
import { WarningStrip } from './components/layout/WarningStrip';
import { MASK, setAmountsHidden } from './components/privacy';
import { mockFetch, renderApp, scrubbedText, stubPhoneWidth, visibleText } from './components/testing';
import { SCREENS } from './screens';

/** Keys whose numbers are public or not amounts (prices per unit, percentages, shares, counts, versions). */
const NOT_AMOUNTS = /^(price|pct|share|total|change24h|change7d|change30d|change1y|done|count|size|versionCode|entriesCount|syncIntervalMin|year|recoveryCodesLeft)$/;
/** Keys whose strings are quantities of an asset. */
const QUANTITY_KEYS = /^(amount|quantity|computed|reported|difference)$/;

/**
 * Every amount of a mock answer as the app could print it (CHF and USD grouping: the mixed mode shows average buy
 * prices in USD; privacy off), long enough to be unique.
 */
function amounts(value: unknown, key = '', found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((item) => amounts(item, key, found));
  else if (value && typeof value === 'object') {
    // A chart series of market prices ({ key: 'price', values }) is public like a price field.
    if ((value as { key?: unknown }).key === 'price') return found;
    for (const [name, item] of Object.entries(value)) amounts(item, name, found);
  } else if (typeof value === 'number' && !NOT_AMOUNTS.test(key) && Number.isFinite(value) && Math.abs(value) >= 100) {
    found.add(formatMoney(Math.abs(value)));
  } else if (typeof value === 'string' && QUANTITY_KEYS.test(key) && /^-?\d+(\.\d+)?$/.test(value) && value.replace('-', '').length >= 5) {
    found.add(formatQuantity(value.replace('-', '')));
  }
  return found;
}

/**
 * Amounts shown as whole numbers in `text`. Scrubbing shows thousands of public prices, and "41'171.95" must not count
 * as the amount 171.95.
 */
function shownAmounts(text: string): string[] {
  const escape = (amount: string) => amount.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return [...leaks].filter((amount) => new RegExp(`(?<![\\d'.,])${escape(amount)}(?!\\d)`).test(text));
}

let leaks: Set<string>;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(mockFetch()));
  // Collected with privacy off (the formatters mask while it is on).
  setAmountsHidden(false);
  leaks = new Set([
    ...[...CURRENCY_MOCK_ROUTES, ...SINGLE_MOCK_ROUTES].flatMap((name) => [...amounts(mockResponse(name))]),
    ...MIXED_MOCK_ROUTES.flatMap((name) => [...amounts(mockResponse(name, 'CHF', 'USD'))]),
  ]);
  setAmountsHidden(true);
});
const pages = SCREENS.filter((screen) => screen.auth).map((screen) => [screen.id, screen.path.replace(':assetId', 'BTC')]);
/** Every page again in the mixed display mode (prices in USD, amounts in CHF). */
const mixedPages = pages.map(([id, url]) => [`${id} (mixed)`, `${url}?currency=MIXED`]);

describe('privacy mode', () => {
  it('collects enough amounts from the mocks to mean something', () => {
    expect(leaks.size).toBeGreaterThan(200);
    setAmountsHidden(false);
    const net = formatMoney(mockResponse('overview').tiles.netWorth);
    expect(leaks).toContain(net);
    // Whole numbers count, also with a sign; a number inside a longer one does not.
    expect(shownAmounts(`Net worth -${net} CHF`)).toContain(net);
    expect(shownAmounts(`9'${net}`)).not.toContain(net);
  });

  it.each([...pages, ...mixedPages])('shows no amount on %s, also while a finger scrubs its charts, zoomed or not', async (_id, url) => {
    const { container } = await renderApp(url);
    const text = visibleText(container);
    const shown = [...leaks].filter((amount) => text.includes(amount));
    expect(shown).toEqual([]);
    const scrubbed = await scrubbedText(container);
    expect(shownAmounts(scrubbed)).toEqual([]);
    // Zoomed in (the Move mode shows the days in view, the axis rescales), then scrubbed in the zoomed part.
    const zoomed = await scrubbedText(container, true);
    expect(shownAmounts(zoomed)).toEqual([]);
    expect(shownAmounts(visibleText(container))).toEqual([]);
  });

  it('scrubs for real: the readouts show the hovered days, the trades there and dots for amounts', async () => {
    const { container } = await renderApp('/assets/BTC');
    const scrubbed = await scrubbedText(container);
    expect(scrubbed).toMatch(/\d{1,2} [A-Z][a-z]{2} \d{4}/);
    expect(scrubbed).toMatch(/\d+ buys, •+ BTC, about •+/);
    expect(scrubbed).toContain(MASK);
    // Zoomed for real: the Move mode names the days in view, and the zoomed part still scrubs with dots.
    const zoomed = await scrubbedText(container, true);
    expect(zoomed).toMatch(/\d{1,2} [A-Z][a-z]{2} \d{4} to \d{1,2} [A-Z][a-z]{2} \d{4}/);
    expect(zoomed).toMatch(/\d+ buys?, •+ BTC, about •+/);
  });

  it('keeps the public USD price in the mixed mode and hides the average buy price and the trades', async () => {
    const { container } = await renderApp('/assets/BTC?currency=MIXED');
    const scrubbed = await scrubbedText(container);
    expect(scrubbed).toMatch(/\d{1,3}('\d{3})*\.\d{2} USD/);
    expect(scrubbed).toMatch(/\d+ buys, •+ BTC, about •+/);
    // A masked amount carries no currency code; the one after the big number is the switch.
    const codes = [...container.querySelectorAll('.masked .currency-code')];
    expect(codes).toEqual([]);
    expect(scrubbed.replaceAll(`${MASK} CHF`, '')).not.toMatch(/• (USD|CHF)/);
  });

  it('keeps an amount that stands right before a percent in its own element', () => {
    const { container } = render(
      <p>
        <span>1'234.56</span>
        <span>45.3%</span>
        <span>+127.57%</span>
      </p>,
    );
    expect(visibleText(container)).toContain("1'234.56");
    expect(visibleText(container)).not.toContain('127.57');
  });

  it('replaces warning details that carry quantities', () => {
    const warnings: Warning[] = [
      { kind: 'oversold', message: 'Kraken disposed 12.3456789 ETH more than it held.', ref: 'e1' },
      { kind: 'reconciliation', message: 'Kraken DOT: reported 0, computed 654.75890267.', ref: 'a1' },
    ];
    const { container } = render(
      <MemoryRouter>
        <WarningStrip warnings={warnings} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: /An account gave away more than it held/ }));
    expect(container.textContent).not.toContain('12.3456789');
    expect(container.textContent).not.toContain('654.75890267');
    expect(container.textContent).toContain('Usually a transfer that is not matched yet');
  });

  it.each(pages)('hides every amount on %s when the switch flips after the page is shown', async (_id, url) => {
    setAmountsHidden(false);
    const { container } = await renderApp(url);
    act(() => setAmountsHidden(true));
    const text = visibleText(container);
    expect([...leaks].filter((amount) => text.includes(amount))).toEqual([]);
  });

  it('hides an open page when another tab hides amounts, without revealing it remotely', async () => {
    setAmountsHidden(false);
    const { container } = await renderApp('/');
    const worth = () => container.querySelector('.hero-value .num')!.textContent;
    expect(worth()).not.toBe(MASK);
    const changed = (newValue: string) => act(() => {
      window.dispatchEvent(new StorageEvent('storage', { key: 'wealthview.hideAmounts', newValue, storageArea: localStorage }));
    });
    changed('1');
    expect(worth()).toBe(MASK);
    changed('0');
    expect(worth()).toBe(MASK);
  });

  it('shows dots in place of the net worth, and the eye at the top switches it off and on', async () => {
    stubPhoneWidth();
    const { container } = await renderApp('/');
    const eye = screen.getByRole('button', { name: 'Hide amounts' });
    expect(eye.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.hero-value')!.textContent).toBe(`${MASK}CHF`);
    fireEvent.click(eye);
    // Formatted after the click: if the click did not switch, this is dots and the next line fails.
    const net = formatMoney(mockResponse('overview').tiles.netWorth);
    expect(container.querySelector('.hero-value')!.textContent).toBe(`${net}CHF`);
    expect(eye.getAttribute('aria-pressed')).toBe('false');
    // Kept per device.
    expect(window.localStorage.getItem('wealthview.hideAmounts')).toBe('0');
  });
});

// The analytics screens in the real app shell: each renders from the mocks, the currency toggle switches every one of
// them, the range selector writes the query; the navigation: its destinations, tab rows, the phone More sheet.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouteName } from '@wealthview/shared';
import { SCREENS } from '../../screens';
import { mockResponse } from '../../api/mock/index';
import { callsOf, pageLoaded, renderApp, stubApi, type ApiCall } from '../testing';

/** Analytics screens with their URL and API route. */
const PAGES: { id: string; url: string; route: RouteName; ranged: boolean }[] = [
  { id: 'overview', url: '/', route: 'overview', ranged: true },
  { id: 'investments', url: '/investments', route: 'investments', ranged: true },
  // It goes month by month.
  { id: 'money', url: '/money', route: 'money', ranged: false },
  { id: 'asset-detail', url: '/assets/BTC', route: 'assetDetail', ranged: true },
  { id: 'account', url: '/accounts/01HFRE9B005KBQSKTHEC4GV3MR/CHF', route: 'accountDetail', ranged: true },
];
/** The numbers with two decimals on the page: they are others in the other currency. */
const amountsOf = (main: HTMLElement) => (main.textContent ?? '').match(/\d[\d']*\.\d{2}/g)?.join(' ') ?? '';
/** The currencies named beside a big number. */
const currenciesOf = (main: HTMLElement) => [...main.querySelectorAll('.currency-switch')].map((unit) => unit.textContent);

/** A window as narrow as the phone navigation width (900 px); other media queries (phone layouts) do not match. */
function phoneMenuWidth() {
  const listeners: (() => void)[] = [];
  const menu = { matches: true, media: '(max-width: 900px)', addEventListener: (_type: string, listener: () => void) => listeners.push(listener), removeEventListener() {} };
  vi.spyOn(window, 'matchMedia').mockImplementation((query) =>
    query === menu.media ? (menu as unknown as MediaQueryList) : ({ matches: query.includes('reduced-motion'), media: query, addEventListener() {}, removeEventListener() {} } as unknown as MediaQueryList),
  );
  return { menu, listeners };
}

let calls: ApiCall[];
beforeEach(() => {
  calls = stubApi();
});
afterEach(() => vi.restoreAllMocks());

const field = (name: string) => screen.getByRole<HTMLInputElement>('textbox', { name });
const type = (name: string, value: string) => {
  fireEvent.change(field(name), { target: { value } });
  fireEvent.blur(field(name));
};

describe('analytics screens', () => {
  it('covers every analytics screen of the app', () => {
    const wp8 = SCREENS.filter((screen) => screen.owner === 'wp8').map((screen) => screen.id);
    expect(PAGES.map((page) => page.id).sort()).toEqual([...wp8].sort());
  });

  it.each(PAGES)('$id renders from the mocks and the currency toggle switches it to USD', async ({ url, route }) => {
    const errors = vi.spyOn(console, 'error');
    const { container } = await renderApp(url);
    const main = container.querySelector('main')!;
    expect(main.querySelector('h1')!.textContent).toBeTruthy();
    const before = amountsOf(main);
    expect(before).toMatch(/\d/);
    expect(currenciesOf(main)).not.toContain('USD');
    expect(main.querySelector('.error')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'USD' }));
    await waitFor(() => expect(callsOf(calls, route).at(-1)!.query.get('currency')).toBe('USD'));
    await pageLoaded(container);
    expect(amountsOf(main)).not.toBe(before);
    expect(currenciesOf(main)).not.toContain('CHF');
    expect(errors).not.toHaveBeenCalled();
  });

  it.each(PAGES.filter((page) => page.ranged))('$id: the range selector updates the query', async ({ url, route }) => {
    await renderApp(url);
    fireEvent.click(screen.getByRole('button', { name: /^1Y/ }));
    await waitFor(() => expect(callsOf(calls, route).at(-1)!.query.get('range')).toBe('1Y'));
    expect(screen.getByRole('button', { name: /^1Y/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it.each(PAGES.filter((page) => !page.ranged))('$id: shows no range pills (it goes by the month)', async ({ url }) => {
    await renderApp(url);
    expect(screen.queryByRole('group', { name: 'Range' })).toBeNull();
  });

  it('sends a custom range with from and to days', async () => {
    await renderApp('/investments');
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    // It starts with the days on screen; typed as days are written here, or as in the address.
    const { range } = mockResponse('investments');
    expect(field('From').value).toBe(range.from.split('-').reverse().join('.'));
    type('From', '1.1.2025');
    type('To', '2025-06-30');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => {
      expect(Object.fromEntries(callsOf(calls, 'investments').at(-1)!.query)).toMatchObject({ range: 'custom', from: '2025-01-01', to: '2025-06-30' });
    });
  });

  it('closes the custom range sheet on Apply and starts it from the days of the current view', async () => {
    await renderApp('/investments?range=custom&from=2025-01-01&to=2025-03-31');
    expect(screen.getByRole('button', { name: 'Custom' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('textbox', { name: 'From' })).toBeNull();
    // A browser focuses a clicked button, fireEvent.click does not: focus it, so the sheet knows where to return.
    const custom = screen.getByRole('button', { name: 'Custom' });
    custom.focus();
    fireEvent.click(custom);
    const sheet = screen.getByRole('dialog', { name: 'Custom range' });
    expect(field('From').value).toBe('01.01.2025');
    type('To', '30.6.2025');
    fireEvent.click(within(sheet).getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    // Focus goes back to Custom after Apply.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Custom' }));
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    expect(field('To').value).toBe('30.06.2025');
    // Cancel and Close both close the sheet and keep the range.
    type('From', '1.2.2025');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Custom range' })).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Custom' }));
    expect(field('From').value).toBe('01.01.2025');
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Custom range' })).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Custom' }));
    expect(screen.getByRole('button', { name: 'Custom' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('closes the More sheet when the window becomes wide', async () => {
    const { menu, listeners } = phoneMenuWidth();
    const { container } = await renderApp('/');
    fireEvent.click(screen.getByRole('button', { name: 'More' }));
    expect(screen.getByRole('dialog', { name: 'More' })).toBeTruthy();
    expect(container.querySelector('.app-main')!.hasAttribute('inert')).toBe(true);
    menu.matches = false;
    act(() => listeners.forEach((listener) => listener()));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.querySelector('.app-main')!.hasAttribute('inert')).toBe(false);
    // Back to phone width: the sheet stays closed.
    menu.matches = true;
    act(() => listeners.forEach((listener) => listener()));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a link to the page that is open already closes the More sheet too', async () => {
    phoneMenuWidth();
    await renderApp('/settings');
    for (const [place, name] of [['Setup', 'Settings'], ['Main', 'Overview']] as const) {
      fireEvent.click(screen.getByRole('button', { name: 'More' }));
      expect(screen.getByRole('dialog', { name: 'More' })).toBeTruthy();
      fireEvent.click(within(screen.getByRole('navigation', { name: place })).getByRole('link', { name }));
      expect(screen.queryByRole('dialog', { name: 'More' })).toBeNull();
    }
  });

  it('opens and closes the More sheet with the setup pages, the currency and log out (phones)', async () => {
    phoneMenuWidth();
    const { container } = await renderApp('/');
    // At the top of every page: load everything again, hide the amounts.
    expect(screen.getByRole('button', { name: 'Load everything again' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide amounts' }).getAttribute('aria-pressed')).toBe('false');
    const tabBar = screen.getByRole('navigation', { name: 'Main' });
    expect(within(tabBar).getAllByRole('link').map((link) => link.textContent)).toEqual(['Overview', 'Investments', 'Money', 'Plan', 'Transactions']);
    // The gear at the top, one tap as before.
    expect(within(tabBar).queryByRole('button')).toBeNull();
    const button = within(screen.getByRole('banner')).getByRole('button', { name: 'More' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    // A browser focuses a clicked button, fireEvent.click does not.
    button.focus();
    fireEvent.click(button);
    const sheet = screen.getByRole('dialog', { name: 'More' });
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(within(sheet).getAllByRole('link').map((link) => link.textContent)).toEqual(['Sources', 'Reconciliation', 'Settings', 'Taxes']);
    expect(within(within(sheet).getByRole('group', { name: 'Currency' })).getByRole('button', { name: 'USD' })).toBeTruthy();
    expect(within(sheet).getByRole('button', { name: 'Log out' })).toBeTruthy();
    // The first link takes the focus; the page behind the sheet takes none. Escape closes it and returns to More.
    expect(document.activeElement).toBe(within(sheet).getByRole('link', { name: 'Sources' }));
    expect(container.querySelector('.app-main')!.hasAttribute('inert')).toBe(true);
    fireEvent.keyDown(within(sheet).getByRole('link', { name: 'Settings' }), { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(container.querySelector('.app-main')!.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(button);
    fireEvent.click(button);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('link', { name: 'Settings' }));
    await waitFor(() => expect(container.querySelector('main h1')!.textContent).toBe('Settings'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // On phones the setup pages share a tab row.
    const tabs = screen.getByRole('navigation', { name: 'More pages' });
    expect(within(tabs).getAllByRole('link').map((link) => link.textContent)).toEqual(['Sources', 'Reconciliation', 'Settings', 'Taxes']);
  });

  it('has its pages with numbers, each one tap away, without tabs (desktop)', async () => {
    const { container } = await renderApp('/investments');
    const sidebar = screen.getByRole('navigation', { name: 'Main' });
    const links = within(sidebar).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['WealthView', 'Overview', 'Investments', 'Money', 'Plan', 'Transactions', 'Sources', 'Reconciliation', 'Settings', 'Taxes']);
    expect(within(sidebar).getByRole('link', { name: 'Investments' }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(sidebar).getByRole('link', { name: 'Money' }));
    await waitFor(() => expect(container.querySelector('main h1')!.textContent).toBe('Left over'));
    expect(screen.queryByRole('navigation', { name: /pages$/ })).toBeNull();
  });

  it.each([['/performance?range=1Y', 'investments', 'Gain'], ['/assets', 'investments', 'Gain'], ['/cashflows', 'money', 'Left over'], ['/history', 'overview', 'Net worth'], ['/activity', 'operations', 'Transactions']] as const)('leads the old address %s to its new page', async (url, route, heading) => {
    const { container } = await renderApp(url);
    await waitFor(() => expect(container.querySelector('main h1')!.textContent).toBe(heading));
    if (url.includes('range')) expect(callsOf(calls, route).at(-1)!.query.get('range')).toBe('1Y');
  });
});

it('keeps the active field in sight when the phone keyboard takes the lower part of the screen', async () => {
  phoneMenuWidth();
  await renderApp('/sources?add=onekey');
  const input = await screen.findByLabelText('Public key or address');
  const scroll = vi.spyOn(input, 'scrollIntoView');
  input.focus();
  const bounds = vi.spyOn(input, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 80, 280, 80));
  fireEvent(window, new Event('resize'));
  expect(scroll).not.toHaveBeenCalled();
  bounds.mockReturnValue(new DOMRect(20, window.innerHeight - 20, 280, 80));
  fireEvent(window, new Event('resize'));
  expect(scroll).toHaveBeenCalledWith({ block: 'center' });
});

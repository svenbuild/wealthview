import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { InvestmentRow, InvestmentsResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { COLUMNS_QUERY } from '../../components/layout/useNarrow';
import { callsOf, renderApp, stubApi } from '../../components/testing';

const mock = mockResponse('investments');
const row = (symbol: string, group: InvestmentRow['group'], value: number, gain: number | null, changes: Partial<InvestmentRow> = {}): InvestmentRow => ({ assetId: symbol, symbol, name: symbol, group, account: null, quantity: '1', value, gain, pct: null, paidIn: gain === null ? null : value - gain, unpriced: false, priceStale: false, incomplete: false, ...changes });
const data: InvestmentsResponse = {
  ...mock,
  gain: { value: -100, pct: -0.05 },
  sum: { value: 1860, before: 0, dividends: 40, fees: 0, paidIn: 2000 },
  rows: [row('BTC', 'crypto', 700, -300), row('SUI', 'crypto', 60, -40), row('Muster Fonds', 'funds', 1000, 240, { paidIn: 800 }), row('CHF', 'crypto', 100, null, { account: { id: 'k', name: 'Kraken CHF', provider: 'Kraken', sourceKind: 'kraken' } })],
  rest: 0,
  years: [{ year: '2026', gain: -160 }, { year: '2025', gain: 60 }],
  counted: [{ name: 'Kraken', kind: 'kraken', sourceId: 'a' }, { name: 'Raiffeisen', kind: 'raiffeisen', sourceId: 'b' }],
};
const views = { groups: ['crypto', 'bank', 'funds'], priceSources: {}, saved: [] };
const answer = (changes: Partial<InvestmentsResponse> = {}) => stubApi((call) => (call.name === 'views' ? views : call.name === 'boot' ? { demo: true, displayMode: 'CHF', logos: {}, views } : call.name === 'investments' ? { ...data, ...changes } : undefined));
const sum = (container: HTMLElement) => [...container.querySelectorAll('.sum > div')].map((line) => line.textContent!.replace(/^-less /, '- ').replace('i', ''));
const names = () => [...screen.getByRole('heading', { name: 'Your holdings' }).closest('section')!.querySelectorAll('.list b')].map((name) => name.textContent);

describe('investments page', () => {
  it('shows the gain, the sum that leads to it, and what counts', async () => {
    answer();
    const { container } = await renderApp('/investments');
    expect(container.querySelector('.hero-value')!.textContent).toBe('-100.00CHF');
    expect([...container.querySelectorAll('.sum dd')].map((value) => value.textContent)).toEqual(["1'860.00", '40.00', "2'000.00"]);
    expect(sum(container)).toHaveLength(3);
    fireEvent.click(screen.getByRole('button', { name: 'Includes Kraken, Raiffeisen' }));
    expect(screen.getByRole('tooltip').textContent).toBe('Includes Kraken, Raiffeisen');
  });

  it('says what it was worth at the start of a range, and that more was taken out than paid in', async () => {
    answer({ range: { ...mock.range, key: '1Y' }, sum: { value: 900, before: 1000, dividends: 0, fees: 5, paidIn: -200 } });
    const { container } = await renderApp('/investments?range=1Y');
    expect([...container.querySelectorAll('.sum dt')].map((label) => label.textContent!.replace(/i$/, ''))).toEqual(['Value today', '-less Value at the start', '+Fees, not included', '+Withdrawn']);
  });

  it('lists every investment in its group with what was paid in, sorted as asked', async () => {
    answer({ rest: -7.5 });
    await renderApp('/investments');
    expect(names()).toEqual(['Muster Fonds', 'BTC', 'Kraken CHF', 'SUI']);
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'loss' } });
    expect(names()).toEqual(['Muster Fonds', 'BTC', 'SUI', 'Kraken CHF']);
    expect(screen.getByRole('link', { name: /Muster Fonds/ }).textContent).toContain('paid in 800.00');
    expect(screen.getByRole('link', { name: /Kraken CHF/ }).getAttribute('href')).toBe('/accounts/k/CHF');
    expect(screen.getByText('Sold earlier, and cash').closest('.list-row')!.textContent).toContain('-7.50');
  });

  it('is a table on a wide screen, the kinds in the same columns as what they hold', async () => {
    const phone = window.matchMedia;
    vi.stubGlobal('matchMedia', (query: string) => ({ ...phone(query), matches: query === COLUMNS_QUERY }));
    answer({ rest: -7.5, groups: [{ group: 'crypto', pct: -0.25 }, { group: 'funds', pct: 0.3 }] });
    await renderApp('/investments');
    const table = document.querySelector('.invested')!;
    const cells = (row: Element) => [...row.children].slice(-4).map((cell) => (cell.querySelector('.num') ?? cell).textContent);
    expect([...table.querySelector('.invested-titles')!.children].map((title) => title.textContent)).toEqual(['', 'Paid in', 'Gain', 'Gain in %', 'Value']);
    // Every row has its four numbers, also when one of them is empty.
    for (const row of table.querySelectorAll('.invested-row, .group-head')) expect(row.querySelectorAll(':scope > .num')).toHaveLength(4);
    const own = data.rows.filter((row) => row.group === 'crypto');
    const add = (of: (row: (typeof own)[number]) => number | null) => own.reduce((total, row) => total + (of(row) ?? 0), 0);
    const money = (value: string | null | undefined) => Number(value!.replaceAll("'", ''));
    const [paid, gain, pct, value] = cells(within(table as HTMLElement).getByRole('button', { name: /^Crypto/ }));
    expect([money(paid), money(gain), money(value)]).toEqual([add((row) => row.paidIn), add((row) => row.gain), add((row) => row.value)]);
    expect(pct).toBe('-25.00%');
    expect(cells(screen.getByRole('link', { name: /Kraken CHF/ })).slice(0, 3)).toEqual(['', '', '']);
    expect(cells(screen.getByText('Sold earlier, and cash').parentElement!)).toEqual(['', '-7.50', '', '']);
    vi.unstubAllGlobals();
  });

  it('has no view "Bank", and shows everything when it was picked elsewhere', async () => {
    const calls = answer();
    await renderApp('/');
    fireEvent.click(within(screen.getByRole('group', { name: 'View' })).getByRole('button', { name: 'Bank' }));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Investments' }));
    await waitFor(() => expect(callsOf(calls, 'investments').length).toBeGreaterThan(0));
    const views = await waitFor(() => within(screen.getByRole('group', { name: 'View' })).getAllByRole('button'));
    expect(views.map((view) => [view.textContent, view.getAttribute('aria-pressed')])).toEqual([['All', 'true'], ['Crypto', 'false'], ['Invest', 'false']]);
  });
});

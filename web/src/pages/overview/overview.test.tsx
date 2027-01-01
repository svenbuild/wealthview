import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { OverviewResponse, SourcesResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { formatSigned, formatValue } from '../../components/format';
import { advanceUntilCalls, callsOf, mockFetch, renderApp, renderAt, stubApi } from '../../components/testing';

/** Value of a key figure by its label. */
function figure(label: string): string {
  return screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent!;
}

/** What the "i" of a key figure says. */
function explained(label: string): string {
  fireEvent.click(within(screen.getByText(label, { selector: 'dt' })).getByRole('button', { name: 'Explanation' }));
  return screen.getByRole('tooltip').textContent!;
}

/** The line of the picked range under the net worth (above it: today). */
const rangeChange = (container: HTMLElement) => container.querySelectorAll('.hero-changes .hero-change')[1]!;

/** The overview without any holding that has a value. */
const withoutHoldings = (data: OverviewResponse): OverviewResponse => ({ ...data, allocationByAsset: [], allocationBySource: [] });

describe('overview page', () => {
  it('shows the net worth on the last day of a custom range that ends in the past', async () => {
    const past = (data: OverviewResponse): OverviewResponse => ({ ...data, range: { ...data.range, key: 'custom', to: '2025-06-30' } });
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: past })));
    const { container } = renderAt('/?range=custom&from=2025-01-01&to=2025-06-30');
    expect(await screen.findByRole('heading', { name: 'Net worth on 30 Jun 2025' })).toBeTruthy();
    const worth = mockResponse('overview').chart.series.find((item) => item.key === 'netWorth')!.values;
    expect(container.querySelector('.hero-value .num')!.textContent).toBe(formatValue(worth.at(-1)!, 'money'));
  });

  it('shows the money in CHF with its code in the mixed mode', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch()));
    const { container } = renderAt('/?currency=MIXED');
    await screen.findByRole('heading', { name: 'Your holdings' });
    const data = mockResponse('overview', 'CHF', 'USD');
    const plain = (value: number) => formatValue(value, 'money', 'CHF', false, false);
    expect(container.querySelector('.hero-value')!.textContent).toBe(`${plain(data.tiles.netWorth)}CHF`);
    expect(container.querySelector('.hero-change')!.textContent).toContain(' CHF');
    expect(figure('Net invested')).toBe(`${plain(data.tiles.netInvested)} CHF`);
    expect(figure('Price gain')).toBe(`${formatSigned(data.tiles.priceGain, 'money', 'CHF', false, false)} CHF`);
  });

  it('shows net worth with the change in range and the key figures', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch()));
    const { container } = renderAt('/');
    await screen.findByRole('heading', { name: 'Your holdings' });
    const { tiles } = mockResponse('overview');
    expect(container.querySelector('.hero-value')!.textContent).toBe(`${formatValue(tiles.netWorth, 'money')}CHF`);
    // Today and the picked range, each an amount with the percent of the same change (same sign).
    const changes = [...container.querySelectorAll('.hero-changes .hero-change')].map((line) => line.textContent);
    expect(changes[0]).toBe(`Today${formatSigned(tiles.changeToday.value, 'money')}${formatSigned(tiles.changeToday.pctOfMoneyIn, 'percent')}`);
    expect(changes[1]).toBe(`All time${formatSigned(tiles.changeRange.value, 'money')}${formatSigned(tiles.changeRange.pctOfMoneyIn, 'percent')}`);
    // Every key figure is there without a tap.
    expect(figure('Price gain')).toBe(formatSigned(tiles.priceGain, 'money'));
    expect(figure('Net invested')).toBe(formatValue(tiles.netInvested, 'money'));
    expect(figure('Income')).toBe(formatSigned(tiles.income, 'money'));
    expect(figure('Fees')).toBe(formatSigned(-tiles.feesPaid, 'money'));
    expect(figure('Total gain')).toBe(`${formatSigned(tiles.totalPnl.value, 'money')}${formatSigned(tiles.totalPnl.pctOfMoneyIn, 'percent')}`);
    expect(screen.queryByText(/Net invested is below zero/)).toBeNull();
  });

  it('shows the gain on every range, the same as after picking it', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch()));
    const { container } = renderAt('/');
    await screen.findByRole('heading', { name: 'Your holdings' });
    const { ranges, tiles } = mockResponse('overview');
    expect(ranges.ALL.pctOfMoneyIn).toBe(tiles.changeRange.pctOfMoneyIn);
    const pills = [...container.querySelectorAll('.range-pills button')].map((pill) => pill.textContent);
    expect(pills).toHaveLength(8);
    expect(pills[6]).toBe(`All +${Math.round(ranges.ALL.pctOfMoneyIn! * 100)}%`);
    expect(pills[7]).toBe('');
  });

  it('switches every amount to the other currency at the big number, and back', async () => {
    const calls = stubApi();
    const { container } = await renderApp('/');
    const worth = () => container.querySelector('.hero-value')!.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Amounts in CHF. Show them in USD' }));
    await waitFor(() => expect(worth()).toBe(`${formatValue(mockResponse('overview', 'USD').tiles.netWorth, 'money', 'USD')}USD`));
    fireEvent.click(screen.getByRole('button', { name: 'Amounts in USD. Show them in CHF' }));
    await waitFor(() => expect(worth()).toBe(`${formatValue(mockResponse('overview').tiles.netWorth, 'money')}CHF`));
    await waitFor(() => expect(callsOf(calls, 'updateSettings').map((call) => call.body)).toEqual([{ displayMode: 'USD' }, { displayMode: 'CHF' }]));
  });

  it('lists every coin with its share, value and what it made in the range, and the sources', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch()));
    renderAt('/?range=1Y');
    const holdings = (await screen.findByRole('heading', { name: 'Your holdings' })).closest('section')!;
    const { allocationByAsset } = mockResponse('overview');
    const rows = () => within(holdings).getAllByRole('listitem').map((item) => item.textContent);
    expect(rows()).toHaveLength(allocationByAsset.length);
    const btc = allocationByAsset[0]!;
    expect(rows()[0]).toBe(`BTCBitcoin42.1%${formatValue(btc.value, 'money')}${formatSigned(btc.pct, 'percent')}`);
    // A coin opens in the picked range.
    expect(within(holdings).getByRole('link', { name: /^BTC/ }).getAttribute('href')).toBe('/assets/BTC?range=1Y');
    fireEvent.click(within(holdings).getByRole('button', { name: 'Sources' }));
    expect(rows().map((text) => text!.match(/^[A-Za-z ]+[\d.]+%/)![0])).toEqual(['Kraken60.0%', 'OneKey20.5%', 'Revolut X19.4%']);
  });

  it('shows the percent of a kind of asset on its line, and none for a bank', async () => {
    const row = mockResponse('overview').allocationByAsset[0]!;
    const cash = { ...row, key: 'cash:a:CHF', label: 'Privatkonto', value: 100, group: 'bank' as const, pct: null, account: { id: 'a', name: 'Privatkonto', provider: 'Raiffeisen', sourceKind: 'raiffeisen' as const } };
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: (data: OverviewResponse): OverviewResponse => ({ ...data, allocationByAsset: [row, cash], groups: [{ group: 'crypto', pct: -0.125 }] }) })));
    renderAt('/');
    const head = async (name: RegExp) => (await screen.findByRole('button', { name: new RegExp(`${name.source}.*\\d`) })).textContent;
    expect(await head(/^Crypto/)).toMatch(/-12\.50\s?%$/);
    expect(await head(/^Bank/)).toMatch(/100\.00$/);
    expect(screen.getByRole('link', { name: /^Privatkonto/ }).textContent).toMatch(/100\.00$/);
  });

  it('names what the filter hides, with a link to it', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: (data: OverviewResponse) => ({ ...data, hidden: ['Kraken', 'DOT'] }) })));
    renderAt('/');
    const note = await screen.findByText(/Without Kraken, DOT/);
    expect(within(note).getByRole('link', { name: 'filter' }).getAttribute('href')).toBe('/settings#filter');
  });

  it('draws no chart from a single day', async () => {
    const oneDay = (data: OverviewResponse) => ({ ...data, chart: { days: data.chart.days.slice(-1), series: data.chart.series.map((item) => ({ ...item, values: item.values.slice(-1) })) } });
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: oneDay })));
    const { container } = renderAt('/');
    expect(await screen.findByText('The chart appears once there are two days of history.')).toBeTruthy();
    expect(container.querySelector('.hero canvas')).toBeNull();
    expect(container.querySelector('.hero-value')!.textContent).toMatch(/CHF$/);
  });

  it('shows one card that leads to the first source while there is no source', async () => {
    const noSources = (data: SourcesResponse): SourcesResponse => ({ ...data, sources: [] });
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: withoutHoldings, sources: noSources })));
    const { container } = renderAt('/');
    const add = await screen.findByRole('link', { name: 'Start' });
    expect(add.getAttribute('href')).toBe('/sources');
    expect(screen.getByRole('heading', { name: 'Welcome to WealthView' })).toBeTruthy();
    expect(screen.queryByText('Net worth')).toBeNull();
    expect(container.querySelector('.hero')).toBeNull();
  });

  it('keeps the normal page when a source exists but nothing is held (all withdrawn or unpriced)', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: withoutHoldings })));
    const { container } = renderAt('/');
    await screen.findByRole('heading', { name: 'Your holdings' });
    expect(screen.queryByText('Welcome to WealthView')).toBeNull();
    expect(container.querySelector('.hero-value')).not.toBeNull();
    expect(screen.getByText('Nothing to show yet')).toBeTruthy();
  });

  it('shows a money-weighted percent next to the change only when it agrees in sign', async () => {
    const weighted = (pct: number, totalPct: number) => (data: OverviewResponse) => ({
      ...data,
      tiles: { ...data.tiles, changeRange: { ...data.tiles.changeRange, pctOfMoneyIn: pct }, totalPnl: { ...data.tiles.totalPnl, pctOfMoneyIn: totalPct } },
    });
    const { tiles } = mockResponse('overview');
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: weighted(0.42, 0.67) })));
    const { container } = renderAt('/');
    await screen.findByRole('heading', { name: 'Your holdings' });
    expect(rangeChange(container).textContent).toContain(formatSigned(0.42, 'percent'));
    expect(figure('Total gain')).toBe(`${formatSigned(tiles.totalPnl.value, 'money')}${formatSigned(0.67, 'percent')}`);
    cleanup();

    // A gain with a negative percent (deposits before a fall) would read as a contradiction: the percent is left out.
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: weighted(-0.1, -0.2) })));
    const second = renderAt('/');
    await screen.findByRole('heading', { name: 'Your holdings' });
    // The numbers of the last visit show first, until the fresh answer is there.
    await waitFor(() => expect(rangeChange(second.container).textContent).not.toContain('%'));
    expect(figure('Total gain')).toBe(formatSigned(tiles.totalPnl.value, 'money'));
  });

  it('explains a net invested below zero in a calm line', async () => {
    const below = (data: OverviewResponse) => ({ ...data, tiles: { ...data.tiles, netInvested: -2500 } });
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: below })));
    renderAt('/');
    await screen.findByRole('heading', { name: 'Your holdings' });
    expect(figure('Net invested')).toBe(formatValue(-2500, 'money'));
    expect(explained('Net invested')).toContain(`${formatValue(2500, 'money')} CHF more was withdrawn than paid in`);
  });

  it('shows warnings, including incomplete history and stale prices, with links', async () => {
    const warn = (data: OverviewResponse) => {
      data.warnings.push({ kind: 'incomplete_history', message: 'Kraken: the history is not complete, P/L may be incomplete.', ref: null });
      data.warnings.push({ kind: 'stale_price', message: 'DOT: the newest price is from 2026-11-16.', ref: 'DOT' });
      return data;
    };
    vi.stubGlobal('fetch', vi.fn(mockFetch({ overview: warn })));
    renderAt('/');
    const strip = await screen.findByRole('status');
    // The failed sync is the severe one: it stands in the line, with the button that fixes it.
    const line = within(strip).getByRole('button', { name: /Revolut X could not sync/ });
    expect(line.textContent).toBe('Revolut X could not sync+4');
    expect(line.parentElement!.className).toContain('severe');
    expect(within(strip).getByRole('button', { name: 'Retry' })).toBeTruthy();
    fireEvent.click(line);
    const link = (name: RegExp) => within(strip).getByRole('link', { name });
    expect(link(/An account's history is incomplete/).getAttribute('href')).toBe('/sources');
    expect(link(/An account's history is incomplete/).textContent).toContain('Kraken: the history is not complete, P/L may be incomplete.');
    expect(link(/The price of DOT is outdated/).getAttribute('href')).toBe('/investments');
    expect(link(/A balance differs from the source/).getAttribute('href')).toBe('/reconciliation');
    expect(link(/1 transfer needs your review/).getAttribute('href')).toBe('/transactions');
  });

  it('loads its numbers again once a running sync ends', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const { sources } = mockResponse('sources');
      let answers = 0;
      const calls = stubApi((call) => {
        // The net worth is another one from the end of the sync on.
        if (call.name === 'overview') {
          const answer = mockResponse('overview');
          return answers < 3 ? answer : { ...answer, tiles: { ...answer.tiles, netWorth: 987_654.32 } };
        }
        if (call.name !== 'sources') return undefined;
        answers += 1;
        return { sources: sources.map((source, index) => (index === 0 && answers < 3 ? { ...source, status: 'syncing' } : source)) };
      });
      await renderApp('/');
      await advanceUntilCalls(calls, 'sources', 3);
      await waitFor(() => expect(document.querySelector('.hero-head')!.textContent).toContain(formatValue(987_654.32, 'money')));
      expect(callsOf(calls, 'overview')).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

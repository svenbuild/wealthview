import { screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AssetDetailResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { formatSigned, formatValue } from '../../components/format';
import { chartsDrawn, mockFetch, renderAt, scrubbedText } from '../../components/testing';

describe('asset detail page', () => {
  const line = (label: string) => screen.getByText(label, { selector: '.sum dt' }).nextElementSibling!.textContent;
  const figure = (label: string) => screen.getByText(label, { selector: '.figure dt' }).nextElementSibling!.textContent;

  it('shows the gain with the sum behind it, the price with its trades, and leads to the bookings', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch()));
    const { container } = renderAt('/assets/BTC');
    await screen.findByRole('heading', { name: 'Bitcoin' });
    // The trade counts are the legend of the chart's readout while nothing is hovered.
    const readout = container.querySelector('.chart-readout') as HTMLElement;
    expect(readout.textContent).toContain('71 buys');
    expect(readout.textContent).toContain('1 sell');
    const { asset } = mockResponse('assetDetail');
    expect(container.querySelector('.hero-value')!.textContent).toBe(`${formatSigned(asset.gain.value, 'money')}CHF`);
    // Value less paid in is the gain; staking is in the value.
    expect([line('Value today'), line('Paid in')]).toEqual([asset.value, asset.value! - asset.gain.value!].map((value) => formatValue(value, 'money')));
    expect(figure('Holdings')).toBe('0.60404698');
    expect(screen.getByRole('link', { name: 'All BTC entries' }).getAttribute('href')).toBe('/transactions?asset=BTC');
    await chartsDrawn(container, 1);
  });

  it('shows the price, the average buy price and the chart in USD and the gain in CHF in the mixed mode', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch()));
    const { container } = renderAt('/assets/BTC?currency=MIXED');
    await screen.findByRole('heading', { name: 'Bitcoin' });
    const data = mockResponse('assetDetail', 'CHF', 'USD');
    const inUsd = mockResponse('assetDetail', 'USD');
    const { asset } = data;
    const plain = (value: number | null, currency: 'CHF' | 'USD') => formatValue(value, 'money', currency, false, false);
    expect(container.querySelector('.hero-value')!.textContent).toBe(`${formatSigned(asset.gain.value, 'money', 'CHF', false, false)}CHF`);
    expect(line('Value today')).toBe(`${plain(asset.value, 'CHF')} CHF`);
    expect(figure('Price')).toBe(`${plain(asset.price, 'USD')} USD ${formatSigned(inUsd.asset.change24h, 'percent')} USD`);
    expect(figure('Average buy price')).toBe(`${plain(inUsd.asset.avgBuyPrice, 'USD')} USD`);
    // Scrubbing reads the price line, the average buy price and the trades in USD.
    const scrubbed = await scrubbedText(container);
    const [price, avgBuy] = data.priceChart.series;
    expect(scrubbed).toContain(`${plain(price!.values.at(-1)!, 'USD')} USD`);
    expect(scrubbed).toContain(`${plain(avgBuy!.values.at(-1)!, 'USD')} USD`);
    expect(scrubbed).toMatch(/about [\d']+\.\d{2} USD/);
  });

  it('shows a fund with its purchases, savings plan and dividends, and no 24h', async () => {
    const asFund = (data: AssetDetailResponse): AssetDetailResponse => ({
      ...data,
      asset: { ...data.asset, symbol: 'Muster Fonds', name: 'Muster Fonds', kind: 'fund', value: 1200, gain: { value: 240, pct: 0.24 }, income: 40, fees: 0, priceDay: '2026-11-19', changeDay: '2026-11-19' },
      incomePerYear: [{ year: '2026', value: 40 }],
      fund: {
        isin: 'CH0012345672',
        savingsPlan: { amount: '70', currency: 'EUR', dayOfMonth: 7, next: '2026-12-07' },
        purchases: [
          { time: '2026-11-07T16:00:00.000Z', accountName: 'Depot', quantity: '2', paid: 63, heldBefore: false },
          { time: '2026-01-01T12:00:00.000Z', accountName: 'Depot', quantity: '10', paid: 300, heldBefore: true },
        ],
      },
    });
    vi.stubGlobal('fetch', vi.fn(mockFetch({ assetDetail: asFund })));
    const { container } = renderAt('/assets/ISIN%3ACH0012345672');
    await screen.findByRole('heading', { name: 'Muster Fonds' });
    expect(container.querySelector('.asset-head')!.textContent).toContain('CH0012345672');
    expect(container.textContent).not.toContain('24h');
    expect([line('Value today'), line('Dividends'), line('Paid in')]).toEqual(["1'200.00", '40.00', "1'000.00"]);
    expect([figure('Savings plan'), figure('Next purchase')]).toEqual(['70.00 EUR', '7 Dec 2026']);
    expect(screen.getByText('Price of 19 Nov', { selector: 'dt' })).toBeTruthy();
    const purchases = [...screen.getByRole('heading', { name: 'Purchases' }).closest('section')!.querySelectorAll('.list-row')].map((row) => row.textContent);
    expect(purchases).toEqual(['Bought 2Depot, 7 Nov 202663.0031.50 / unit', 'Already held 10Depot, 1 Jan 2026300.0030.00 / unit']);
  });

  it('shows a currency with its accounts, without price, purchases or sales', async () => {
    const asMoney = (data: AssetDetailResponse): AssetDetailResponse => ({ ...data, asset: { ...data.asset, assetId: 'CHF', symbol: 'CHF', name: 'Swiss franc', kind: 'fiat' }, markers: [], previous: null, next: null });
    vi.stubGlobal('fetch', vi.fn(mockFetch({ assetDetail: asMoney })));
    const { container } = renderAt('/assets/CHF');
    await screen.findByRole('heading', { name: 'Swiss franc' });
    expect(container.textContent).not.toMatch(/buy price|buys|sells|Sold|Exchange rate|24h/);
    const [first] = mockResponse('assetDetail').holdingsByAccount;
    expect(screen.getByRole('link', { name: first!.accountName }).getAttribute('href')).toBe(`/accounts/${first!.accountId}/CHF`);
  });

  it('marks a stale price and incomplete history', async () => {
    const flag = (data: AssetDetailResponse) => {
      data.asset.priceStale = true;
      data.asset.incomplete = true;
      return data;
    };
    vi.stubGlobal('fetch', vi.fn(mockFetch({ assetDetail: flag })));
    renderAt('/assets/BTC');
    const heading = await screen.findByRole('heading', { name: 'Bitcoin' });
    const header = heading.closest('header')!;
    expect(within(header).getByText('incomplete')).toBeTruthy();
    const price = screen.getByText(/^Price/, { selector: '.figure dt' }).closest('.figure') as HTMLElement;
    expect(within(price).getByText('stale')).toBeTruthy();
  });
});

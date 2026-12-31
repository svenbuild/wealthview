import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AccountDetailResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { formatValue } from '../../components/format';
import { callsOf, chartsDrawn, mockFetch, renderApp, renderAt, stubApi } from '../../components/testing';

const { id } = mockResponse('assets').rows.find((row) => row.account?.name === 'Kraken CHF')!.account!;
const URL_OF = `/accounts/${id}/CHF`;

afterEach(() => vi.unstubAllGlobals());

describe('account page', () => {
  it('shows the balance, what came in and went out, and the bookings below', async () => {
    const calls = stubApi();
    const { container } = await renderApp(URL_OF);
    const data = mockResponse('accountDetail');
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Kraken CHF');
    expect(container.querySelector('.hero-value')!.textContent).toBe(`${formatValue(data.value, 'money')}CHF`);
    const figure = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling!.textContent;
    expect([figure('In'), figure('Out'), figure('Reconciliation')]).toEqual([formatValue(data.inflow, 'money'), formatValue(data.outflow, 'money'), 'Matches']);
    // Nothing to say, nothing shown.
    expect(screen.queryByText('Interest', { selector: 'dt' })).toBeNull();
    await chartsDrawn(container, 2);
    await waitFor(() => expect(container.querySelectorAll('.entries .list-row').length).toBeGreaterThan(0));
    const { query } = callsOf(calls, 'operations').at(-1)!;
    expect([query.get('account'), query.get('asset')]).toEqual([id, 'CHF']);
  });

  it('searches the bookings and opens one where it is', async () => {
    const calls = stubApi();
    const { container } = await renderApp(URL_OF);
    const search = screen.getByLabelText('Search the bookings');
    fireEvent.change(search, { target: { value: 'Muster' } });
    fireEvent.keyDown(search, { key: 'Enter' });
    await waitFor(() => expect(callsOf(calls, 'operations').at(-1)!.query.get('q')).toBe('Muster'));
    await waitFor(() => expect(container.querySelector('.entries .list-row')).toBeTruthy());
    fireEvent.click(container.querySelector('.entries .list-row')!);
    expect(within(await screen.findByRole('dialog')).getByText('Override')).toBeTruthy();
  });

  it('says how much is missing when the balance is another one', async () => {
    const off = (data: AccountDetailResponse) => ({ ...data, reconciliation: { ...data.reconciliation!, status: 'drift', difference: '-12.3' } });
    vi.stubGlobal('fetch', vi.fn(mockFetch({ accountDetail: off })));
    renderAt(URL_OF);
    const link = await screen.findByRole('link', { name: '-12.30 CHF off' });
    expect(link.getAttribute('href')).toBe('/reconciliation');
  });
});

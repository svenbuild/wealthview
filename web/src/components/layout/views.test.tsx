import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { AllocationRow, OverviewResponse, SavedView, SaveViewRequest, TransactionRow, ViewItem, ViewsResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { formatSigned, formatValue } from '../format';
import { callsOf, enabledButton, renderApp, stubApi, type ApiCall } from '../testing';

const GROUPS: ViewsResponse['groups'] = ['crypto', 'bank', 'funds'];
const worth = mockResponse('overview').tiles.netWorth;

/** A server that knows views: the overview without what the request leaves out, and the saved ones. */
function viewServer(saved: SavedView[] = [], answer: (call: ApiCall) => unknown = () => undefined) {
  let views = saved;
  return stubApi((call) => {
    const own = answer(call);
    if (own !== undefined) return own;
    const answerViews = (): ViewsResponse => ({ groups: GROUPS, priceSources: { crypto: ['CoinGecko'], funds: ['Yahoo Finance'] }, saved: views });
    if (call.name === 'boot') return { demo: true, displayMode: 'CHF', logos: {}, views: answerViews() };
    if (call.name === 'views') return answerViews();
    if (call.name === 'saveView') {
      views = [...views, { id: 'new', ...(call.body as SaveViewRequest) }];
      return answerViews();
    }
    if (call.name === 'renameView') {
      views = views.map((view) => ({ ...view, ...(call.body as { name: string }) }));
      return answerViews();
    }
    if (call.name === 'deleteView') {
      views = [];
      return answerViews();
    }
    if (call.name !== 'overview') return undefined;
    const group = call.query.get('group') as SavedView['group'];
    const without = JSON.parse(call.query.get('without') ?? '[]') as ViewItem[];
    if (!group && without.length === 0) return undefined;
    const all = mockResponse('overview');
    const rows = all.allocationByAsset.filter((row) => !without.includes(`asset:${row.key}`));
    const netWorth = rows.reduce((sum, row) => sum + row.value, 0);
    const view = { group, without: without.map((key) => ({ key, label: key.slice(key.indexOf(':') + 1) })) };
    return { ...all, tiles: { ...all.tiles, netWorth }, allocationByAsset: rows, view } satisfies OverviewResponse;
  });
}

const bar = () => screen.getByRole('group', { name: 'View' });
const pills = () => within(bar()).getAllByRole('button').map((pill) => pill.textContent);
const active = () => bar().querySelector('[aria-pressed="true"]')!.textContent;
const pill = (name: string | RegExp) => within(bar()).getByRole('button', { name });
const heading = () => document.querySelector('main h1')!.textContent;
const shownWorth = () => document.querySelector('.hero-value .num')!.textContent;
const list = () => screen.getByRole('heading', { name: 'Your holdings' }).closest('section')!;
const lastQuery = (calls: ApiCall[], name: ApiCall['name']) => callsOf(calls, name).at(-1)!.query;
const withoutBtc: SavedView = { id: 'v1', name: 'My coins', group: null, without: ['asset:BTC'] };

describe('views', () => {
  it('shows the transfer of an entry also in a view that leaves its other side out', async () => {
    const row = { ...mockResponse('transactions').rows[0]!, entryId: 'OUT', groupId: 'g', amount: '-1', override: null };
    const rows: Record<string, TransactionRow> = {
      view: { ...row, kind: 'withdrawal', originalKind: 'withdrawal', transfer: null },
      all: { ...row, kind: 'transfer_out', originalKind: 'withdrawal', transfer: { otherEntryIds: ['IN'], state: 'auto' } },
    };
    viewServer([withoutBtc], (call) =>
      call.name === 'transactions'
        ? { currency: 'CHF', total: 1, offset: 0, rows: [rows[call.query.has('without') ? 'view' : 'all']!] }
        : call.name === 'operations'
          ? { currency: 'CHF', total: 1, offset: 0, kinds: ['withdrawal'], operations: [{ time: row.time, rows: [rows[call.query.has('without') ? 'view' : 'all']!] }] }
          : undefined,
    );
    await renderApp('/transactions');
    fireEvent.click(pill('My coins'));
    fireEvent.click(await screen.findByRole('button', { name: /^Open Withdrawal/ }));
    expect(await screen.findByRole('button', { name: 'Not a transfer' })).toBeTruthy();
  });

  it('opens with everything; one tap shows a group, and its name stands above its number', async () => {
    const calls = viewServer();
    await renderApp('/');
    expect(pills()).toEqual(['All', 'Crypto', 'Bank', 'Invest']);
    expect([active(), heading()]).toEqual(['All', 'Net worth']);
    expect(lastQuery(calls, 'overview').has('group')).toBe(false);
    fireEvent.click(pill('Bank'));
    // Until the answer is there, the number of before keeps its name.
    expect([active(), heading(), shownWorth()]).toEqual(['Bank', 'Net worth', formatValue(worth, 'money')]);
    await waitFor(() => expect(heading()).toBe('Bank'));
    expect(lastQuery(calls, 'overview').get('group')).toBe('bank');
  });

  it('names who the prices of the view come from, and nobody where there are none', async () => {
    viewServer();
    await renderApp('/');
    const footer = () => document.querySelector('.app-footer')?.textContent;
    expect(footer()).toBe('Prices by CoinGecko, Yahoo Finance');
    fireEvent.click(pill('Invest'));
    expect(footer()).toBe('Prices by Yahoo Finance');
    fireEvent.click(pill('Bank'));
    expect(footer()).toBeUndefined();
  });

  it('keeps the view on Investments and Transactions, and leaves Money and the taxes alone', async () => {
    const calls = viewServer([withoutBtc]);
    await renderApp('/');
    fireEvent.click(pill('My coins'));
    await waitFor(() => expect(heading()).toBe('My coins'));
    for (const [link, route] of [['Investments', 'investments'], ['Transactions', 'operations']] as const) {
      fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: link }));
      await waitFor(() => expect(callsOf(calls, route).length).toBeGreaterThan(0));
      await waitFor(() => expect(lastQuery(calls, route).get('without')).toBe('["asset:BTC"]'));
      expect(active()).toBe('My coins');
    }
    expect(screen.getByRole('link', { name: 'Export CSV' }).getAttribute('href')).toContain(encodeURIComponent('asset:BTC'));
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Money' }));
    await waitFor(() => expect(callsOf(calls, 'money')).toHaveLength(1));
    expect(screen.queryByRole('group', { name: 'View' })).toBeNull();
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name: 'Taxes' }));
    await waitFor(() => expect(callsOf(calls, 'taxStatus')).toHaveLength(1));
    expect(screen.queryByRole('group', { name: 'View' })).toBeNull();
    expect([...callsOf(calls, 'taxStatus')[0]!.query]).toEqual([]);
  });

  it('takes a coin out with a check mark, and the number above follows', async () => {
    viewServer();
    await renderApp('/');
    expect(within(list()).queryByRole('checkbox')).toBeNull();
    fireEvent.click(within(list()).getByRole('button', { name: 'Filter' }));
    const btc = () => within(list()).getByRole<HTMLInputElement>('checkbox', { name: 'BTC' });
    const rows = () => within(list()).getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'));
    const before = rows();
    fireEvent.click(btc());
    await waitFor(() => expect(heading()).toBe('Without BTC'));
    const value = mockResponse('overview').allocationByAsset[0]!.value;
    await waitFor(() => expect(shownWorth()).toBe(formatValue(worth - value, 'money')));
    // It stays in its place, with its value, to be taken in again.
    expect(rows()).toEqual(before);
    expect(btc().checked).toBe(false);
    expect(btc().closest('li')!.textContent).toContain(formatValue(value, 'money'));
    expect(pills().at(-1)).toBe('Without BTCSave');
    fireEvent.click(btc());
    await waitFor(() => expect(heading()).toBe('Net worth'));
    expect(pills()).toHaveLength(4);
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(within(list()).queryByRole('checkbox')).toBeNull();
  });

  it('lists every account in the group of the bank, which opens its view, and leaves them out one by one', async () => {
    const base = mockResponse('overview');
    const account = (id: string, name: string, value: number) => ({ ...base.allocationByAsset[0]!, key: `cash:${id}:CHF`, label: name, name: 'Raiffeisen', value, pct: null, group: 'bank' as const, account: { id, name, provider: 'Raiffeisen', sourceKind: 'raiffeisen' as const } });
    const accounts = [account('a1', 'Privatkonto', 600), account('a2', 'Sparkonto', 300)];
    const calls = stubApi((call) => {
      if (call.name === 'views') return { groups: ['crypto', 'bank'], priceSources: {}, saved: [] };
      if (call.name !== 'overview') return undefined;
      return call.query.get('group') === 'bank' ? { ...base, view: { group: 'bank', without: [] }, allocationByAsset: accounts } : { ...base, allocationByAsset: [...accounts, ...base.allocationByAsset] };
    });
    await renderApp('/');
    expect(within(list()).getByRole('link', { name: /^Sparkonto/ }).getAttribute('href')).toBe('/accounts/a2/CHF');
    fireEvent.click(within(list()).getByRole('button', { name: 'Filter' }));
    fireEvent.click(within(list()).getByRole('checkbox', { name: 'Sparkonto' }));
    await waitFor(() => expect(lastQuery(calls, 'overview').get('without')).toBe('["cash:a2:CHF"]'));
    fireEvent.click(within(list()).getByRole('checkbox', { name: 'Sparkonto' }));
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    fireEvent.click(within(list()).getByRole('button', { name: /^Bank/ }));
    await waitFor(() => expect(lastQuery(calls, 'overview').get('group')).toBe('bank'));
  });

  it('keeps the check marks right for a currency and a sold coin that a view saved before leaves out', async () => {
    const base = mockResponse('overview');
    const cash = base.allocationByAsset.find((row) => row.account)!;
    const currency = cash.key.slice(cash.key.lastIndexOf(':') + 1);
    const old: SavedView = { id: 'old', name: 'Old', group: null, without: [`asset:${currency}`, 'asset:SOLD'] };
    const calls = viewServer([old], (call) => {
      if (call.name !== 'overview' || !call.query.get('without')) return undefined;
      const without = (JSON.parse(call.query.get('without')!) as ViewItem[]).map((key) => ({ key, label: key.slice(key.indexOf(':') + 1) }));
      return { ...base, view: { group: null, without } };
    });
    await renderApp('/');
    fireEvent.click(pill('Old'));
    fireEvent.click(await within(list()).findByRole('button', { name: 'Filter' }));
    const box = (name: string) => within(list()).getByRole<HTMLInputElement>('checkbox', { name });
    await waitFor(() => expect(box(cash.label).checked).toBe(false));
    fireEvent.click(box('SOLD'));
    await waitFor(() => expect(JSON.parse(lastQuery(calls, 'overview').get('without')!)).toEqual([`asset:${currency}`]));
    fireEvent.click(box(cash.label));
    await waitFor(() => expect(JSON.parse(lastQuery(calls, 'overview').get('without') ?? '[]')).not.toContain(`asset:${currency}`));
  });

  it('takes a source out', async () => {
    const calls = viewServer();
    await renderApp('/');
    fireEvent.click(within(list()).getByRole('button', { name: 'Filter' }));
    fireEvent.click(within(list()).getByRole('button', { name: 'Sources' }));
    fireEvent.click(within(list()).getByRole('checkbox', { name: 'Kraken' }));
    const { key } = mockResponse('overview').allocationBySource.find((row) => row.label === 'Kraken')!;
    await waitFor(() => expect(lastQuery(calls, 'overview').get('without')).toBe(JSON.stringify([`source:${key}`])));
    expect(pills().at(-1)).toBe('Without KrakenSave');
  });

  it('counts nothing for a coin that lies in a source taken out, and keeps its check mark', async () => {
    const kraken = mockResponse('overview').allocationBySource.find((row) => row.label === 'Kraken')!.key;
    viewServer([], (call) => {
      if (call.name !== 'overview' || !call.query.has('without')) return undefined;
      const all = mockResponse('overview');
      return { ...all, allocationByAsset: all.allocationByAsset.filter((row) => row.key !== 'SOL'), view: { group: null, without: [{ key: `source:${kraken}`, label: 'Kraken' }] } };
    });
    await renderApp('/');
    fireEvent.click(within(list()).getByRole('button', { name: 'Filter' }));
    fireEvent.click(within(list()).getByRole('button', { name: 'Sources' }));
    fireEvent.click(within(list()).getByRole('checkbox', { name: 'Kraken' }));
    await waitFor(() => expect(heading()).toBe('Without Kraken'));
    fireEvent.click(within(list()).getByRole('button', { name: 'Assets' }));
    const sol = within(list()).getByRole<HTMLInputElement>('checkbox', { name: 'SOL' });
    expect(sol.checked).toBe(true);
    expect(sol.closest('li')!.querySelector('.coin-end')!.textContent).toBe('0.00');
  });

  it('saves a selection under the suggested name, renames and deletes it', async () => {
    const calls = viewServer();
    await renderApp('/');
    fireEvent.click(within(list()).getByRole('button', { name: 'Filter' }));
    fireEvent.click(within(list()).getByRole('checkbox', { name: 'ETH' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Save view' }));
    expect(screen.getByLabelText<HTMLInputElement>('Name').value).toBe('Without ETH');
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(callsOf(calls, 'saveView')[0]!.body).toEqual({ name: 'Without ETH', group: null, without: ['asset:ETH'] });
    // Saved, the picking is over.
    expect(within(list()).queryByRole('checkbox')).toBeNull();
    fireEvent.click(pill('Without ETH: rename or delete'));
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'No Ether' } });
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(active()).toBe('No Ether'));
    await waitFor(() => expect(heading()).toBe('No Ether'));
    fireEvent.click(pill('No Ether: rename or delete'));
    fireEvent.click(await enabledButton('Delete view'));
    fireEvent.click(await enabledButton('Delete permanently'));
    await waitFor(() => expect(active()).toBe('All'));
    expect(callsOf(calls, 'deleteView')[0]!.path).toBe('/api/views/new');
    expect(pills()).toHaveLength(4);
  });

  it('shows everything again after a long break, not after a short one', async () => {
    viewServer();
    await renderApp('/');
    fireEvent.click(pill('Invest'));
    const now = vi.spyOn(Date, 'now');
    const away = (minutes: number) =>
      act(() => {
        const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
        document.dispatchEvent(new Event('visibilitychange'));
        now.mockReturnValue(Date.now() + minutes * 60_000);
        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
      });
    away(5);
    expect(active()).toBe('Invest');
    away(11);
    expect(active()).toBe('All');
    vi.restoreAllMocks();
  });

  it('names a coin that the picked view leaves out', async () => {
    viewServer([withoutBtc]);
    await renderApp('/assets/BTC');
    expect(screen.queryByText(/not in this view/)).toBeNull();
    fireEvent.click(pill('My coins'));
    expect(await screen.findByText('BTC is not part of the current view. These numbers show all of it.')).toBeTruthy();
  });
});

describe('order of the coins', () => {
  it('sorts by the gain of today or of the range, shows it, and remembers the choice', async () => {
    viewServer();
    const { unmount } = await renderApp('/');
    const names = () => within(list()).getAllByRole('listitem').map((row) => row.querySelector('b')!.textContent);
    const by = (value: (row: AllocationRow) => number) => [...mockResponse('overview').allocationByAsset].sort((a, b) => value(b) - value(a));
    const order = () => within(list()).getByRole<HTMLSelectElement>('combobox', { name: 'Sort assets by' });
    expect(names()).toEqual(by((row) => row.value).map((row) => row.label));
    fireEvent.change(order(), { target: { value: 'today' } });
    expect(names()).toEqual(by((row) => row.gainToday).map((row) => row.label));
    expect(within(list()).getAllByRole('listitem')[0]!.textContent).toContain(formatSigned(by((row) => row.gainToday)[0]!.gainToday, 'money'));
    fireEvent.change(order(), { target: { value: 'gain' } });
    expect(names()).toEqual(by((row) => row.gain).map((row) => row.label));
    unmount();
    await renderApp('/');
    expect(order().value).toBe('gain');
    fireEvent.change(order(), { target: { value: 'value' } });
  });
});

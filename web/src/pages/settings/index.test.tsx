import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { mockResponse } from '../../api/mock/index';
import { callsOf, renderApp, stubApi } from '../../components/testing';
import { COINGECKO_ID } from '@wealthview/shared';

const settings = mockResponse('settings');
const moon = settings.assets.find((asset) => asset.unpriced)!;
const [kraken] = settings.sources;
/** The price sources group (the warnings link to #prices). */
const pricesGroup = () => screen.getByRole('heading', { name: 'Price sources' }).closest('section')!;
/** The row of a coin in the price sources group. */
const assetRow = (symbol: string) => pricesGroup().querySelector<HTMLElement>(`.asset-setting[data-asset="${symbol}"]`)!;

describe('settings page', () => {
  it('lists unpriced assets first and maps one to a CoinGecko id', async () => {
    const calls = stubApi();
    await renderApp('/settings');
    expect(pricesGroup().id).toBe('prices');
    expect(pricesGroup().querySelector('.asset-setting')!.getAttribute('data-asset')).toBe('MOON');
    expect(within(assetRow('MOON')).getByText('Unpriced')).toBeTruthy();
    expect(within(pricesGroup()).getByText(/1 asset has no price/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Map price of MOON' }));
    const input = screen.getByLabelText('CoinGecko id of MOON');
    fireEvent.change(input, { target: { value: 'Moon Token' } });
    fireEvent.click(within(assetRow('MOON')).getByRole('button', { name: 'Save' }));
    expect(screen.getByText(/Use the ID from the CoinGecko page address/)).toBeTruthy();
    expect(callsOf(calls, 'updateAssetSettings')).toHaveLength(0);

    fireEvent.change(input, { target: { value: ' Moon-Token ' } });
    fireEvent.click(within(assetRow('MOON')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(callsOf(calls, 'updateAssetSettings')).toHaveLength(1));
    const [save] = callsOf(calls, 'updateAssetSettings');
    expect(save!.path).toBe(`/api/settings/assets/${encodeURIComponent(moon.assetId)}`);
    expect(save!.body).toEqual({ coingeckoId: 'moon-token' });
    // The answer replaces the row: priced now, by the user's mapping.
    await waitFor(() => expect(assetRow('MOON').textContent).toContain('Manual: CoinGecko moon-token'));
    expect(within(assetRow('MOON')).queryByText('Unpriced')).toBeNull();
    expect(screen.queryByText(/has no price/)).toBeNull();
  });

  it('shows where each price comes from, and why an asset has none', async () => {
    const note = 'Kraken MOONUSD left out: no trade in the last 30 days.';
    const withOrigins = (data: typeof settings) => ({
      ...data,
      assets: data.assets.map((row) =>
        row.symbol === 'MOON' ? { ...row, priceNote: note } : row.symbol === 'BTC' ? { ...row, priceOrigin: 'manual' as const, coingeckoId: 'bitcoin', priceSources: ['CoinGecko bitcoin', 'Binance BTCUSDT'] } : row,
      ),
    });
    stubApi((call) => (call.name === 'settings' ? withOrigins(settings) : undefined));
    await renderApp('/settings');
    expect(assetRow('MOON').textContent).toContain('No price source found');
    expect(within(assetRow('MOON')).getByText(note).className).toContain('sub-warning');
    expect(assetRow('BTC').textContent).toContain('Manual: CoinGecko bitcoin, Binance BTCUSDT');
    expect(assetRow('ETH').textContent).toContain('Automatic: Binance ETHUSDT');
  });

  it('shows a saved mapping whose price is still being fetched', async () => {
    stubApi((call) => (call.name === 'updateAssetSettings' ? { ...moon, coingeckoId: 'moon-token', unpriced: true, priceOrigin: 'manual', priceSources: ['CoinGecko moon-token'] } : undefined));
    await renderApp('/settings');
    fireEvent.click(screen.getByRole('button', { name: 'Map price of MOON' }));
    fireEvent.change(screen.getByLabelText('CoinGecko id of MOON'), { target: { value: 'moon-token' } });
    fireEvent.click(within(assetRow('MOON')).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(assetRow('MOON').textContent).toContain('moon-token'));
    expect(assetRow('MOON').textContent).toContain('No price yet');
    expect(screen.getByRole('button', { name: 'Change price of MOON' })).toBeTruthy();
  });

  it('hides an asset and undoes the tick when the save fails', async () => {
    let fail = false;
    const calls = stubApi((call) => (call.name === 'updateAssetSettings' && fail ? Response.json({ error: 'x', message: 'Database busy' }, { status: 500 }) : undefined));
    await renderApp('/settings');
    const hide = screen.getByLabelText('Hide ETH') as HTMLInputElement;
    fireEvent.click(hide);
    await waitFor(() => expect(callsOf(calls, 'updateAssetSettings').map((call) => call.body)).toEqual([{ hidden: true }]));
    expect(callsOf(calls, 'updateAssetSettings')[0]!.path).toBe('/api/settings/assets/ETH');
    await waitFor(() => expect(hide.checked).toBe(true));
    // The tick shows at once; the box stays disabled until the save has finished.
    await waitFor(() => expect(hide.disabled).toBe(false));

    fail = true;
    fireEvent.click(hide);
    expect(await screen.findByText('Database busy')).toBeTruthy();
    expect(hide.checked).toBe(true);
  });

  it('changes the sync interval and the automatic sync of a source', async () => {
    const calls = stubApi();
    await renderApp('/settings');
    fireEvent.change(screen.getByLabelText(`Sync interval of ${kraken!.name}`), { target: { value: '360' } });
    await waitFor(() => expect(callsOf(calls, 'updateSource')).toHaveLength(1));
    expect(callsOf(calls, 'updateSource')[0]!.path).toBe(`/api/sources/${kraken!.sourceId}`);
    expect(callsOf(calls, 'updateSource')[0]!.body).toEqual({ syncIntervalMin: 360 });
    expect(await screen.findByText(/^Kraken syncs every 6\sh\.$/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText(`Automatic sync of ${kraken!.name}`));
    await waitFor(() => expect(callsOf(calls, 'updateSource')).toHaveLength(2));
    expect(callsOf(calls, 'updateSource')[1]!.body).toEqual({ enabled: false });
  });

  it('offers only the sync intervals the server accepts for the source', async () => {
    const settings = mockResponse('settings');
    stubApi((call) =>
      call.name === 'settings'
        ? { ...settings, sources: settings.sources.map((row) => ({ ...row, minSyncIntervalMin: row.kind === 'onekey' ? 60 : 1, syncIntervalMin: row.kind === 'onekey' ? 360 : 15 })) }
        : undefined,
    );
    await renderApp('/settings');
    const offered = (kind: string) => {
      const row = settings.sources.find((item) => item.kind === kind)!;
      return [...(screen.getByLabelText(`Sync interval of ${row.name}`) as HTMLSelectElement).options].map((option) => Number(option.value));
    };
    expect(offered('onekey')).toEqual([60, 180, 360, 720, 1440]);
    expect(offered('kraken')).toEqual([15, 30, 60, 180, 360, 720, 1440]);
  });

  it('keeps a saved interval when a later on/off save of the same source fails', async () => {
    stubApi((call) =>
      call.name === 'updateSource' && (call.body as { enabled?: boolean }).enabled !== undefined
        ? Response.json({ error: 'x', message: 'Database busy' }, { status: 500 })
        : undefined,
    );
    await renderApp('/settings');
    const interval = screen.getByLabelText(`Sync interval of ${kraken!.name}`) as HTMLSelectElement;
    fireEvent.change(interval, { target: { value: '360' } });
    await screen.findByText(/^Kraken syncs every 6\sh\.$/);
    const enabled = screen.getByLabelText(`Automatic sync of ${kraken!.name}`) as HTMLInputElement;
    fireEvent.click(enabled);
    expect(await screen.findByText('Database busy')).toBeTruthy();
    expect(enabled.checked).toBe(true);
    expect(interval.value).toBe('360');
  });

  it('switches and saves the display currency', async () => {
    const calls = stubApi();
    await renderApp('/settings');
    const section = screen.getByRole('heading', { name: 'Display' }).closest('section')!;
    fireEvent.click(within(within(section).getByRole('group', { name: 'Currency' })).getByRole('button', { name: 'USD' }));
    await waitFor(() => expect(callsOf(calls, 'updateSettings').map((call) => call.body)).toEqual([{ displayMode: 'USD' }]));
    expect(within(section).getByRole('button', { name: 'USD' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(within(section).getByRole('button', { name: 'Mixed' }));
    await waitFor(() => expect(callsOf(calls, 'updateSettings').map((call) => call.body)).toEqual([{ displayMode: 'USD' }, { displayMode: 'MIXED' }]));
    fireEvent.click(within(section).getAllByRole('button', { name: 'Explanation' })[0]!);
    expect(screen.getByRole('tooltip').textContent).toContain('Mixed: prices in USD, your money in CHF');
  });

  it('switches amounts to dots in the display group', async () => {
    stubApi();
    await renderApp('/settings');
    const section = screen.getByRole('heading', { name: 'Display' }).closest('section')!;
    const hide = within(section).getByRole('checkbox', { name: 'Hide amounts' }) as HTMLInputElement;
    expect(hide.checked).toBe(false);
    fireEvent.click(hide);
    expect(hide.checked).toBe(true);
    fireEvent.click(hide);
    expect(hide.checked).toBe(false);
  });

  it('shows backup status, versions and the attribution', async () => {
    // The demo makes no backups; a server with one answers like this.
    const backup = { lastBackupAt: '2026-11-21T02:00:00.000Z', lastFile: 'wealthview-2026-11-21.db', count: 14, lastError: null };
    stubApi((call) => (call.name === 'settings' ? { ...settings, backup } : undefined));
    await renderApp('/settings');
    expect(screen.getByText('21 Nov 2026, 03:00')).toBeTruthy();
    expect(screen.getByText('Status', { selector: 'dt' }).nextElementSibling!.textContent).toBe('OK');
    expect(screen.getByText(backup.lastFile)).toBeTruthy();
    expect(screen.getByText('14 nightly copies')).toBeTruthy();
    expect(screen.queryByText('Off in the demo')).toBeNull();
    expect(screen.getByText('Prices').nextElementSibling!.textContent).toBe('Coins: Binance, Kraken, Revolut X and CoinGecko. Funds and shares: Yahoo Finance');
    expect(screen.getByText('Web app').nextElementSibling!.textContent).toMatch(/^\d+\.\d+\.\d+$/);
    // A browser (also a home-screen shortcut) has no Android shell: no row for it.
    expect(screen.queryByText('Android app')).toBeNull();
  });

  it('asks for a copy of the master key until told there is one, and shows the key nowhere', async () => {
    const calls = stubApi((call) => (call.name === 'settings' ? { ...settings, masterKey: { copied: false } } : undefined));
    await renderApp('/settings');
    expect(screen.getByText('Not backed up yet')).toBeTruthy();
    expect(screen.getByText('docker exec wealthview cat /data/master.key')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'I have a copy' }));
    expect(await screen.findByText('Backed up')).toBeTruthy();
    expect(callsOf(calls, 'setMasterKeyCopied')).toHaveLength(1);
    expect(screen.queryByText('docker exec wealthview cat /data/master.key')).toBeNull();
  });

  it('says nothing about a master key the operator keeps himself', async () => {
    stubApi((call) => (call.name === 'settings' ? { ...settings, masterKey: null } : undefined));
    await renderApp('/settings');
    expect(screen.queryByText('Master key')).toBeNull();
  });

  it('accepts only CoinGecko style ids', () => {
    expect(COINGECKO_ID.test('usd-coin')).toBe(true);
    expect(COINGECKO_ID.test('bitcoin')).toBe(true);
    expect(COINGECKO_ID.test('Bitcoin')).toBe(false);
    expect(COINGECKO_ID.test('usd coin')).toBe(false);
    expect(COINGECKO_ID.test('-coin')).toBe(false);
  });
});

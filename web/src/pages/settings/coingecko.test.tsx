import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { AssetSettingRow, CoingeckoSettings } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { callsOf, renderApp, stubApi, type ApiCall } from '../../components/testing';

const settings = mockResponse('settings');
const unpriced = (symbol: string): AssetSettingRow => ({ ...settings.assets.find((row) => row.kind === 'crypto')!, assetId: symbol, symbol, name: symbol, unpriced: true, hidden: false, priceOrigin: 'none', priceSources: [], priceNote: null });
async function opened(state: CoingeckoSettings['state'], assets: AssetSettingRow[], answer: (call: ApiCall) => unknown = () => undefined) {
  const calls = stubApi((call) => (call.name === 'settings' ? { ...settings, assets: [...settings.assets.filter((row) => !row.unpriced), ...assets], coingecko: { state }, about: { ...settings.about, demo: false } } : answer(call)));
  await renderApp('/settings');
  return calls;
}
const group = () => within(screen.getByRole('heading', { name: 'Price sources' }).closest('section')!);

it('is optional while every coin has a price', async () => {
  await opened('off', []);
  expect(group().getByText('Optional')).toBeTruthy();
  expect(group().getByRole('button', { name: 'Add key' }).className).not.toContain('primary');
});

it('names the coins it can bring a price for, and is stored only when it works', async () => {
  let works = false;
  const calls = await opened('off', ['LEO', 'GT', 'KCS', 'QRL'].map(unpriced), (call) =>
    call.name === 'removeCoingecko' ? { state: 'off' } : call.name !== 'updateCoingecko' ? undefined : works ? { state: 'on' } : Response.json({ error: 'bad_request', message: 'CoinGecko does not accept this key' }, { status: 400 }),
  );
  expect(group().getByText('May have a price for LEO, GT, KCS and 1 more')).toBeTruthy();
  fireEvent.click(group().getByRole('button', { name: 'Add key' }));
  expect(group().getByRole('link', { name: 'Make a free one at CoinGecko' })).toBeTruthy();
  fireEvent.change(group().getByLabelText('Key'), { target: { value: ' CG-invented ' } });
  const save = () => fireEvent.click(group().getByRole('button', { name: 'Test and save' }));
  save();
  expect(await group().findByText('CoinGecko does not accept this key')).toBeTruthy();
  works = true;
  save();
  expect(await group().findByText('On, powered by CoinGecko')).toBeTruthy();
  expect(callsOf(calls, 'updateCoingecko').at(-1)!.body).toEqual({ key: 'CG-invented' });
  fireEvent.click(group().getByRole('button', { name: 'Remove' }));
  await waitFor(() => expect(callsOf(calls, 'removeCoingecko')).toHaveLength(1));
  expect(await group().findByRole('button', { name: 'Add key' })).toBeTruthy();
});

it('has nothing to fill in when the server has one', async () => {
  await opened('server', []);
  expect(group().getByText('Set up on this server')).toBeTruthy();
  expect(group().queryByRole('button', { name: 'Add key' })).toBeNull();
});

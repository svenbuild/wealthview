import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { setAmountsHidden } from '../components/privacy';
import { renderApp, stubApi } from '../components/testing';

const plugin = vi.hoisted(() => ({
  available: true,
  state: vi.fn(async () => ({ placed: false, canAdd: true })),
  add: vi.fn(async () => {}),
  clear: vi.fn(async () => {}),
  hideAmounts: vi.fn(async (_options: { hidden: boolean }) => {}),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isPluginAvailable: () => plugin.available }, registerPlugin: () => plugin }));
vi.mock('@capacitor/app', () => ({ App: { getInfo: async () => ({ build: '99999', version: '9.99.99' }) } }));

beforeEach(() => {
  vi.clearAllMocks();
  plugin.available = true;
  vi.stubGlobal('androidBridge', {});
  stubApi(() => undefined);
});

it('one tap in Settings puts the widget on the home screen, then the row says so', async () => {
  await renderApp('/settings');
  const add = await screen.findByRole('button', { name: 'Add' });
  fireEvent.click(add);
  await waitFor(() => expect(plugin.add).toHaveBeenCalledTimes(1));
  plugin.state.mockResolvedValueOnce({ placed: true, canAdd: true });
  act(() => void document.dispatchEvent(new Event('visibilitychange')));
  expect(await screen.findByText('Added')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Add' })).toBeNull();
});

it('the widget hides its amounts together with the app', async () => {
  await renderApp('/');
  await waitFor(() => expect(plugin.hideAmounts).toHaveBeenLastCalledWith({ hidden: false }));
  act(() => setAmountsHidden(true));
  await waitFor(() => expect(plugin.hideAmounts).toHaveBeenLastCalledWith({ hidden: true }));
});

it('the widget forgets its numbers when the login has ended, also from elsewhere', async () => {
  await renderApp('/');
  expect(plugin.clear).not.toHaveBeenCalled();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'unauthorized' }, { status: 401 })));
  act(() => void window.dispatchEvent(new Event('online')));
  await waitFor(() => expect(plugin.clear).toHaveBeenCalledTimes(1));
});

it('an older app without the widget shows no row and is asked nothing', async () => {
  plugin.available = false;
  await renderApp('/settings');
  await screen.findByText('Android app');
  expect(screen.queryByText('Home screen widget')).toBeNull();
  expect(plugin.state).not.toHaveBeenCalled();
  expect(plugin.hideAmounts).not.toHaveBeenCalled();
});

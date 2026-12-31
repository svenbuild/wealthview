import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { renderApp, renderLogin, stubApi } from '../components/testing';

const plugin = vi.hoisted(() => ({
  available: true,
  state: vi.fn(async () => ({ address: 'https://wealth.example.org:8443', canChange: true })),
  change: vi.fn(async () => {}),
}));
vi.mock('@capacitor/core', () => ({ Capacitor: { isPluginAvailable: (name: string) => name === 'Server' && plugin.available }, registerPlugin: () => plugin }));
vi.mock('@capacitor/app', () => ({ App: { getInfo: async () => ({ build: '99999', version: '9.99.99' }) } }));

beforeEach(() => {
  vi.clearAllMocks();
  plugin.available = true;
  vi.stubGlobal('androidBridge', {});
  stubApi(() => undefined);
});

it('shows the server of the app in Settings and opens the question for another one', async () => {
  await renderApp('/settings');
  await screen.findByText('wealth.example.org:8443');
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  await waitFor(() => expect(plugin.change).toHaveBeenCalledTimes(1));
});

it('shows it on the login page too: before a login there is no other way', async () => {
  renderLogin();
  await screen.findByText('wealth.example.org:8443');
  fireEvent.click(screen.getByRole('button', { name: 'Change server' }));
  await waitFor(() => expect(plugin.change).toHaveBeenCalledTimes(1));
});

it('an app made for one server, an older app and a browser show nothing', async () => {
  plugin.state.mockResolvedValueOnce({ address: 'https://wealth.example.org', canChange: false });
  const { unmount } = renderLogin();
  await waitFor(() => expect(plugin.state).toHaveBeenCalled());
  expect(screen.queryByText('Change server')).toBeNull();
  unmount();
  plugin.available = false;
  renderLogin();
  await screen.findByRole('button', { name: 'Log in' });
  expect(screen.queryByText('Change server')).toBeNull();
  expect(plugin.state).toHaveBeenCalledTimes(1);
});

import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { NewerVersion, VersionCheck } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { callsOf, renderApp, stubApi, type ApiCall } from '../../components/testing';

const NEWER: NewerVersion = { version: '9.9.0', notes: ['Faster start'], security: false, url: 'https://github.com/svenbuild/wealthview/releases/tag/v9.9.0' };
const settings = mockResponse('settings');
const group = () => within(screen.getByRole('heading', { name: 'Updates' }).closest('section')!);
async function opened(path: string, updates: VersionCheck, answer: (call: ApiCall) => unknown = () => undefined) {
  const calls = stubApi((call) =>
    call.name === 'settings' ? { ...settings, updates } : call.name === 'boot' ? { demo: false, displayMode: 'CHF', logos: {}, views: { groups: [], priceSources: {}, saved: [] }, newer: updates.newer } : answer(call),
  );
  await renderApp(path);
  return calls;
}

describe('newer versions', () => {
  it('are shown quietly, with what is new and the command', async () => {
    await opened('/settings', { check: true, beta: false, newer: NEWER });
    expect(group().getByText('Version 9.9.0 is available')).toBeTruthy();
    expect(group().getByText('Faster start')).toBeTruthy();
    expect(group().getByText('docker compose pull && docker compose up -d')).toBeTruthy();
    expect(screen.getByRole('img', { name: 'A new version is available' })).toBeTruthy();
  });

  it('stand on the overview only when they close a security hole', async () => {
    await opened('/', { check: true, beta: false, newer: NEWER });
    expect(screen.queryByText('A new version fixes a security issue')).toBeNull();
    document.body.innerHTML = '';
    await opened('/', { check: true, beta: false, newer: { ...NEWER, security: true } });
    expect(screen.getByText('A new version fixes a security issue')).toBeTruthy();
  });

  it('are not looked for when switched off, and there is no such part in the demo', async () => {
    const off: VersionCheck = { check: false, beta: false, newer: null };
    const calls = await opened('/settings', { check: true, beta: false, newer: null }, (call) => (call.name === 'setUpdates' ? off : undefined));
    expect(group().getByText('Up to date')).toBeTruthy();
    fireEvent.click(group().getByRole('checkbox', { name: 'Check for new versions' }));
    await waitFor(() => expect(group().queryByRole('checkbox', { name: 'Include test versions' })).toBeNull());
    expect(callsOf(calls, 'setUpdates').map((call) => call.body)).toEqual([{ check: false }]);
    document.body.innerHTML = '';
    await opened('/settings', { check: null, beta: false, newer: null });
    expect(screen.queryByRole('heading', { name: 'Updates' })).toBeNull();
  });
});

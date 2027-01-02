import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { setBrowserLock } from '../../api/browserLock';
import { callsOf, renderApp, stubApi } from '../../components/testing';
import * as appLock from '../../update/appLock';
import * as shell from '../../update/apkUpdater';

const PASSKEY = { id: 'aWQ', name: 'Chrome on Windows', host: 'localhost', createdAt: '2026-06-01T12:00:00.000Z', lastUsedAt: null };
const MADE = { id: 'aWQ', response: { clientDataJSON: 'Yw', authenticatorData: 'YQ', publicKey: 'cA' } };
const section = () => within(screen.getByRole('heading', { name: 'Security' }).closest('section')!);

function server(passkeys: (typeof PASSKEY)[] = []) {
  const state = { passkeys };
  const create = vi.fn(async () => ({ toJSON: () => MADE }));
  vi.stubGlobal('PublicKeyCredential', Object.assign(function PublicKeyCredential() {}, { parseCreationOptionsFromJSON: (value: unknown) => value, parseRequestOptionsFromJSON: (value: unknown) => value }));
  vi.stubGlobal('navigator', { ...navigator, credentials: { create } });
  const calls = stubApi((call) => {
    if (call.name === 'security') return { passkeys: state.passkeys, lockSeconds: null };
    if (call.name === 'startPasskey') return (call.body as { password: string }).password === 'right' ? { options: { challenge: 'Y2g' } } : Response.json({ error: 'invalid_password', message: 'Wrong password' }, { status: 400 });
    if (call.name === 'addPasskey') return (state.passkeys = [PASSKEY]), { ok: true };
    if (call.name === 'deletePasskey') return (state.passkeys = []), { ok: true };
    if (call.name === 'setLock') return { ok: true };
    return undefined;
  });
  return { calls, create };
}

afterEach(() => setBrowserLock(null));

describe('security in settings', () => {
  it('everything is off at first, and the time of the browser lock is saved', async () => {
    const { calls } = server();
    await renderApp('/settings');
    const pick = section().getByLabelText('Automatic logout') as HTMLSelectElement;
    expect(pick.value).toBe('off');
    fireEvent.change(pick, { target: { value: '300' } });
    await waitFor(() => expect(callsOf(calls, 'setLock')[0]?.body).toEqual({ seconds: 300 }));
    await waitFor(() => expect(pick.value).toBe('300'));
    fireEvent.change(pick, { target: { value: 'off' } });
    await waitFor(() => expect(callsOf(calls, 'setLock')[1]?.body).toEqual({ seconds: null }));
  });

  it('adds a passkey after the password', async () => {
    const { calls, create } = server();
    await renderApp('/settings');
    fireEvent.click(await section().findByRole('button', { name: 'Add' }));
    const sheet = within(await screen.findByRole('dialog', { name: 'Add a passkey' }));
    fireEvent.change(sheet.getByLabelText('Password'), { target: { value: 'wrong' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Add passkey' }));
    expect((await sheet.findByRole('alert')).textContent).toBe('Wrong password');
    expect(create).not.toHaveBeenCalled();
    fireEvent.change(sheet.getByLabelText('Password'), { target: { value: 'right' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Add passkey' }));
    expect(await section().findByText('Chrome on Windows')).toBeTruthy();
    expect(section().getByText('Added 1 Jun 2026, not used yet')).toBeTruthy();
    expect(callsOf(calls, 'addPasskey')[0]!.body).toEqual({ id: 'aWQ', clientDataJSON: 'Yw', authenticatorData: 'YQ', publicKey: 'cA' });
  });

  it('removes one only after a second tap', async () => {
    const { calls } = server([PASSKEY]);
    await renderApp('/settings');
    fireEvent.click(await section().findByRole('button', { name: 'Remove Chrome on Windows' }));
    expect(callsOf(calls, 'deletePasskey')).toEqual([]);
    fireEvent.click(section().getByRole('button', { name: 'Really remove Chrome on Windows' }));
    await waitFor(() => expect(section().queryByText('Chrome on Windows')).toBeNull());
  });
});

describe('fingerprint lock of the Android app', () => {
  it('is set by the app, not by the server, and stays as it was when the user does not confirm', async () => {
    const { calls } = server();
    vi.spyOn(shell, 'isAndroidShell').mockReturnValue(true);
    vi.spyOn(appLock, 'appLockState').mockResolvedValue({ seconds: null, possible: true });
    const set = vi.spyOn(appLock, 'setAppLock').mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    await renderApp('/settings');
    const pick = (await section().findByLabelText('Fingerprint lock')) as HTMLSelectElement;
    fireEvent.change(pick, { target: { value: '0' } });
    await waitFor(() => expect(pick.disabled).toBe(false));
    expect(pick.value).toBe('off');
    fireEvent.change(pick, { target: { value: '60' } });
    await waitFor(() => expect(pick.value).toBe('60'));
    expect(set.mock.calls).toEqual([[0], [60]]);
    expect(callsOf(calls, 'setLock')).toEqual([]);
    expect(section().queryByLabelText('Automatic logout')).toBeNull();
  });

  it('tells an older app to update', async () => {
    server();
    vi.spyOn(shell, 'isAndroidShell').mockReturnValue(true);
    vi.spyOn(appLock, 'appLockState').mockResolvedValue('old');
    await renderApp('/settings');
    expect(await section().findByText('Update the Android app to use it.')).toBeTruthy();
  });
});

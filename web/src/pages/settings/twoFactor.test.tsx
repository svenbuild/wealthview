import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { callsOf, renderApp, stubApi, type ApiCall } from '../../components/testing';
import { DEMO_RECOVERY_CODES } from './TwoFactor';

const SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';
const URI = `otpauth://totp/WealthView?secret=${SECRET}&issuer=WealthView`;
const CODES = DEMO_RECOVERY_CODES.map((code) => code.replace(/^./, 'a'));
const section = () => within(screen.getByRole('heading', { name: 'Two-factor login' }).closest('section')!);
/** The open sheet of a step (setup, recovery codes, switch off); it is rendered inside the section. */
const sheet = (name: string) => within(section().getByRole('dialog', { name }));

/** A server that keeps the two-factor state, so reloads after a change show it. */
function twoFactorServer(options: { enabled?: boolean; available?: boolean; demo?: boolean; answer?: (call: ApiCall) => unknown } = {}) {
  const state = { enabled: options.enabled ?? false };
  return stubApi((call) => {
    const special = options.answer?.(call);
    if (special !== undefined) return special;
    switch (call.name) {
      case 'boot':
        return { demo: options.demo ?? false, displayMode: 'CHF', logos: {}, views: { groups: [], priceSources: {}, saved: [] } };
      case 'twoFactor':
        return { enabled: state.enabled, recoveryCodesLeft: state.enabled ? 10 : 0, available: options.available ?? true };
      case 'startTwoFactor':
        return { secret: SECRET, uri: URI };
      case 'confirmTwoFactor':
        state.enabled = true;
        return { recoveryCodes: CODES };
      case 'disableTwoFactor':
        state.enabled = false;
        return { ok: true };
      default:
        return undefined;
    }
  });
}

async function openSetup() {
  fireEvent.click(section().getByRole('button', { name: 'Set up two-factor login' }));
  return (await section().findByLabelText('6-digit code')) as HTMLInputElement;
}

describe('two-factor login in settings', () => {
  it('sets it up: QR code and key, confirm with a code, recovery codes once, then on', async () => {
    const calls = twoFactorServer();
    await renderApp('/settings');
    expect(section().getByText('Off')).toBeTruthy();
    const input = await openSetup();
    expect(sheet('Set up two-factor login').getByLabelText('6-digit code')).toBe(input);

    const qr = section().getByRole('img', { name: 'QR code for the authenticator app' });
    expect(qr.querySelector('path')!.getAttribute('d')).toMatch(/^M4 4h1v1h-1z/);
    expect(section().getByText('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP')).toBeTruthy();
    expect(callsOf(calls, 'startTwoFactor')).toHaveLength(1);
    expect(input.autocomplete).toBe('one-time-code');
    expect(input.inputMode).toBe('numeric');

    fireEvent.change(input, { target: { value: '123 456' } });
    fireEvent.click(section().getByRole('button', { name: 'Switch on' }));
    const list = await section().findByRole('list', { name: 'Recovery codes' });
    expect(sheet('Recovery codes').getByRole('list', { name: 'Recovery codes' })).toBe(list);
    expect(within(list).getAllByRole('listitem').map((item) => item.textContent)).toEqual(CODES);
    expect(callsOf(calls, 'confirmTwoFactor')[0]!.body).toEqual({ secret: SECRET, code: '123 456' });
    expect(section().getByText(/not shown again/)).toBeTruthy();

    fireEvent.click(section().getByRole('button', { name: 'I saved them' }));
    await waitFor(() => expect(section().getByText('On')).toBeTruthy());
    expect(section().queryByRole('list', { name: 'Recovery codes' })).toBeNull();
    expect(section().getByText('10 recovery codes left.')).toBeTruthy();
    expect(section().getByRole('status').textContent).toContain('Other devices were logged out');
  });

  it('copies the recovery codes, one per line, and says so', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    twoFactorServer();
    await renderApp('/settings');
    fireEvent.change(await openSetup(), { target: { value: '123456' } });
    fireEvent.click(section().getByRole('button', { name: 'Switch on' }));
    fireEvent.click(await section().findByRole('button', { name: 'Copy codes' }));
    expect(await section().findByText('Copied. Paste them somewhere safe.')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith(CODES.join('\n'));
  });

  it.each([
    ['refused', { writeText: async () => Promise.reject(new Error('denied')) }],
    ['missing', undefined],
  ])('says how to copy by hand when the clipboard is %s', async (_case, clipboard) => {
    vi.stubGlobal('navigator', { ...navigator, clipboard });
    twoFactorServer();
    await renderApp('/settings');
    await openSetup();
    fireEvent.click(section().getByRole('button', { name: 'Copy key' }));
    expect(await section().findByText(/Select the text and copy it by hand/)).toBeTruthy();
  });

  it('goes to the login when the session ended before the setup started', async () => {
    twoFactorServer({ answer: (call) => (call.name === 'startTwoFactor' ? Response.json({ error: 'unauthorized', message: 'Login required' }, { status: 401 }) : undefined) });
    await renderApp('/settings');
    fireEvent.click(section().getByRole('button', { name: 'Set up two-factor login' }));
    await waitFor(() => expect(screen.getByLabelText('Password')).toBeTruthy());
  });

  it('shows the server message for a wrong code and stays on the setup step', async () => {
    twoFactorServer({
      answer: (call) =>
        call.name === 'confirmTwoFactor' ? Response.json({ error: 'invalid_code', message: 'Wrong code. Check the time on the phone.' }, { status: 400 }) : undefined,
    });
    await renderApp('/settings');
    fireEvent.change(await openSetup(), { target: { value: '000000' } });
    fireEvent.click(section().getByRole('button', { name: 'Switch on' }));
    expect((await section().findByRole('alert')).textContent).toBe('Wrong code. Check the time on the phone.');
    expect(section().getByText('Off')).toBeTruthy();
    expect(section().getByLabelText('6-digit code')).toBeTruthy();
  });

  it('cancels the setup without switching anything on', async () => {
    const calls = twoFactorServer();
    await renderApp('/settings');
    await openSetup();
    fireEvent.click(sheet('Set up two-factor login').getByRole('button', { name: 'Cancel' }));
    expect(section().queryByRole('dialog')).toBeNull();
    expect(section().getByRole('button', { name: 'Set up two-factor login' })).toBeTruthy();
    expect(callsOf(calls, 'confirmTwoFactor')).toHaveLength(0);
  });

  it('switches off with the password and a code', async () => {
    const calls = twoFactorServer({ enabled: true });
    await renderApp('/settings');
    await waitFor(() => expect(section().getByText('On')).toBeTruthy());
    fireEvent.click(section().getByRole('button', { name: 'Switch off' }));
    const dialog = sheet('Switch off two-factor login');
    const submit = dialog.getByRole('button', { name: 'Switch off' }) as HTMLButtonElement;
    expect(submit.className).toBe('danger primary');
    expect(submit.disabled).toBe(true);
    fireEvent.change(dialog.getByLabelText('Password'), { target: { value: 'my long password!' } });
    fireEvent.change(dialog.getByLabelText('Code from the app or a recovery code'), { target: { value: 'abcd-efgh-jkmn-pqrs' } });
    expect(submit.disabled).toBe(false);
    fireEvent.click(submit);
    await waitFor(() => expect(section().getByText('Off')).toBeTruthy());
    expect(section().queryByRole('dialog')).toBeNull();
    expect(callsOf(calls, 'disableTwoFactor')[0]!.body).toEqual({ password: 'my long password!', code: 'abcd-efgh-jkmn-pqrs' });
    const toast = section().getByRole('status');
    expect(toast.className).toContain('toast');
    expect(toast.textContent).toContain('Two-factor login is off');
  });

  it('shows "off" when another tab switched it off meanwhile', async () => {
    let offElsewhere = false;
    twoFactorServer({
      enabled: true,
      answer: (call) => {
        if (call.name === 'twoFactor' && offElsewhere) return { enabled: false, recoveryCodesLeft: 0, available: true };
        if (call.name !== 'disableTwoFactor') return undefined;
        offElsewhere = true;
        return Response.json({ error: 'not_on', message: 'Two-factor login is off.' }, { status: 409 });
      },
    });
    await renderApp('/settings');
    await waitFor(() => expect(section().getByText('On')).toBeTruthy());
    fireEvent.click(section().getByRole('button', { name: 'Switch off' }));
    const dialog = sheet('Switch off two-factor login');
    fireEvent.change(dialog.getByLabelText('Password'), { target: { value: 'my long password!' } });
    fireEvent.change(dialog.getByLabelText('Code from the app or a recovery code'), { target: { value: '123456' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Switch off' }));
    expect(await section().findByRole('button', { name: 'Set up two-factor login' })).toBeTruthy();
    expect(section().getByText('Off')).toBeTruthy();
    expect(section().queryByRole('dialog')).toBeNull();
  });

  it('warns when few recovery codes are left', async () => {
    twoFactorServer({ answer: (call) => (call.name === 'twoFactor' ? { enabled: true, recoveryCodesLeft: 2, available: true } : undefined) });
    await renderApp('/settings');
    expect((await section().findByText('2 recovery codes left.')).className).toBe('tf-attention');
  });

  it('cannot be set up without a master key on the server', async () => {
    twoFactorServer({ available: false });
    await renderApp('/settings');
    expect((section().getByRole('button', { name: 'Set up two-factor login' }) as HTMLButtonElement).disabled).toBe(true);
    expect(section().getByText(/no master key/)).toBeTruthy();
  });

  it('opens a step from the URL in demo mode only', async () => {
    twoFactorServer({ demo: true });
    await renderApp('/settings?twofactor=codes');
    expect(await section().findByRole('list', { name: 'Recovery codes' })).toBeTruthy();
    cleanup();

    twoFactorServer({ demo: false });
    await renderApp('/settings?twofactor=codes');
    expect(section().queryByRole('list', { name: 'Recovery codes' })).toBeNull();
    expect(section().getByText('Off')).toBeTruthy();
  });

  it('shows the demo refusal from the server', async () => {
    twoFactorServer({
      demo: true,
      answer: (call) =>
        call.name === 'confirmTwoFactor' ? Response.json({ error: 'demo', message: 'The demo does not switch two-factor login on or off.' }, { status: 403 }) : undefined,
    });
    await renderApp('/settings?twofactor=setup');
    fireEvent.change(await section().findByLabelText('6-digit code'), { target: { value: '123456' } });
    fireEvent.click(section().getByRole('button', { name: 'Switch on' }));
    expect((await section().findByRole('alert')).textContent).toBe('The demo does not switch two-factor login on or off.');
  });
});

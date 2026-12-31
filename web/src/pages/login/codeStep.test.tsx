import { cleanup, fireEvent, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { callsOf, renderLogin, stubApi } from '../../components/testing';
import { EXPIRED_MESSAGE } from './CodeStep';

/** The password step answers with a challenge, the code step with `codeAnswer`. */
function twoFactorServer(codeAnswer: (code: string) => Response) {
  return stubApi((call) => {
    if (call.name === 'login') return { twoFactorRequired: true, challenge: 'challenge-1' };
    if (call.name === 'loginCode') return codeAnswer((call.body as { code: string }).code);
    return undefined;
  });
}

async function passPassword() {
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'my long password!' } });
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  return (await screen.findByLabelText('Code from the authenticator app')) as HTMLInputElement;
}

const wrongCode = () => Response.json({ error: 'invalid_code', message: 'Wrong code' }, { status: 401 });

describe('login code step', () => {
  it('asks for the code after the password and logs in only with it', async () => {
    const calls = twoFactorServer(() => Response.json({ ok: true }));
    renderLogin();
    const input = await passPassword();
    expect(screen.queryByText('Signed in')).toBeNull();
    expect(screen.queryByLabelText('Password')).toBeNull();
    expect(input.autocomplete).toBe('one-time-code');
    expect(input.inputMode).toBe('numeric');
    expect(document.activeElement).toBe(input);

    fireEvent.change(input, { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await screen.findByText('Signed in');
    expect(callsOf(calls, 'loginCode').map((call) => call.body)).toEqual([{ challenge: 'challenge-1', code: '123456' }]);
  });

  it('shows "Wrong code." after a wrong code, clears the field and keeps the step', async () => {
    twoFactorServer(wrongCode);
    renderLogin();
    const input = await passPassword();
    fireEvent.change(input, { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong code.');
    const field = screen.getByLabelText('Code from the authenticator app') as HTMLInputElement;
    expect(field.value).toBe('');
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });

  it('shows the server message when it cannot check app codes', async () => {
    const message = 'The server cannot read the two-factor key (master key missing or changed). Use a recovery code.';
    twoFactorServer(() => Response.json({ error: 'secret_unreadable', message }, { status: 401 }));
    renderLogin();
    fireEvent.change(await passPassword(), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toBe(message);
    expect(screen.getByLabelText('Code from the authenticator app').getAttribute('aria-invalid')).toBeNull();
  });

  it('shows the throttle message after too many attempts', async () => {
    twoFactorServer(() => Response.json({ error: 'too_many_attempts', message: 'Too many attempts. Try again in 12 min.' }, { status: 429 }));
    renderLogin();
    fireEvent.change(await passPassword(), { target: { value: '000000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 12 min.');
    expect(screen.getByLabelText('Code from the authenticator app').getAttribute('aria-invalid')).toBeNull();
  });

  it('goes back to the password step when the login expired', async () => {
    twoFactorServer(() => Response.json({ error: 'login_expired', message: 'The login expired.' }, { status: 401 }));
    renderLogin();
    fireEvent.change(await passPassword(), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByRole('alert')).textContent).toBe(EXPIRED_MESSAGE);
    expect((screen.getByLabelText('Password') as HTMLInputElement).value).toBe('');
  });

  it('switches to a recovery code and back, and goes back to the password', async () => {
    const calls = twoFactorServer(() => Response.json({ ok: true }));
    renderLogin();
    await passPassword();
    fireEvent.click(screen.getByRole('button', { name: 'Use a recovery code' }));
    const input = screen.getByLabelText('Recovery code') as HTMLInputElement;
    expect(input.inputMode).toBe('text');
    expect(input.autocomplete).toBe('off');
    fireEvent.click(screen.getByRole('button', { name: 'Use the app code' }));
    expect(screen.getByLabelText('Code from the authenticator app')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to password' }));
    expect(screen.getByLabelText('Password')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(callsOf(calls, 'loginCode')).toHaveLength(0);
  });

  it('sends a recovery code as typed', async () => {
    const calls = twoFactorServer(() => Response.json({ ok: true }));
    renderLogin();
    await passPassword();
    fireEvent.click(screen.getByRole('button', { name: 'Use a recovery code' }));
    fireEvent.change(screen.getByLabelText('Recovery code'), { target: { value: 'ABCD-EFGH-JKMN-PQRS' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await screen.findByText('Signed in');
    expect(callsOf(calls, 'loginCode').at(-1)!.body).toMatchObject({ code: 'ABCD-EFGH-JKMN-PQRS' });
  });

  it('opens the step from the URL in demo mode only, and asks nothing otherwise', async () => {
    stubApi((call) => (call.name === 'health' ? { version: '0.0.0', demo: true, setupRequired: false } : undefined));
    renderLogin('/login?twofactor=code');
    expect(await screen.findByLabelText('Code from the authenticator app')).toBeTruthy();
    cleanup();

    stubApi((call) => (call.name === 'health' ? { version: '0.0.0', demo: false, setupRequired: false } : undefined));
    renderLogin('/login?twofactor=code');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.getByLabelText('Password')).toBeTruthy();
    cleanup();

    const calls = stubApi();
    renderLogin('/login');
    // Only what the login page asks itself (first-run setup).
    expect(calls.map((call) => call.name)).toEqual(['health']);
  });
});

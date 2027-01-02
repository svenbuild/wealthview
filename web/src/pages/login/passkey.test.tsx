import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callsOf, renderLogin, stubApi } from '../../components/testing';
import { pageAfter } from './index';

const SIGNED = { id: 'aWQ', response: { clientDataJSON: 'Yw', authenticatorData: 'YQ', signature: 'cw' } };
let get: ReturnType<typeof vi.fn>;

/** A browser that knows passkeys, and a server that has one (or not). */
function browser(options: { passkeys?: boolean; answer?: () => unknown } = {}) {
  get = vi.fn(async () => ({ toJSON: () => SIGNED }));
  const Fake = Object.assign(function PublicKeyCredential() {}, { parseCreationOptionsFromJSON: (value: unknown) => value, parseRequestOptionsFromJSON: (value: unknown) => value });
  vi.stubGlobal('PublicKeyCredential', Fake);
  vi.stubGlobal('navigator', { ...navigator, credentials: { get } });
  return stubApi((call) => {
    if (call.name === 'health') return { version: '0.0.0', demo: false, setupRequired: false, passkeys: options.passkeys ?? true };
    if (call.name === 'passkeyLoginStart') return { options: { challenge: 'Y2g', rpId: 'localhost', userVerification: 'required', timeout: 300_000 } };
    if (call.name === 'passkeyLogin') return options.answer?.() ?? { ok: true };
    return undefined;
  });
}
const button = () => screen.findByRole('button', { name: 'Use a passkey' });

beforeEach(() => localStorage.clear());

describe('login with a passkey', () => {
  it('asks the device and sends what it signed', async () => {
    const calls = browser();
    renderLogin();
    fireEvent.click(await button());
    await screen.findByText('Signed in');
    expect(get).toHaveBeenCalledExactlyOnceWith({ publicKey: { challenge: 'Y2g', rpId: 'localhost', userVerification: 'required', timeout: 300_000 } });
    expect(callsOf(calls, 'passkeyLogin')[0]!.body).toEqual({ id: 'aWQ', clientDataJSON: 'Yw', authenticatorData: 'YQ', signature: 'cw' });
  });

  it('is offered only when the server has one for this address and the browser can', async () => {
    browser({ passkeys: false });
    renderLogin();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    await new Promise((resolve) => setTimeout(resolve));
    expect(screen.queryByRole('button', { name: 'Use a passkey' })).toBeNull();
  });

  it('says nothing when the user closes the question', async () => {
    browser();
    renderLogin();
    get.mockRejectedValue(new DOMException('', 'NotAllowedError'));
    const use = await button();
    fireEvent.click(use);
    await waitFor(() => expect((use as HTMLButtonElement).disabled).toBe(false));
    expect(get).toHaveBeenCalled();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows why the server refused it', async () => {
    browser({ answer: () => Response.json({ error: 'invalid_passkey', message: 'This passkey was removed from WealthView. Log in with your password.' }, { status: 401 }) });
    renderLogin();
    fireEvent.click(await button());
    expect((await screen.findByRole('alert')).textContent).toContain('was removed');
  });
});

describe('the page after the login', () => {
  it.each([
    ['/money?range=1Y', '/money?range=1Y'],
    [null, '/'],
    ['//evil.example.com/x', '/'],
    ['/\\evil.example.com', '/'],
    ['/.//evil.example.com', '/'],
    ['//', '/'],
    ['https://evil.example.com', '/'],
    ['javascript:alert(1)', '/'],
    ['/login?next=/login', '/'],
    ['/api/export', '/'],
  ])('%s opens %s', (next, page) => expect(pageAfter(next)).toBe(page));
});

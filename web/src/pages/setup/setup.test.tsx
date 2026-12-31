import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { callsOf, stubApi, type ApiCall } from '../../components/testing';
import LoginPage from '../login/index';
import SetupPage from './index';

const PASSWORD = 'a long first password';

/** `open`: no password yet. Returns the calls made. */
function stubServer(options: { open: boolean; setup?: () => Response; demo?: boolean }) {
  return stubApi((call) => {
    if (call.name === 'health') return { version: '0.0.0', demo: options.demo ?? false, setupRequired: options.open };
    return call.name === 'setup' ? options.setup?.() : undefined;
  });
}
const posts = (calls: ApiCall[]) => callsOf(calls, 'setup').map((call) => call.body);

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/setup" element={<SetupPage />} />
        <Route path="/sources" element={<p>Sources page</p>} />
      </Routes>
    </MemoryRouter>,
  );
}

async function fillForm(code: string, password = PASSWORD) {
  fireEvent.change(await screen.findByLabelText('Setup code'), { target: { value: code } });
  fireEvent.change(screen.getByLabelText('New password'), { target: { value: password } });
}

const submit = () => screen.getByRole('button', { name: /set password/i }) as HTMLButtonElement;

describe('first-run setup page', () => {
  it('opens from the login page while the instance has no password', async () => {
    stubServer({ open: true });
    renderAt('/login');
    expect(await screen.findByLabelText('Setup code')).toBeTruthy();
  });

  it('sends everyone to the login once a password exists', async () => {
    stubServer({ open: false });
    renderAt('/setup');
    expect(await screen.findByLabelText('Password')).toBeTruthy();
    expect(screen.queryByLabelText('Setup code')).toBeNull();
  });

  it('asks for 16 characters before it sends anything, and shows what is typed', async () => {
    const calls = stubServer({ open: true });
    renderAt('/setup');
    await fillForm('ABCD-EFGH-JKMN-PQRS', 'short');
    expect(screen.getByText(/At least 16 characters, 11 more/)).toBeTruthy();
    // Typed once only, so it has to be seen.
    expect((screen.getByLabelText('New password') as HTMLInputElement).type).toBe('text');
    expect(submit().disabled).toBe(true);
    fireEvent.submit(submit().closest('form')!);
    expect(posts(calls)).toEqual([]);
  });

  it('says so on a wrong code and clears the code field', async () => {
    stubServer({ open: true, setup: () => Response.json({ error: 'invalid_setup_code', message: 'Wrong setup code' }, { status: 401 }) });
    renderAt('/setup');
    await fillForm('ABCD-EFGH-JKMN-PQRT');
    fireEvent.click(submit());
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong setup code. Copy it again.');
    expect((screen.getByLabelText('Setup code') as HTMLInputElement).value).toBe('');
  });

  it('shows the throttle message of the server', async () => {
    stubServer({ open: true, setup: () => Response.json({ error: 'too_many_attempts', message: 'Too many attempts. Try again in 15 min.' }, { status: 429 }) });
    renderAt('/setup');
    await fillForm('ABCD-EFGH-JKMN-PQRS');
    fireEvent.click(submit());
    expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 15 min.');
  });

  it('offers the login when setup has already finished in another tab', async () => {
    stubServer({ open: true, setup: () => Response.json({ error: 'not_found' }, { status: 404 }) });
    renderAt('/setup');
    await fillForm('ABCD-EFGH-JKMN-PQRS');
    fireEvent.click(submit());
    expect((await screen.findByRole('link', { name: 'Log in instead' })).getAttribute('href')).toBe('/login');
  });

  it('sets the password, then asks what there is', async () => {
    const calls = stubServer({ open: true });
    renderAt('/setup');
    await fillForm('abcd-efgh-jkmn-pqrs');
    fireEvent.click(submit());
    expect(await screen.findByText('Sources page')).toBeTruthy();
    expect(posts(calls)).toEqual([{ code: 'abcd-efgh-jkmn-pqrs', password: PASSWORD }]);
  });

  it('copies the command that shows the code', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    stubServer({ open: true });
    renderAt('/setup');
    fireEvent.click(await screen.findByRole('button', { name: 'Copy command' }));
    expect(await screen.findByText('Copied')).toBeTruthy();
    expect(writeText).toHaveBeenCalledWith('docker exec wealthview wv setup-code');
    vi.unstubAllGlobals();
  });

  it('shows the demo preview only in demo mode', async () => {
    stubServer({ open: false, demo: true });
    renderAt('/setup?preview=form');
    expect(await screen.findByLabelText('Setup code')).toBeTruthy();
    cleanup();
    stubServer({ open: false, demo: false });
    renderAt('/setup?preview=form');
    await waitFor(() => expect(screen.queryByLabelText('Password')).toBeTruthy());
    expect(screen.queryByLabelText('Setup code')).toBeNull();
  });
});

import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../../api/client';
import { callsOf, renderLogin, stubApi } from '../../components/testing';
import { loginErrorMessage } from './index';

const field = () => screen.getByLabelText('Password') as HTMLInputElement;
const submitButton = () => screen.getByRole('button', { name: /log in|logging in/i }) as HTMLButtonElement;

/** Answers the login; every other route as the mocks do (an instance with a password). */
const answerLogin = (response: () => Response | Promise<Response>) => stubApi((call) => (call.name === 'login' ? response() : undefined));

beforeEach(() => vi.stubGlobal('fetch', vi.fn()));
describe('login page', () => {
  it('shows a password field, the log in button and no error', () => {
    renderLogin();
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('WealthView');
    expect(field().type).toBe('password');
    expect(field().autocomplete).toBe('current-password');
    expect(document.activeElement).toBe(field());
    expect(document.querySelector('.error')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('keeps the button disabled while the field is empty and makes no request', () => {
    const calls = answerLogin(() => Response.json({ ok: true }));
    renderLogin();
    expect(submitButton().disabled).toBe(true);
    fireEvent.submit(field().closest('form')!);
    expect(callsOf(calls, 'login')).toEqual([]);
  });

  it('posts the password as JSON to the login route and goes to the overview', async () => {
    const calls = answerLogin(() => Response.json({ ok: true }));
    renderLogin();
    fireEvent.change(field(), { target: { value: 'my long password!' } });
    fireEvent.click(submitButton());
    await screen.findByText('Signed in');
    // The page itself asks for the health (first-run setup); nothing else is called.
    expect(calls.filter((call) => call.name !== 'health').map((call) => [call.method, call.path, call.body])).toEqual([['POST', '/api/auth/login', { password: 'my long password!' }]]);
    const init = vi.mocked(fetch).mock.calls.find(([url]) => url === '/api/auth/login')![1];
    expect((init!.headers as Record<string, string>)['content-type']).toBe('application/json');
  });

  it('shows "Wrong password." after a 401, clears the field and puts the cursor back in it', async () => {
    answerLogin(() => Response.json({ error: 'invalid_password', message: 'Wrong password' }, { status: 401 }));
    renderLogin();
    fireEvent.change(field(), { target: { value: 'nope' } });
    fireEvent.click(submitButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Wrong password.');
    expect(field().value).toBe('');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(document.activeElement).toBe(field());
    expect(screen.queryByText('Signed in')).toBeNull();
  });

  it('shows the server message after too many attempts and does not mark the field as invalid', async () => {
    answerLogin(() => Response.json({ error: 'too_many_attempts', message: 'Too many attempts. Try again in 3 min.' }, { status: 429 }));
    renderLogin();
    fireEvent.change(field(), { target: { value: 'nope' } });
    fireEvent.click(submitButton());
    expect((await screen.findByRole('alert')).textContent).toBe('Too many attempts. Try again in 3 min.');
    expect(field().getAttribute('aria-invalid')).toBeNull();
  });

  it('stops typing at the length the server accepts', () => {
    renderLogin();
    expect(field().maxLength).toBe(1000);
  });

  it('says when the server cannot be reached', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Promise.reject(new TypeError('Failed to fetch'))));
    renderLogin();
    fireEvent.change(field(), { target: { value: 'something' } });
    fireEvent.click(submitButton());
    expect((await screen.findByRole('alert')).textContent).toMatch(/WealthView is restarting/);
  });

  it('removes the old error when trying again and blocks a double submit while waiting', async () => {
    let answer: (response: Response) => void = () => {};
    const calls = answerLogin(() => new Promise<Response>((resolve) => (answer = resolve)));
    renderLogin();
    fireEvent.change(field(), { target: { value: 'first' } });
    fireEvent.click(submitButton());
    answer(Response.json({ message: 'x' }, { status: 401 }));
    await screen.findByRole('alert');

    fireEvent.change(field(), { target: { value: 'second' } });
    fireEvent.click(submitButton());
    await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
    expect(submitButton().disabled).toBe(true);
    expect(submitButton().textContent).toBe('Logging in…');
    fireEvent.submit(field().closest('form')!);
    expect(callsOf(calls, 'login')).toHaveLength(2);
    answer(Response.json({ ok: true }));
    await screen.findByText('Signed in');
  });

  it('can show and hide the typed password', () => {
    renderLogin();
    fireEvent.change(field(), { target: { value: 'secret value' } });
    fireEvent.click(screen.getByRole('button', { name: 'Show password' }));
    expect(field().type).toBe('text');
    fireEvent.click(screen.getByRole('button', { name: 'Hide password' }));
    expect(field().type).toBe('password');
  });

});

describe('loginErrorMessage', () => {
  it('has a plain sentence for each case', () => {
    expect(loginErrorMessage(new ApiError(401, 'invalid_password', 'Wrong password'))).toBe('Wrong password.');
    expect(loginErrorMessage(new ApiError(429, 'too_many_attempts', 'Too many attempts. Try again in 15 min.'))).toBe('Too many attempts. Try again in 15 min.');
    expect(loginErrorMessage(new ApiError(500, 'http_error', 'HTTP 500'))).toBe('Login failed. Please try again.');
    expect(loginErrorMessage(new TypeError('Failed to fetch'))).toMatch(/Cannot reach the server/);
    expect(loginErrorMessage(new ApiError(502, 'away', 'WealthView is restarting, back in a moment'))).toBe('WealthView is restarting, back in a moment');
  });
});

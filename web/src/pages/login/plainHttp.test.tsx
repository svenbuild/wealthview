import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { callsOf, renderLogin, stubApi } from '../../components/testing';

const openAt = (url: string) => vi.stubGlobal('location', new URL(url));
afterEach(() => vi.unstubAllGlobals());

describe('login page without https', () => {
  it('says so in the home network and still logs in', async () => {
    const calls = stubApi(() => undefined);
    openAt('http://192.168.1.20:8080/login');
    renderLogin();
    expect(screen.getByText(/others in this network could read along/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a password' } });
    fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
    await screen.findByText('Signed in');
    expect(callsOf(calls, 'login')).toHaveLength(1);
  });

  it('does not send the password through the internet', () => {
    const calls = stubApi(() => undefined);
    openAt('http://wealth.example.com/login');
    renderLogin();
    expect(screen.getByText(/could be read on the way/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'a password' } });
    fireEvent.submit(screen.getByLabelText('Password').closest('form')!);
    expect(callsOf(calls, 'login')).toEqual([]);
  });

  it('says nothing over https and at localhost', () => {
    stubApi(() => undefined);
    for (const url of ['https://wealth.example.com/login', 'http://localhost:8080/login']) {
      openAt(url);
      renderLogin();
      expect(screen.queryByText(/not encrypted/)).toBeNull();
    }
  });
});

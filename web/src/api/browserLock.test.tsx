import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { awayHeader, rememberedLock, setBrowserLock, useLockWhenAway } from './browserLock';

let focused = true;
let asked: string[] = [];
const replace = vi.fn();

function Page() {
  useLockWhenAway();
  return null;
}

const look = (on: boolean) => {
  focused = on;
  window.dispatchEvent(new Event(on ? 'focus' : 'blur'));
};
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  focused = true;
  asked = [];
  replace.mockClear();
  vi.spyOn(document, 'hasFocus').mockImplementation(() => focused);
  vi.stubGlobal('location', { ...window.location, pathname: '/money', search: '?range=1Y', replace });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (asked.push(url), Response.json({ ok: true }))));
});
afterEach(() => {
  cleanup();
  act(() => setBrowserLock(null));
  document.documentElement.hidden = false;
  vi.useRealTimers();
});

describe('browser lock', () => {
  it('does nothing while it is off', async () => {
    render(<Page />);
    look(false);
    await wait(3_600_000);
    expect(asked).toEqual([]);
    expect(awayHeader()).toEqual({});
  });

  it('logs out after the time out of focus and comes back to the same page', async () => {
    setBrowserLock(60);
    render(<Page />);
    look(false);
    expect(awayHeader()).toEqual({ 'x-wealthview-away': '1' });
    await wait(58_000);
    expect(replace).not.toHaveBeenCalled();
    await wait(3_000);
    expect(asked.at(-1)).toBe('/api/auth/logout');
    expect(document.documentElement.hidden).toBe(true);
    expect(replace).toHaveBeenCalledExactlyOnceWith('/login?next=%2Fmoney%3Frange%3D1Y');
  });

  it('keeps the login while somebody looks, without an end', async () => {
    setBrowserLock(60);
    render(<Page />);
    await wait(600_000);
    expect(replace).not.toHaveBeenCalled();
    expect(asked.length).toBeGreaterThanOrEqual(28);
    expect(new Set(asked)).toEqual(new Set(['/api/auth/session']));
  });

  it('counts from the moment the page is left, also when it is hidden later', async () => {
    setBrowserLock(60);
    render(<Page />);
    look(false);
    await wait(40_000);
    document.dispatchEvent(new Event('visibilitychange'));
    await wait(21_000);
    expect(replace).toHaveBeenCalledOnce();
  });

  it('starts anew when the page is looked at in time', async () => {
    setBrowserLock(60);
    render(<Page />);
    look(false);
    await wait(50_000);
    look(true);
    look(false);
    await wait(50_000);
    expect(replace).not.toHaveBeenCalled();
  });

  it('leaves the login alone while another tab is in use', async () => {
    setBrowserLock(60);
    render(<Page />);
    look(false);
    for (let index = 0; index < 10; index++) {
      localStorage.setItem('wealthview.seen', String(Date.now()));
      await wait(30_000);
    }
    expect(replace).not.toHaveBeenCalled();
  });

  it('asks again after the computer slept with the page in front', async () => {
    setBrowserLock(60);
    render(<Page />);
    await wait(2_000);
    vi.setSystemTime(Date.now() + 3_600_000);
    await wait(1_000);
    expect(replace).toHaveBeenCalledOnce();
  });

  it('follows a time picked in another tab, and tells the others when it locks', async () => {
    render(<Page />);
    localStorage.setItem('wealthview.lock', '30');
    act(() => void window.dispatchEvent(new StorageEvent('storage', { key: 'wealthview.lock', newValue: '30' })));
    const told = vi.spyOn(Storage.prototype, 'setItem');
    look(false);
    await wait(31_000);
    expect(replace).toHaveBeenCalledOnce();
    expect(told).toHaveBeenCalledWith('wealthview.logout', '1');
  });

  it('is remembered for a start the server does not answer', () => {
    expect(rememberedLock()).toBeNull();
    setBrowserLock(300);
    expect(rememberedLock()).toBe(300);
    localStorage.setItem('wealthview.lock', '7');
    expect(rememberedLock()).toBeNull();
  });
});

import { act, cleanup, render, screen } from '@testing-library/react';
import { Component, Suspense, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { arrived, MAX_WAIT_MS, part } from './part';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const page = { default: () => <p>the page</p> };
const shown = (children: ReactNode) => <Suspense fallback={<p>loading</p>}>{children}</Suspense>;

describe('part of the script', () => {
  it('is drawn at once when it is there already, without the loading state', async () => {
    const script = vi.fn(async () => page);
    const { load, Component: Page } = part(script);
    await load();
    render(shown(<Page />));
    expect(screen.getByText('the page')).toBeTruthy();
    expect(screen.queryByText('loading')).toBeNull();
    expect(script).toHaveBeenCalledTimes(1);
  });

  it('is loaded when drawn first', async () => {
    const { Component: Page } = part(async () => page);
    render(shown(<Page />));
    expect(screen.getByText('loading')).toBeTruthy();
    expect(await screen.findByText('the page')).toBeTruthy();
  });

  it('is asked for again when loading it ahead failed', async () => {
    const script = vi.fn(async () => page).mockRejectedValueOnce(new Error('offline'));
    const { load, Component: Page } = part(script);
    await expect(load()).rejects.toThrow('offline');
    render(shown(<Page />));
    expect(await screen.findByText('the page')).toBeTruthy();
    expect(script).toHaveBeenCalledTimes(2);
  });

  it('shows a script that cannot be loaded as an error', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    class Boundary extends Component<{ children: ReactNode }> {
      override state = { error: '' };
      static getDerivedStateFromError = (error: Error) => ({ error: error.message });
      override render = () => this.state.error || this.props.children;
    }
    const { load, Component: Page } = part<object>(async () => Promise.reject(new Error('offline')));
    await load().catch(() => {});
    await act(async () => render(<Boundary>{shown(<Page />)}</Boundary>));
    expect(await screen.findByText('offline')).toBeTruthy();
  });

  it('waits for the scripts, also failed ones, but not for one that hangs', async () => {
    vi.useFakeTimers();
    try {
      const done = vi.fn();
      void arrived([Promise.resolve(), Promise.reject(new Error('offline'))]).then(done);
      await vi.advanceTimersByTimeAsync(0);
      expect(done).toHaveBeenCalledTimes(1);
      void arrived([Promise.resolve(), new Promise(() => {})]).then(done);
      await vi.advanceTimersByTimeAsync(MAX_WAIT_MS - 1);
      expect(done).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(done).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

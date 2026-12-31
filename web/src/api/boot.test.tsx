import { StrictMode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { callsOf, stubApi } from '../components/testing';
import { answerGeneration } from './cache';
import { BootProvider, startBoot, useBoot } from './boot';

const onLoad = vi.fn();
const answer = { demo: true, displayMode: 'USD', logos: {}, views: { groups: [], priceSources: {}, saved: [] } };

function Shown() {
  const boot = useBoot();
  return <p>{`mode ${boot.displayMode}, demo ${String(boot.demo)}`}</p>;
}

/** The shell as main.tsx renders it: in StrictMode, which runs every effect twice in development. */
function renderShell() {
  return render(
    <StrictMode>
      <MemoryRouter initialEntries={['/']}>
        <Routes>
          <Route
            path="/"
            element={
              <BootProvider onLoad={onLoad}>
                <Shown />
              </BootProvider>
            }
          />
          <Route path="/login" element={<p>login page</p>} />
        </Routes>
      </MemoryRouter>
    </StrictMode>,
  );
}

describe('start answer', () => {
  it('clears the visible page and its saved answers when another tab logs out', async () => {
    stubApi((call) => (call.name === 'boot' ? answer : undefined));
    renderShell();
    await screen.findByText('mode USD, demo true');
    const before = answerGeneration();
    fireEvent(window, new StorageEvent('storage', { key: 'wealthview.logout', newValue: '1' }));
    expect(await screen.findByText('login page')).toBeTruthy();
    expect(screen.queryByText('mode USD, demo true')).toBeNull();
    expect(answerGeneration()).toBeGreaterThan(before);
  });

  it('uses the request started before the shell and asks once; a shell mounted later asks again', async () => {
    const calls = stubApi((call) => (call.name === 'boot' ? answer : undefined));
    startBoot();
    const first = renderShell();
    await screen.findByText('mode USD, demo true');
    expect(callsOf(calls, 'boot')).toHaveLength(1);
    expect(onLoad).toHaveBeenLastCalledWith(answer);
    // After a logout and a new login the shell mounts again: a fresh answer, not the one from before.
    first.unmount();
    renderShell();
    await screen.findByText('mode USD, demo true');
    expect(callsOf(calls, 'boot')).toHaveLength(2);
  });

  it('sends a signed-out visitor to the login page', async () => {
    stubApi((call) => (call.name === 'boot' ? Response.json({ error: 'unauthorized', message: 'Login required' }, { status: 401 }) : undefined));
    startBoot();
    renderShell();
    await screen.findByText('login page');
  });

  it('starts the app without the answer when the request fails', async () => {
    stubApi((call) => (call.name === 'boot' ? Response.json({ error: 'internal', message: 'Broken' }, { status: 500 }) : undefined));
    renderShell();
    await screen.findByText('mode CHF, demo false');
  });
});

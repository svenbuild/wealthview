// The browser lock (DESIGN.md 4): closed or out of focus for the time picked in Settings, this browser has to log in
// again. The server ends the login by itself; this part tells it when somebody is looking at the page, and takes the
// numbers off the screen of a page that stayed open. The Android app has a lock of its own (update/appLock.ts).
import { useEffect, useSyncExternalStore } from 'react';
import { LOCK_SECONDS } from '@wealthview/shared';
import { forgetAnswers } from './cache';
import { notifyLogout } from './otherTabs';

/** When any tab was looked at last (ms): a second tab in the background must not end the login of the one in use. */
const SEEN_KEY = 'wealthview.seen';
/** The picked time, for the other tabs and for a start the server does not answer. */
const LOCK_KEY = 'wealthview.lock';
const CHECK_MS = 1000;

export function rememberedLock(): number | null {
  try {
    const stored = Number(localStorage.getItem(LOCK_KEY));
    return LOCK_SECONDS.find((option) => option === stored) ?? null;
  } catch {
    return null;
  }
}

let seconds: number | null = null;
const listeners = new Set<() => void>();

function follow(next: number | null): void {
  seconds = next;
  for (const listener of listeners) listener();
}

export function setBrowserLock(next: number | null): void {
  try {
    if (next === null) localStorage.removeItem(LOCK_KEY);
    else localStorage.setItem(LOCK_KEY, String(next));
  } catch {
    // Blocked storage: the other tabs learn it when they load again.
  }
  follow(next);
}

/** Picked in another tab. */
window.addEventListener('storage', (event) => {
  if (event.key === LOCK_KEY) follow(rememberedLock());
});

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useBrowserLock = () => useSyncExternalStore(subscribe, () => seconds);

const looking = () => !document.hidden && document.hasFocus();

/** Requests of a page nobody looks at do not keep the login alive. */
export const awayHeader = (): Record<string, string> => (seconds !== null && !looking() ? { 'x-wealthview-away': '1' } : {});

function otherTabs(): number {
  try {
    return Number(localStorage.getItem(SEEN_KEY)) || 0;
  } catch {
    return 0;
  }
}

function noteSeen(now: number): void {
  try {
    localStorage.setItem(SEEN_KEY, String(now));
  } catch {
    // Blocked storage: each tab counts for itself.
  }
}

/** Sent without the away header: somebody was here until now. */
const keepLogin = () => void fetch('/api/auth/session', { credentials: 'same-origin', keepalive: true }).catch(() => {});

/** To the login page; the page that was open comes back after it. */
async function lock(): Promise<void> {
  document.documentElement.hidden = true;
  forgetAnswers();
  notifyLogout();
  const ended = fetch('/api/auth/logout', { method: 'POST', credentials: 'same-origin', keepalive: true, headers: { 'content-type': 'application/json' }, body: '{}' });
  // A server that cannot be reached ends the login by itself.
  await Promise.race([ended.catch(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))]);
  const { pathname, search } = window.location;
  window.location.replace(`/login?next=${encodeURIComponent(pathname + search)}`);
}

export function useLockWhenAway(): void {
  const limit = useBrowserLock();
  useEffect(() => {
    if (limit === null) return;
    const limitMs = limit * 1000;
    let seen = Date.now();
    let told = 0;
    let was = looking();
    let locked = false;
    const check = () => {
      if (locked) return;
      const now = Date.now();
      // Looked at again after too long (the computer slept): locked as well.
      if (now - Math.max(seen, otherTabs()) >= limitMs) {
        locked = true;
        void lock();
        return;
      }
      const is = looking();
      const leaves = was && !is;
      was = is;
      if (!is && !leaves) return;
      seen = now;
      noteSeen(now);
      if (leaves || now - told >= limitMs / 3) {
        told = now;
        keepLogin();
      }
    };
    noteSeen(seen);
    const timer = setInterval(check, CHECK_MS);
    window.addEventListener('blur', check);
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('blur', check);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, [limit]);
}

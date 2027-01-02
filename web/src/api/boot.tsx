// What the signed-in app needs before its first page (GET /api/boot: demo flag, display mode, coin logos, views), asked for once
// when the shell mounts instead of one request each. main.tsx starts the request while the script of the shell and the
// page still load.
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router';
import { DEFAULT_MODE, type BootResponse } from '@wealthview/shared';
import { Loading } from '../components/layout/Loading';
import { forgetAnswers } from './cache';
import { ApiError, apiRequest } from './client';
import { rememberMode } from './displayQuery';

/** The app works without the answer: CHF, no demo badge, the bundled logos. Each page reports its own failed request. */
const WITHOUT_ANSWER: BootResponse = { demo: false, displayMode: DEFAULT_MODE, logos: {}, views: { groups: [], priceSources: {}, saved: [] }, newer: null, demoLook: false, lockSeconds: null };

const BootContext = createContext<BootResponse>(WITHOUT_ANSWER);

const LOGOUT_KEY = 'wealthview.logout';

/** Tell other open tabs about an explicit logout. A rejected login in another tab must not close this one. */
export function notifyLogout(): void {
  try {
    localStorage.setItem(LOGOUT_KEY, '1');
    localStorage.removeItem(LOGOUT_KEY);
  } catch {
    // Storage blocked: the server session has still ended.
  }
}

let early: Promise<BootResponse> | null = null;

const loadBoot = () =>
  apiRequest('boot').then((answer) => {
    rememberMode(answer.displayMode);
    return answer;
  });

/** Starts the request before the shell is there (a signed-in page is being opened). */
export function startBoot(): void {
  early = loadBoot();
  // The shell reads the failure; until then it must not count as unhandled.
  early.catch(() => {});
}

/**
 * Loads the answer and renders the shell below once it is there. A 401 sends the user to the login page. `onLoad`
 * gets the answer before anything below renders. It must be a stable function.
 */
export function BootProvider({ onLoad, children }: { onLoad(boot: BootResponse): void; children: ReactNode }) {
  // react-router makes a new `navigate` for every address: kept in a ref, so the answer is asked for once and not
  // again on every page change.
  const navigate = useRef(useNavigate());
  // One request per mounted shell, also when React runs the effect twice (StrictMode): the early one, else a new one.
  const request = useRef<Promise<BootResponse> | null>(null);
  const [boot, setBoot] = useState<BootResponse | null>(null);
  useEffect(() => {
    let active = true;
    function onLogout(event: StorageEvent) {
      if (event.key !== LOGOUT_KEY || event.newValue !== '1') return;
      active = false;
      forgetAnswers();
      setBoot(null);
      navigate.current('/login', { replace: true });
    }
    window.addEventListener('storage', onLogout);
    request.current ??= early ?? loadBoot();
    early = null;
    request.current
      .catch((error: unknown) => {
        if (active && error instanceof ApiError && error.status === 401) navigate.current('/login');
        return WITHOUT_ANSWER;
      })
      .then((answer) => {
        if (!active) return;
        onLoad(answer);
        setBoot(answer);
      });
    return () => {
      window.removeEventListener('storage', onLogout);
      active = false;
    };
  }, [onLoad]);
  if (!boot) return <Loading />;
  return <BootContext.Provider value={boot}>{children}</BootContext.Provider>;
}

export function useBoot(): BootResponse {
  return useContext(BootContext);
}

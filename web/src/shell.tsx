// The signed-in app: its start answer, the display mode and the layout with the navigation around the pages. Its own
// piece of script, so the login page never loads it.
import { Suspense, useEffect } from 'react';
import { Outlet, useLocation } from 'react-router';
import { currenciesOf, type BootResponse, type DisplayMode } from '@wealthview/shared';
import { usePagesAhead } from './api/ahead';
import { BootProvider, useBoot } from './api/boot';
import { setBrowserLock, useLockWhenAway } from './api/browserLock';
import { apiRequest } from './api/client';
import { CurrencyProvider, useCurrency } from './api/currency';
import { feeMode } from './api/displayQuery';
import { keepAhead } from './api/early';
import { useRefreshOnReturn } from './api/refresh';
import { ViewProvider } from './api/views';
import { AppLayout } from './components/layout/AppLayout';
import { PageState } from './components/layout/Page';
import { CurrencyToggle } from './components/layout/Toggles';
import { loadServerLogos, setServerLogos } from './components/logos';
import { LOAD_PAGE } from './routes';
import { SCREENS } from './screens';
import { isAndroidShell } from './update/apkUpdater';

/** The other pages' scripts, once this one is drawn and the browser has nothing to do: a tap then opens a page at once. */
function loadPages(): void {
  const load = () => {
    for (const screen of SCREENS) if (screen.auth) LOAD_PAGE[screen.id]!().catch(() => {});
  };
  if (typeof requestIdleCallback === 'function') requestIdleCallback(load, { timeout: 4000 });
}

/** Everything on screen is of the demo: the page loads anew. */
function LeaveDemo() {
  const leave = async () => {
    await apiRequest('leaveDemo', { body: {} }).catch(() => {});
    window.location.assign('/sources');
  };
  return (
    <button type="button" className="small leave-demo" onClick={() => void leave()}>
      Leave the demo
    </button>
  );
}

/**
 * The server names the overview after fees with the start page (server.ts) and cannot know that this device shows it before
 * fees. Chrome would hand the unused answer to the first request for it, however much later: it is used up at once.
 */
function takePreload(displayMode: DisplayMode): void {
  if (window.location.pathname === '/' && window.location.search === '' && feeMode.get() === 'before') keepAhead('overview', { query: { range: 'ALL', ...currenciesOf(displayMode) } });
}

function Layout() {
  const { mode, setMode, saveFailed } = useCurrency();
  const { demo, demoLook, displayMode } = useBoot();
  useRefreshOnReturn();
  useLockWhenAway();
  useEffect(() => takePreload(displayMode), [displayMode]);
  useEffect(loadPages, []);
  usePagesAhead();
  // Logos the server fetched for held coins (it fetches a new coin's logo after a sync): asked again on page changes,
  // at most every few minutes.
  const { pathname } = useLocation();
  useEffect(() => {
    void loadServerLogos();
  }, [pathname]);
  return (
    <>
      <AppLayout
        screens={SCREENS}
        status={
          demo || saveFailed ? (
            <>
              {demoLook ? <LeaveDemo /> : demo ? <span className="badge">Demo</span> : null}
              {saveFailed ? <span className="error">Currency not saved</span> : null}
            </>
          ) : null
        }
        controls={<CurrencyToggle value={mode} onChange={setMode} />}
      >
        {/* While the script of a page loads. */}
        <Suspense fallback={<PageState loading error={null} quiet />}>
          <Outlet />
        </Suspense>
      </AppLayout>
    </>
  );
}

function SignedIn() {
  return (
    <CurrencyProvider initial={useBoot().displayMode}>
      <ViewProvider>
        <Layout />
      </ViewProvider>
    </CurrencyProvider>
  );
}

/** The icons know the server's logos before the first page renders, so none loads a bundled logo first. */
const keepAnswer = (boot: BootResponse) => {
  setServerLogos(boot.logos);
  setBrowserLock(isAndroidShell() ? null : boot.lockSeconds);
};

export default function Shell() {
  return (
    <BootProvider onLoad={keepAnswer}>
      <SignedIn />
    </BootProvider>
  );
}

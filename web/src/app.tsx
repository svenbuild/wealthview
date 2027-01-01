import { Suspense, useEffect, useState } from 'react';
import { Link, Navigate, Route, Routes, useLocation } from 'react-router';
import { useGlidingLocation } from './components/layout/glide';
import { Loading } from './components/layout/Loading';
import { useLook } from './components/look';
import { MENU_QUERY } from './components/layout/useNarrow';
import { part } from './part';
import { PAGES } from './routes';
import { SCREENS } from './screens';
import { isAndroidShell } from './update/apkUpdater';

/** The signed-in app (shell.tsx) and the update gate; main.tsx starts loading what the opened page needs of them. */
export const { load: loadShell, Component: Shell } = part(() => import('./shell'));
export const { load: loadGate, Component: UpdateGate } = part(() => import('./update/UpdateGate'));

function NotFound() {
  return (
    <section className="card message-card">
      <h1>Page not found</h1>
      <p className="muted">This page doesn't exist. The link may be outdated.</p>
      <Link to="/" className="button primary">
        Go to Overview
      </Link>
    </section>
  );
}

export function App() {
  // Another look: everything that picks a color in a script draws again.
  useLook();
  // The keyboard can shrink only the visible area, or the whole window. Keep the field above it and the tabs.
  useEffect(() => {
    const viewport = window.visualViewport;
    const area = viewport ?? window;
    const reveal = () => {
      if (!window.matchMedia(MENU_QUERY).matches) return;
      const field = document.activeElement;
      if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement)) return;
      const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
      const tabs = field.closest('.sheet') ? null : document.querySelector('.app-tabbar');
      const limit = Math.min(bottom, tabs?.getBoundingClientRect().top ?? bottom);
      if (field.getBoundingClientRect().bottom > limit) field.scrollIntoView({ block: 'center' });
    };
    area.addEventListener('resize', reveal);
    return () => area.removeEventListener('resize', reveal);
  }, []);
  const { search } = useLocation();
  const page = useGlidingLocation();
  // The update gate is for the Android app (and the demo's faked one, `?shell=`): a browser never loads it. Read
  // once, like the gate reads the faked shell.
  const [gated] = useState(() => isAndroidShell() || new URLSearchParams(search).has('shell'));
  const routes = (auth: boolean) =>
    SCREENS.filter((screen) => screen.auth === auth).map((screen) => {
      const Page = PAGES[screen.id]!;
      return <Route key={screen.id} path={screen.path} element={<Page />} />;
    });
  const pages = (
    <Routes location={page}>
      {routes(false)}
      <Route element={<Shell />}>
        {routes(true)}
        {Object.entries(MOVED).map(([path, to]) => (
          <Route key={path} path={path} element={<Moved to={to} />} />
        ))}
        <Route path="*" element={<NotFound />} />
      </Route>
    </Routes>
  );
  // While a piece of the app's script loads.
  return <Suspense fallback={<Loading />}>{gated ? <UpdateGate>{pages}</UpdateGate> : pages}</Suspense>;
}

/** Pages there were before 1.0.35, and where their answer is now. */
const MOVED: Record<string, string> = {
  '/assets': '/investments',
  '/performance': '/investments',
  '/income': '/investments',
  '/fees': '/investments',
  '/risk': '/investments',
  '/history': '/',
  '/cashflows': '/money',
  '/activity': '/transactions',
};

/** An old bookmark: the same range and currency on the new page. */
function Moved({ to }: { to: string }) {
  const { search } = useLocation();
  return <Navigate to={{ pathname: to, search }} replace />;
}

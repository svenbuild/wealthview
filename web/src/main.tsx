import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, matchPath } from 'react-router';
// Base styles first, so the component styles imported by the app build on them.
import './styles/tokens.css';
import './styles/base.css';
import './styles/controls.css';
import { pickedStyle, startLook } from './components/look';
import { startBoot } from './api/boot';
import { startNumbers } from './api/early';
import { App, loadGate, loadShell } from './app';
import { Loading } from './components/layout/Loading';
import { ErrorBoundary } from './components/layout/SystemScreen';
import { arrived } from './part';
import { LOAD_PAGE } from './routes';
import { SCREENS } from './screens';
import { isAndroidShell } from './update/apkUpdater';

// What the opened page needs is asked for at once, side by side: the page's script and, for a signed-in page, the
// shell's script, its start answer and the page's numbers. Left to React, each would start only when the one before
// it had arrived.
const screen = SCREENS.find((item) => matchPath(item.path, window.location.pathname));
const scripts: Promise<unknown>[] = [];
startLook();
if (pickedStyle.get() !== 'plain') scripts.push(import('./styles/looks.css'));
if (screen) scripts.push(LOAD_PAGE[screen.id]!());
if (screen?.auth) {
  startBoot();
  startNumbers(screen, window.location);
  scripts.push(loadShell());
}
if (isAndroidShell()) scripts.push(loadGate());

// A piece of script that is gone from the server: a new version was installed while this tab was open. Loading the
// page again gets the new version (at most once in ten seconds, so a server that is down cannot make the page spin).
window.addEventListener('vite:preloadError', () => {
  const KEY = 'wv-reloaded-at';
  try {
    if (Date.now() - Number(sessionStorage.getItem(KEY)) < 10_000) return;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    return;
  }
  window.location.reload();
});

// The app is drawn once its scripts are there (see part.ts). One that failed is asked for again by the app itself, which
// also shows the failure.
const root = createRoot(document.getElementById('root')!);
root.render(<Loading />);
void arrived(scripts).then(() =>
  root.render(
    <StrictMode>
      <BrowserRouter>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </BrowserRouter>
    </StrictMode>,
  ),
);

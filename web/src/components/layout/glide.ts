// Pages glide: an asset comes in over the page it was opened from and leaves the same way, the next asset or tab comes
// from the side it lies on. Drawn by the browser's view transitions (a picture of the old page moves against the new,
// live one, styles in ui.css); a browser without them, or a system that asks for less motion, changes pages at once.
// Also keeps the place on each page: a page opened by a link starts at its top, going back returns to where it was.
import { useEffect, useLayoutEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { matchPath, NavigationType, useLocation, useNavigationType, type Location } from 'react-router';
import { LOAD_PAGE } from '../../routes';
import { NAV_GROUPS, SCREENS, type Screen } from '../../screens';
import { motionOff } from '../motion';

/** Where the new page comes from. `over`: slides in over the old one; `off`: the old one slides away from it. */
type Glide = 'over' | 'off' | 'next' | 'previous' | 'swipe-next' | 'swipe-previous' | 'fade';

/** State of a link to the asset before or after the shown one. */
export interface SwipeState {
  swipe: 'next' | 'previous';
}

const screenOf = (pathname: string): Screen | undefined => SCREENS.find((screen) => matchPath(screen.path, pathname));

/** Position in the navigation: by destination, then by tab. */
const place = (screen: Screen) => NAV_GROUPS.indexOf(screen.group!) * 100 + SCREENS.indexOf(screen);

export function glideBetween(from: string, to: Pick<Location, 'pathname' | 'state'>): Glide {
  const old = screenOf(from);
  const next = screenOf(to.pathname);
  if (!old?.group || !next?.group) return 'fade';
  const swipe = (to.state as Partial<SwipeState> | null)?.swipe;
  if (old.id === next.id) return swipe === undefined ? 'fade' : `swipe-${swipe}`;
  if (next.id === 'asset-detail') return 'over';
  if (old.id === 'asset-detail') return 'off';
  return place(next) > place(old) ? 'next' : 'previous';
}

/** The page's script is almost always there already; a slow one shows the page's placeholders instead of nothing. */
const SCRIPT_WAIT_MS = 200;

/** Scroll position of each visited page, by its history entry. */
const positions = new Map<string, number>();

/**
 * The location the app draws: the router's own, a moment later when a page glides in. Only another page glides; a new
 * range or an opened sheet (same path) shows at once.
 */
export function useGlidingLocation(): Location {
  const location = useLocation();
  const type = useNavigationType();
  const [shown, setShown] = useState(location);
  const samePage = shown.pathname === location.pathname;
  const atOnce = samePage || typeof document.startViewTransition !== 'function' || motionOff();
  if (shown !== location && atOnce) setShown(location);

  useEffect(() => {
    if (shown.pathname === location.pathname) return;
    let wanted = true;
    const screen = screenOf(location.pathname);
    const script = screen ? LOAD_PAGE[screen.id]!().catch(() => {}) : Promise.resolve();
    void Promise.race([script, new Promise((resolve) => setTimeout(resolve, SCRIPT_WAIT_MS))]).then(() => {
      if (!wanted) return;
      const root = document.documentElement;
      root.dataset.glide = glideBetween(shown.pathname, location);
      const glide = document.startViewTransition(() => flushSync(() => setShown(location)));
      // A newer glide cuts this one short and has set its own direction by then.
      glide.finished.then(() => delete root.dataset.glide, () => {});
      glide.ready.catch(() => {});
    });
    return () => {
      wanted = false;
    };
  }, [location, shown]);

  const page = atOnce ? location : shown;
  useScrollPlace(page, type);
  return page;
}

function useScrollPlace(page: Location, type: NavigationType): void {
  const { pathname, key, hash } = page;
  useLayoutEffect(() => {
    if (history.scrollRestoration) history.scrollRestoration = 'manual';
  }, []);
  // A new page only: a range picked on it must not move it.
  useLayoutEffect(() => {
    // An address with a part of the page (#prices): the page goes there itself.
    if (!hash) window.scrollTo(0, type === NavigationType.Pop ? (positions.get(key) ?? 0) : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pathname]);
  useEffect(() => {
    const note = () => positions.set(key, window.scrollY);
    // A range picked on the page is a new entry of the history at the same place.
    note();
    window.addEventListener('scroll', note, { passive: true });
    return () => window.removeEventListener('scroll', note);
  }, [key]);
}

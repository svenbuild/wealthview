// App shell with the destinations of screens.ts (NAV_GROUPS). Desktop: a slim sidebar with the destinations, the
// setup pages, the display settings and log out. Phones and tablets: a bottom tab bar, and at the top "load everything
// again", the privacy eye and the gear ("More": a sheet with the setup pages, the currency and log out). A page pulled down loads
// everything again. Pages of one destination share a tab row above the page; under it the views, on every page they count for.
// Also loads the stylesheet of all shared components (scoped under .app, see ui.css).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, matchPath, NavLink, useLocation } from 'react-router';
import { useBoot } from '../../api/boot';
import { usePriceSources } from '../../api/views';
import { NAV_GROUPS, type NavGroup, type Screen } from '../../screens';
import 'uplot/dist/uPlot.min.css';
import '../ui.css';
import { Icon, type IconName } from './icons';
import { LogoutButton } from './LogoutButton';
import { OldNumbers, PullToRefresh, RefreshButton, RefreshNote } from './Refresh';
import { Sheet } from './Sheet';
import { PrivacyButton, PrivacyToggle } from './Toggles';
import { MENU_QUERY, useMedia } from './useNarrow';
import { ViewBar } from './Views';

interface AppLayoutProps {
  screens: Screen[];
  /** Status shown next to the brand (demo badge, a failed save). */
  status?: ReactNode;
  /** The display currency, shown in the sidebar and the More sheet. */
  controls?: ReactNode;
  children: ReactNode;
}

/** Without "More", the gear at the top (phones) or the links below them (desktop). Not made while the script loads: screens.ts may come later. */
const destinations = () => NAV_GROUPS.filter((item) => item !== 'More');
/** Money and Plan are about the banks only. */
const WITHOUT_VIEWS: NavGroup[] = ['More', 'Money', 'Plan'];

/** The screen of a URL path (asset detail included). */
function screenAt(screens: Screen[], pathname: string): Screen | undefined {
  return screens.find((screen) => matchPath(screen.path, pathname));
}

/** Where a destination's link leads: its first screen. */
function groupPath(screens: Screen[], group: NavGroup): string {
  return screens.find((screen) => screen.group === group)!.path;
}

function Brand() {
  return (
    <Link to="/" className="app-brand" aria-label="WealthView">
      <img className="app-mark" src="/logo.svg" alt="" width={29} height={13} />
      <span className="app-wordmark">
        Wealth<span>View</span>
      </span>
    </Link>
  );
}

export function AppLayout({ screens, status, controls, children }: AppLayoutProps) {
  const { pathname } = useLocation();
  const current = screenAt(screens, pathname);
  const group = current?.group ?? null;
  const phone = useMedia(MENU_QUERY);
  const priceSources = usePriceSources();
  const { newer } = useBoot();
  // The desktop sidebar lists the More pages itself: their tab row is for phones only.
  const tabs = phone ? screens.filter((screen) => screen.group === group && screen.tab !== null) : [];
  const [sheetPicked, setSheetPicked] = useState(false);
  // On a wide screen there is no sheet: it counts as closed there, so the page is never inert.
  if (sheetPicked && !phone) setSheetPicked(false);
  const sheetOpen = sheetPicked && phone;
  const moreButton = useRef<HTMLButtonElement>(null);
  const closeSheet = () => setSheetPicked(false);
  // A new page closes the sheet; so does a link to the page that is open already (closeSheet on the links).
  const [shownPath, setShownPath] = useState(pathname);
  if (shownPath !== pathname) {
    setShownPath(pathname);
    setSheetPicked(false);
  }
  useEffect(() => {
    if (sheetOpen) document.querySelector<HTMLElement>('#app-more .more-links a')?.focus();
  }, [sheetOpen]);
  // The tab row scrolls sideways on phones: keep the open tab in view (Risk is past the edge at 390px).
  const tabRow = useRef<HTMLElement>(null);
  useEffect(() => {
    tabRow.current?.querySelector<HTMLElement>('a.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pathname]);
  // The browser tab names the page ("Returns | WealthView").
  const title = current?.title;
  useEffect(() => {
    document.title = title ? `${title} | WealthView` : 'WealthView';
  }, [title]);

  const moreLinks = screens
    .filter((screen) => screen.group === 'More')
    .map((screen) => (
      <NavLink key={screen.id} to={screen.path} className="app-more-link" onClick={closeSheet}>
        <Icon name={screen.tab as IconName} />
        <span>{screen.tab}</span>
        {newer && screen.id === 'settings' ? <i className="news-dot" role="img" aria-label="A new version is available" /> : null}
        <Icon name="Chevron" size={16} />
      </NavLink>
    ));

  return (
    <div className={phone ? 'app' : 'app app-desktop'}>
      {phone ? (
        <header className="app-top">
          <Brand />
          <div className="app-status">{status}</div>
          <RefreshButton />
          <PrivacyButton />
          <button
            type="button"
            ref={moreButton}
            className={group === 'More' || sheetOpen ? 'top-button active' : 'top-button'}
            aria-label="More"
            title="More"
            aria-expanded={sheetOpen}
            aria-controls="app-more"
            onClick={() => setSheetPicked((open) => !open)}
          >
            <Icon name="Gear" size={20} />
            {newer ? <i className="news-dot" aria-hidden="true" /> : null}
          </button>
        </header>
      ) : (
        <nav className="app-side" aria-label="Main">
          <div className="app-side-top">
            <Brand />
            <RefreshButton />
          </div>
          {status ? <div className="app-status">{status}</div> : null}
          <ul className="app-side-groups">
            {destinations().map((item) => (
              <li key={item}>
                <Link to={groupPath(screens, item)} className={item === group ? 'app-side-link active' : 'app-side-link'} aria-current={item === group ? 'page' : undefined} onClick={closeSheet}>
                  <Icon name={item} />
                  <span>{item}</span>
                </Link>
              </li>
            ))}
          </ul>
          <div className="app-side-more">{moreLinks}</div>
          <div className="app-side-foot">
            {controls}
            <PrivacyToggle />
            <LogoutButton />
          </div>
        </nav>
      )}

      {/* The open sheet covers the page: the page behind it takes no focus. */}
      <div className="app-main" inert={sheetOpen}>
        {tabs.length > 1 ? (
          <nav className="group-tabs" aria-label={`${group} pages`} ref={tabRow}>
            {tabs.map((screen) => (
              <NavLink key={screen.id} to={screen.path} end>
                {screen.tab}
              </NavLink>
            ))}
          </nav>
        ) : null}
        <PullToRefresh>
          <OldNumbers />
          {group && !WITHOUT_VIEWS.includes(group) ? <ViewBar /> : null}
          <main>{children}</main>
          {group && group !== 'More' && priceSources.length > 0 ? <footer className="app-footer">Prices by {priceSources.join(', ')}</footer> : null}
        </PullToRefresh>
      </div>
      <RefreshNote />

      {phone ? (
        <>
          {sheetOpen ? (
            <Sheet title="More" id="app-more" className="more-sheet" onClose={closeSheet} returnFocus={() => moreButton.current}>
              <nav className="more-links" aria-label="Setup">
                {moreLinks}
              </nav>
              {controls ? <div className="more-group">{controls}</div> : null}
              <div className="more-group">
                <LogoutButton />
              </div>
            </Sheet>
          ) : null}
          <nav className="app-tabbar" aria-label="Main">
            {destinations().map((item) => (
              <Link key={item} to={groupPath(screens, item)} className={item === group && !sheetOpen ? 'app-tab active' : 'app-tab'} aria-current={item === group ? 'page' : undefined}>
                <Icon name={item} />
                <span>{item}</span>
              </Link>
            ))}
          </nav>
        </>
      ) : null}
    </div>
  );
}

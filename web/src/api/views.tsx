// The view the pages show (shared/src/views.ts): all, one of the fixed groups, a saved view, or a selection made with the
// filter on the overview. In memory only: opening the app always shows everything. The saved views come with the app's
// start answer and are the same on every device.
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useLocation } from 'react-router';
import { sameView, type AnalyticsBase, type SavedView, type ViewFilter, type ViewGroup, type ViewItem, type ViewsResponse } from '@wealthview/shared';
import { useBoot } from './boot';
import { apiRequest } from './client';
import { useReloadOnRefresh } from './refresh';

export const ALL_VIEW: ViewFilter = { group: null, without: [] };

export const GROUP_NAMES: Record<ViewGroup, string> = { crypto: 'Crypto', bank: 'Bank', funds: 'Invest' };

/** A link to the bookings of a category, an account or a kind means all of them, whatever view is shown. */
const OF_EVERYTHING = /[?&](category|account|kind)=/;

/** Away for this long, coming back counts as opening the app again. */
const FORGET_MS = 10 * 60_000;

interface ViewState extends ViewsResponse {
  view: ViewFilter;
  /** Names on screen of what was taken out by hand. */
  labels: Partial<Record<ViewItem, string>>;
  /** `labels`: names of the things the view leaves out, for a view that has no name yet. */
  show(view: ViewFilter, labels?: ViewState['labels']): void;
  setViews(views: ViewsResponse): void;
}

const ViewContext = createContext<ViewState>({ view: ALL_VIEW, labels: {}, groups: [], priceSources: {}, saved: [], show: () => {}, setViews: () => {} });

export function ViewProvider({ children }: { children: ReactNode }) {
  const boot = useBoot();
  const [views, setViews] = useState(boot.views);
  const [shown, setShown] = useState<Pick<ViewState, 'view' | 'labels'>>({ view: ALL_VIEW, labels: {} });
  const show = useCallback((view: ViewFilter, labels: ViewState['labels'] = {}) => setShown((before) => ({ view, labels: { ...before.labels, ...labels } })), []);
  const { pathname, search, key } = useLocation();
  const [been, setBeen] = useState({ pathname, keys: [key] });
  const isNew = !been.keys.includes(key);
  // While rendering: the list never asks for the old view first. Not on the way back, and not for a filter picked in the list.
  if (isNew || pathname !== been.pathname) {
    setBeen({ pathname, keys: isNew ? [...been.keys, key] : been.keys });
    if (isNew && pathname !== been.pathname && pathname === '/transactions' && OF_EVERYTHING.test(search)) setShown((before) => ({ ...before, view: ALL_VIEW }));
  }
  // A source added meanwhile can bring a new group, another device a new view.
  useReloadOnRefresh(useCallback(() => void apiRequest('views').then(setViews, () => {}), []));
  useEffect(() => {
    let left = Date.now();
    const seen = () => {
      if (document.hidden) left = Date.now();
      else if (Date.now() - left >= FORGET_MS) show(ALL_VIEW);
    };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [show]);
  const value = useMemo(() => ({ ...views, ...shown, show, setViews }), [views, shown, show]);
  return <ViewContext.Provider value={value}>{children}</ViewContext.Provider>;
}

export const useViews = () => useContext(ViewContext);

/** Who the prices of the view on screen come from; empty: it has none. */
export function usePriceSources(): string[] {
  const { view, priceSources } = useViews();
  const shown = view.group ? priceSources[view.group] : Object.values(priceSources).flat();
  return [...new Set(shown)].sort();
}

/** Names shown in full; of more only how many. */
const NAMES_SHOWN = 2;

/** "All", "Crypto", "Without BTC", "Crypto without BTC, ETH and 3 more", or the name it was saved under. */
export function viewName(view: ViewFilter, saved: SavedView[], labelOf: (item: ViewItem) => string): string {
  const known = saved.find((item) => sameView(item, view));
  if (known) return known.name;
  const group = view.group ? GROUP_NAMES[view.group] : null;
  if (view.without.length === 0) return group ?? 'All';
  // The answer lists them in this order too.
  const names = [...view.without].sort().slice(0, NAMES_SHOWN).map(labelOf).join(', ');
  const more = view.without.length - NAMES_SHOWN;
  return `${group ? `${group} without` : 'Without'} ${names}${more > 0 ? ` and ${more} more` : ''}`;
}

/** The name of the view an answer is of; null: of everything. The page names its numbers by it, never by the last tap. */
export function answerViewName({ view }: Pick<AnalyticsBase, 'view'>, saved: SavedView[]): string | null {
  if (!view) return null;
  const labels = new Map(view.without.map((item) => [item.key, item.label]));
  return viewName({ group: view.group, without: view.without.map((item) => item.key) }, saved, (item) => labels.get(item)!);
}

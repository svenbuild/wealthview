// The numbers a tap leads to next, asked for while nothing else happens: the other views and ranges of the overview, and
// the other pages. A tap then shows them at once, and the page asks once more as it always does (useApi). One request at
// a time, so a tap never waits behind a row of them. Started again after a change was saved (which forgets every answer)
// and when the numbers are loaded again; an answer that is still the same is not sent again (304).
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { PRESET_RANGES, viewQuery, type RangeQuery, type TransactionsQuery, type ViewFilter, type ViewGroup } from '@wealthview/shared';
import { answerGeneration, onForget } from './cache';
import { ApiError } from './client';
import { feeQuery, moneyQuery, operationsQuery } from './displayQuery';
import { renewAhead, type Request } from './early';
import { useRangeQuery } from './query';
import { lastRefresh, useRefreshVersion } from './refresh';
import { ALL_VIEW, useViews } from './views';

/** The page just opened, or the change just saved, goes first. */
const PAUSE_MS = 300;

/** What the next tap can ask for, the likeliest first. `shown`: what the page on screen asks for. */
export function nextRequests(pathname: string, shown: RangeQuery, view: ViewFilter, groups: ViewGroup[]): Request[] {
  const { currency, priceCurrency, fees = 'after' } = shown;
  // Answers are kept by the exact question: in the order useRangeQuery writes it.
  const query = (range: RangeQuery['range'], of: ViewFilter): RangeQuery => ({ range, currency, priceCurrency, ...viewQuery(of), ...feeQuery(fees) });
  const onOverview = pathname === '/' && shown.range !== 'custom';
  const range = onOverview ? shown.range : 'ALL';
  const views = [view, ALL_VIEW, ...groups.map((group) => ({ group, without: [] }))];
  return [
    ...views.map((of): Request => ['overview', { query: query(range, of) }]),
    ['investments', { query: query('ALL', view) }],
    ['money', { query: moneyQuery({ currency }) }],
    ['assets', { query: { currency, group: 'bank' } }],
    ['unknownShops', {}],
    ['plan', {}],
    ['operations', { query: operationsQuery(currency!, viewQuery(view)) }],
    ...(onOverview ? PRESET_RANGES.map((other): Request => ['overview', { query: query(other, view) }]) : []),
  ];
}

const savesData = () => (navigator as { connection?: { saveData?: boolean } }).connection?.saveData === true;

/** Asks `requests` one after the other while nothing else happens, and again after a change or a refresh. */
function useAhead(requests: Request[]): void {
  const version = useRefreshVersion();
  const generation = useSyncExternalStore(onForget, answerGeneration);
  const wanted = JSON.stringify(requests);
  // react-router makes a new one for every address.
  const navigate = useRef(useNavigate());
  useEffect(() => {
    if (typeof requestIdleCallback !== 'function' || savesData()) return;
    let active = true;
    let idle = 0;
    const askAll = async () => {
      try {
        for (const [name, input] of JSON.parse(wanted) as Request[]) {
          if (!active || document.hidden) return;
          await renewAhead(name, input, lastRefresh());
        }
      } catch (error) {
        // Logged out elsewhere: to the login, like the page itself. Anything else can wait for the page that needs it.
        if (error instanceof ApiError && error.status === 401) navigate.current('/login');
      }
    };
    const timer = setTimeout(() => (idle = requestIdleCallback(() => void askAll(), { timeout: 2000 })), PAUSE_MS);
    return () => {
      active = false;
      clearTimeout(timer);
      cancelIdleCallback(idle);
    };
  }, [wanted, version, generation]);
}

/** For the shell: the other views, ranges and pages. */
export function usePagesAhead(): void {
  const { pathname } = useLocation();
  const { query } = useRangeQuery();
  const { view, groups } = useViews();
  useAhead(nextRequests(pathname, query, view, groups));
}

/** An asset is the largest answer: only those a tap leads to most likely. */
const MOST_ASSETS = 6;

/** For a list of assets: the pages of the first ones, over the whole time like its links. */
export function useAssetsAhead(assetIds: string[]): void {
  const { query } = useRangeQuery();
  const { from: _from, to: _to, ...rest } = query;
  useAhead(assetIds.slice(0, MOST_ASSETS).map((assetId) => ['assetDetail', { params: { assetId }, query: { ...rest, range: 'ALL' } }]));
}

/** For the bars of a month: the operations behind them, by the addresses of their links. */
export function useOperationsAhead(links: TransactionsQuery[]): void {
  const { query } = useRangeQuery();
  useAhead(links.map((link) => ['operations', { query: operationsQuery(query.currency!, link) }]));
}

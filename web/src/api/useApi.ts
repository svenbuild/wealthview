import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import type { ApiTypes, RangeQuery, RouteName } from '@wealthview/shared';
import { answerGeneration, cachedAnswer, keepEqualParts, KEPT_ROUTES, rememberAnswer, type TaggedAnswer } from './cache';
import { againIn, ApiError, taggedRequest, unreachable, type ApiInput } from './client';
import { takeEarly } from './early';
import { noteReach, useRefreshVersion } from './refresh';

export interface ApiState<T> {
  data: T | null;
  error: Error | null;
  loading: boolean;
  /** The server gave the shown answer since the page asked; false while an answer kept from before shows. */
  confirmed: boolean;
  reload(): void;
  /** Shows (and keeps) the answer of a change that carries the whole new state: no second request. */
  show(data: T): void;
}

/**
 * Loads a GET route and reloads when the input changes. A 401 sends the user to the login page.
 * On the display pages (KEPT_ROUTES) the last answer of the same request (api/cache.ts) shows at once while the fresh
 * one loads, and a reload keeps the shown answer until the new one arrives: `loading` is true only while nothing can
 * be shown. Without a connection a shown answer stays too. Every other route drops its data while loading, so `loading` means no answer from the server yet.
 */
export function useApi<N extends RouteName>(name: N, input: Omit<ApiInput<N>, 'body' | 'signal'> = {}): ApiState<ApiTypes[N]['response']> {
  const navigate = useNavigate();
  const key = JSON.stringify(input);
  const [version, setVersion] = useState(0);
  // "Load everything again": a page that only shows numbers asks once more. Forms never lose what they hold.
  const refreshed = useRefreshVersion();
  const refresh = KEPT_ROUTES.has(name) ? refreshed : 0;
  const [state, setState] = useState<{ data: ApiTypes[N]['response'] | null; error: Error | null; loading: boolean; confirmed: boolean }>(() => {
    // An answer kept from the last visit shows with the first drawing already, not after a loading state.
    const cached = KEPT_ROUTES.has(name) ? (cachedAnswer(`${name} ${key}`) as TaggedAnswer<ApiTypes[N]['response']> | undefined) : undefined;
    return { data: cached?.data ?? null, error: null, loading: cached === undefined, confirmed: false };
  });

  /** The request whose answer is shown: a reload of it keeps the answer, other input never shows it. */
  const shownKey = useRef<string | null>(null);
  const running = useRef<AbortController | null>(null);
  const triedAgain = useRef(false);
  /** Whether an answer is shown (a reload after an error shows the loading state again). */
  const shownData = useRef(false);
  shownData.current = state.data !== null;

  useEffect(() => {
    const requestInput = JSON.parse(key) as Omit<ApiInput<N>, 'body' | 'signal'>;
    // At the start of the app this very request may be running already.
    const early = takeEarly(name, requestInput);
    const controller = early?.controller ?? new AbortController();
    running.current = controller;
    const kept = KEPT_ROUTES.has(name);
    const cacheKey = `${name} ${key}`;
    const since = answerGeneration();
    const asked = Date.now();
    const cached = kept ? (cachedAnswer(cacheKey) as TaggedAnswer<ApiTypes[N]['response']> | undefined) : undefined;
    const reloading = kept && shownKey.current === cacheKey;
    shownKey.current = cacheKey;
    if (cached !== undefined) setState((shown) => (shown.data === cached.data ? shown : { data: cached.data, error: null, loading: false, confirmed: false }));
    // New input (e.g. another currency or range) without a kept answer: drop the old data, so it is never shown under
    // the new choice.
    // Tried again while the server is away: what the page says about it stays meanwhile.
    else if (!reloading || !shownData.current) setState((shown) => (triedAgain.current ? shown : { data: null, error: null, loading: true, confirmed: false }));
    triedAgain.current = false;
    const request = (early?.answer as Promise<TaggedAnswer<ApiTypes[N]['response']>> | undefined) ?? taggedRequest(name, { ...requestInput, signal: controller.signal }, cached);
    request
      .then((answer) => {
        // An answer of a replaced request (other input, or a reload after a change) is never shown.
        if (controller.signal.aborted) return;
        const data = kept ? keepEqualParts(cached?.data, answer.data) : answer.data;
        if (kept) {
          rememberAnswer(cacheKey, { data, etag: answer.etag }, since, asked);
          noteReach(cacheKey, null);
        }
        setState((shown) => (shown.data === data && shown.confirmed ? shown : { data, error: null, loading: false, confirmed: true }));
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) navigate('/login');
        const failed = { data: null, error: error instanceof Error ? error : new Error(String(error)), loading: false, confirmed: false };
        // The server cannot be reached for now: numbers on screen are better than none. The page says that they are the
        // last ones and asks again until it can (api/refresh.ts).
        const away = kept && unreachable(error);
        if (kept) noteReach(cacheKey, !away ? null : shownData.current ? 'old' : 'missing');
        if (!away || !shownData.current) setState(failed);
        // Nothing on screen yet, on any page: tried again soon, until the server is back.
        if (unreachable(error) && !shownData.current) {
          again = setTimeout(() => {
            triedAgain.current = true;
            setVersion((value) => value + 1);
          }, againIn());
        }
      });
    let again: ReturnType<typeof setTimeout> | undefined;
    return () => {
      controller.abort();
      clearTimeout(again);
    };
  }, [name, key, version, refresh, navigate]);

  // Gone from the screen: nothing old is shown of it any more.
  useEffect(() => () => noteReach(`${name} ${key}`, null), [name, key]);

  const reload = useCallback(() => setVersion((value) => value + 1), []);
  const show = useCallback(
    (data: ApiTypes[N]['response']) => {
      // Asked before the change: its answer would bring the old state back.
      running.current?.abort();
      if (KEPT_ROUTES.has(name)) rememberAnswer(`${name} ${key}`, { data, etag: null }, answerGeneration());
      setState({ data, error: null, loading: false, confirmed: true });
    },
    [name, key],
  );
  return { ...state, reload, show };
}

/**
 * useApi for a page of numbers whose input changes in place (range, currency): the last answer stays until the new one is
 * there, so the numbers can count and the lines can move to it instead of a blank page in between. The page writes the
 * answer's own range and currency, never those just picked. `waiting`: the answer shown is still the one before. It also
 * stays, as an old one, when the server cannot be reached for the new one.
 */
export function useSteadyApi<N extends RouteName>(name: N, input: Omit<ApiInput<N>, 'body' | 'signal'> = {}): ApiState<ApiTypes[N]['response']> & { waiting: boolean; held: boolean } {
  const state = useApi(name, input);
  // Under another currency or view than the picked one, or with fees instead of without, numbers that stay for long would be misread.
  const { currency, priceCurrency, group, without, fees } = (input.query ?? {}) as RangeQuery;
  const picked = JSON.stringify([currency, priceCurrency, group, without, fees]);
  const [last, setLast] = useState({ data: state.data, picked });
  if (state.data !== null && state.data !== last.data) setLast({ data: state.data, picked });
  // `held`: old, and kept while the request is tried again, until an answer or another error comes.
  const [held, setHeld] = useState(false);
  const holding = last.data !== null && last.picked === picked && state.data === null && (state.error ? unreachable(state.error) : held);
  if (holding !== held) setHeld(holding);
  useEffect(() => {
    if (!holding) return;
    noteReach(`${name} before`, 'old');
    return () => noteReach(`${name} before`, null);
  }, [name, holding]);
  const error = holding ? null : state.error;
  const data = state.data ?? (error ? null : last.data);
  return { ...state, error, data, loading: data === null && state.loading, waiting: state.data === null && data !== null, held: holding };
}

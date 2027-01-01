// The numbers of the page being opened, asked for together with the start answer (boot.tsx) while the scripts still
// load. The page's useApi takes over the running request when it asks for exactly the same; otherwise it asks itself.
import { matchRoutes } from 'react-router';
import { currenciesOf, type ApiTypes, type RangeQuery, type RouteName } from '@wealthview/shared';
import { answerGeneration, cachedAnswer, rememberAnswer, type TaggedAnswer } from './cache';
import { apiUrl, taggedRequest, type ApiInput } from './client';
import type { Screen } from '../screens';
import { accountQuery, bookingsQuery, ensureMark, feeMode, feeQuery, modeOf, moneyQuery, rangeQueryOf, rememberedMode, signedOutMark } from './displayQuery';

type GetInput<N extends RouteName> = Omit<ApiInput<N>, 'body' | 'signal'>;
export type Request = { [N in RouteName]: [name: N, input: GetInput<N>] }[RouteName];

/** What the display pages ask for when they open (early.test.tsx compares it with what they really ask for). */
const FIRST_REQUESTS: Record<string, (query: RangeQuery, params: Record<string, string | undefined>) => Request[]> = {
  overview: (query) => [['overview', { query }], ['sources', {}]],
  investments: (query) => [['investments', { query }]],
  money: (query) => [['money', { query: moneyQuery(query) }], ['assets', { query: { currency: query.currency, group: 'bank' } }]],
  plan: () => [['plan', {}]],
  'asset-detail': (query, { assetId = '' }) => [['assetDetail', { params: { assetId }, query }]],
  account: (query, { accountId = '', assetId = '' }) => [['accountDetail', { params: { accountId, assetId }, query: accountQuery(query) }], ['operations', { query: bookingsQuery(accountId, assetId, query) }]],
};

export interface RunningRequest {
  answer: Promise<TaggedAnswer>;
  controller: AbortController;
}

/** An older one is not used: the phone may have slept while the scripts were loading. */
const MAX_AGE_MS = 30_000;

const early = new Map<string, RunningRequest & { since: number; at: number; mark: string }>();

/** Starts the requests of a screen, in the display mode of the last start (a guess: the real one comes with boot). */
export function startNumbers(screen: Screen, { pathname, search }: { pathname: string; search: string }): void {
  const saved = rememberedMode();
  const mark = saved && ensureMark();
  if (!saved || !mark) return;
  const searchParams = new URLSearchParams(search);
  const query = { ...rangeQueryOf(searchParams, currenciesOf(modeOf(searchParams, saved))), ...feeQuery(feeMode.get()) };
  // matchRoutes reads the address like the page's useParams (decoded).
  const params = matchRoutes([{ path: screen.path }], pathname)?.[0]?.params ?? {};
  for (const [name, input] of FIRST_REQUESTS[screen.id]?.(query, params) ?? []) startRequest(name, input, mark);
}

function startRequest<N extends RouteName>(name: N, input: GetInput<N>, mark: string): void {
  const url = apiUrl(name, input);
  const controller = new AbortController();
  const answer = taggedRequest(name, { ...input, signal: controller.signal } as ApiInput<N>);
  const request = { answer, controller, since: answerGeneration(), at: Date.now(), mark };
  early.set(url, request);
  // Failed before the page asks (e.g. the network was just coming back): the page asks itself. Once taken over, the
  // page reports the failure.
  answer.catch(() => {
    if (early.get(url) === request) early.delete(url);
  });
}

/** What the next tap shows, asked for as the finger comes down: the answer is on its way before the page opens. */
export function askAhead<N extends RouteName>(name: N, input: GetInput<N>): void {
  const mark = ensureMark();
  if (!mark || cachedAnswer(`${name} ${JSON.stringify(input)}`) !== undefined || early.has(apiUrl(name, input))) return;
  startRequest(name, input, mark);
}

/** Keeps an answer for later (the coins a swipe away), unless one is kept already. A failure is no news: the page asks itself. */
export function keepAhead<N extends RouteName>(name: N, input: GetInput<N>): void {
  const key = `${name} ${JSON.stringify(input)}`;
  if (cachedAnswer(key) !== undefined) return;
  const since = answerGeneration();
  taggedRequest(name, input as ApiInput<N>).then(
    (answer) => rememberAnswer(key, answer, since),
    () => {},
  );
}

/** The refresh (api/refresh.ts) each answer was asked for in last. */
const renewed = new Map<string, number>();

/**
 * Like keepAhead, and an answer kept from before the refresh `version` is asked for again. Resolves when the answer is there;
 * false: the server could not be asked, or refused.
 */
export async function renewAhead<N extends RouteName>(name: N, input: GetInput<N>, version: number): Promise<boolean> {
  const key = `${name} ${JSON.stringify(input)}`;
  const held = cachedAnswer(key) as TaggedAnswer<ApiTypes[N]['response']> | undefined;
  if (held !== undefined && renewed.get(key) === version) return true;
  const since = answerGeneration();
  try {
    rememberAnswer(key, await taggedRequest(name, input as ApiInput<N>, held), since);
  } catch {
    return false;
  }
  renewed.set(key, version);
  return true;
}

/**
 * The running request for exactly this address, once. Not after a change was sent, a 401 came, any tab logged out or the
 * browser's storage was cleared since its start. Asked for anything else, the page is another one than guessed: what is
 * left is stopped, so it never shows up later.
 */
export function takeEarly<N extends RouteName>(name: N, input: GetInput<N>): RunningRequest | null {
  if (early.size === 0) return null;
  const url = apiUrl(name, input);
  const request = early.get(url);
  if (request?.since === answerGeneration() && Date.now() - request.at < MAX_AGE_MS && request.mark === signedOutMark()) {
    early.delete(url);
    return request;
  }
  for (const { controller } of early.values()) controller.abort();
  early.clear();
  return null;
}

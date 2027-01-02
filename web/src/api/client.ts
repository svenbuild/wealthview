// Typed API client: one function for every route of the shared route table.
import { API_ROUTES, buildPath, buildQuery, type ApiTypes, type RouteName } from '@wealthview/shared';
import { forgetAnswers, type TaggedAnswer } from './cache';
import { awayHeader } from './browserLock';
import { noteSignedOut } from './displayQuery';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export interface ApiInput<N extends RouteName> {
  params?: ApiTypes[N]['params'];
  query?: ApiTypes[N]['query'];
  body?: ApiTypes[N]['body'];
  signal?: AbortSignal;
}

export function apiUrl<N extends RouteName>(name: N, input: Pick<ApiInput<N>, 'params' | 'query'> = {}): string {
  const route = API_ROUTES[name];
  return buildPath(route.path, input.params as Record<string, string> | undefined) + buildQuery(input.query ?? {});
}

export async function apiRequest<N extends RouteName>(name: N, input: ApiInput<N> = {}): Promise<ApiTypes[N]['response']> {
  return (await taggedRequest(name, input)).data;
}

/** The answers of a proxy whose server is away. */
const AWAY = [502, 503, 504];

/** No answer at all, or the one of a proxy whose server is away. */
export const unreachable = (error: unknown) => !(error instanceof ApiError) || AWAY.includes(error.status);

/** Since when no request reaches the server; null: the last one did. */
let awaySince: number | null = null;
/** An update restarts the server: it is back within this time. */
export const RESTART_MS = 2 * 60_000;
/** How soon a request that did not reach the server is tried again. */
export const againIn = () => (awaySince !== null && Date.now() - awaySince >= RESTART_MS ? 30_000 : 4000);

export const RESTARTING = 'WealthView is restarting, back in a moment';
/** Away for a short time only, and not because the device is offline. */
export const isRestarting = () => navigator.onLine !== false && awaySince !== null && Date.now() - awaySince < RESTART_MS;
/** Said in plain words, and at first calmly. */
function awayError(status: number): ApiError {
  awaySince ??= Date.now();
  const text = navigator.onLine === false ? 'You are offline. The page loads as soon as you\'re back online.' : isRestarting() ? RESTARTING : 'WealthView can\'t be reached. This page keeps trying automatically.';
  return new ApiError(status, 'away', text);
}

/** Starting a sync changes nothing yet, and every shown answer is asked for again after it. */
const STARTS_SYNC: ReadonlySet<RouteName> = new Set<RouteName>(['syncAll', 'syncSource']);

/**
 * apiRequest with the answer's ETag. `held`: the last answer of the same GET request. The server then sends a new one
 * only if it differs, else (304) the result is `held` itself. The caller's own reference counts, so an answer forgotten
 * while the request ran is still there, and it is what the server would have sent.
 */
export async function taggedRequest<N extends RouteName>(
  name: N,
  input: ApiInput<N>,
  held?: TaggedAnswer<ApiTypes[N]['response']>,
): Promise<TaggedAnswer<ApiTypes[N]['response']>> {
  const route = API_ROUTES[name];
  // Every non-GET request is JSON ({} when the route has no body), see RouteSpec; a file (the Kursliste upload) goes
  // as it is, as a zip.
  const hasBody = route.method !== 'GET';
  const file = input.body instanceof Blob ? input.body : null;
  // A change may be saved even if its answer never arrives (dropped connection): no kept answer is trusted from now on.
  const changes = route.method !== 'GET' && !STARTS_SYNC.has(name);
  if (changes) forgetAnswers();
  const response = await fetch(apiUrl(name, input), {
    method: route.method,
    credentials: 'same-origin',
    headers: {
      accept: 'application/json',
      ...awayHeader(),
      ...(hasBody ? { 'content-type': file ? 'application/zip' : 'application/json' } : {}),
      ...(held?.etag ? { 'if-none-match': held.etag } : {}),
    },
    body: file ?? (hasBody ? JSON.stringify(input.body ?? {}) : undefined),
    signal: input.signal,
  }).catch((error: unknown) => {
    // Also when the answer is lost: reads that ran meanwhile may hold the data from before the change.
    if (changes) forgetAnswers();
    throw input.signal?.aborted ? error : awayError(503);
  });
  const refused = response.ok || response.status === 304 ? null : ((await response.json().catch(() => null)) as { error?: string; message?: string } | null);
  // A proxy has no words of ours: the server itself is away.
  if (AWAY.includes(response.status) && !refused?.message) throw awayError(response.status);
  awaySince = null;
  // After a change, or with an ended session, no kept answer is trusted (reads that ran meanwhile are not kept either).
  if (changes || response.status === 401) forgetAnswers();
  // Signed out: the next start asks for no numbers ahead of the login.
  if (response.status === 401 || (name === 'logout' && response.ok)) noteSignedOut();
  if (response.status === 304 && held) return held;
  if (!response.ok) throw new ApiError(response.status, refused?.error ?? 'http_error', refused?.message ?? `HTTP ${response.status}`);
  const data = await (route.body === 'csv' ? response.text() : route.body === 'binary' ? response.blob() : response.json());
  return { data: data as ApiTypes[N]['response'], etag: response.headers.get('etag') };
}

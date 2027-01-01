// "Load everything again" (the round arrow, pulling the page down): every source syncs, then every number on screen is
// asked for once more. Module state like the other switches of the app, so the button, the pull and the pages see the
// same run. Coming back to the app after a while loads the numbers again too, without a sync.
import { useEffect, useRef, useSyncExternalStore } from 'react';
import { againIn, apiRequest, unreachable } from './client';

interface RefreshState {
  busy: boolean;
  /** What the last run ended with, for a short note; null while one runs. */
  result: string | null;
  /** Numbers on screen are the last known ones: the server cannot be reached. */
  old: boolean;
  /** Something on screen could not be asked for: worth another try soon. */
  away: boolean;
  /** Goes up whenever the numbers on screen should be asked for again. */
  version: number;
}

let state: RefreshState = { busy: false, result: null, old: false, away: false, version: 0 };
/** When `version` went up last (ms): answers from before are old. */
let refreshedAt = 0;
const listeners = new Set<() => void>();

function change(next: Partial<RefreshState>): void {
  if (next.version !== undefined) refreshedAt = Date.now();
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const useRefreshState = () => useSyncExternalStore(subscribe, () => state);
export const lastRefresh = () => refreshedAt;
export const useRefreshVersion = () => useSyncExternalStore(subscribe, () => state.version);

/** Runs `reload` for every refresh after the first render (requests that keep their answer on screen meanwhile). */
export function useReloadOnRefresh(reload: () => void): void {
  const version = useRefreshVersion();
  const seen = useRef(version);
  useEffect(() => {
    if (seen.current === version) return;
    seen.current = version;
    reload();
  }, [version, reload]);
}

const loadAgain = () => change({ version: state.version + 1 });

/** A sync usually takes a second or two: looked at soon, then less often. */
const WAITS_MS = [400, 600, 1000, 1000, 2000, 3000, 4000, 5000, 5000];
/** A longer one (a first import) goes on by itself, and Sources shows its progress. */
const LONG_WAIT_MS = [5000];

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits for the running syncs; the names of the sources that failed, or null when some still run at the end. `seen`: how
 * many ran when it was asked last.
 */
async function syncsDone(waits: number[], seen: { running: number }): Promise<string[] | null> {
  for (const wait of waits) {
    await pause(wait);
    const { sources } = await apiRequest('sources');
    // The numbers of a quick source do not wait for a slow one (a blockchain can take minutes).
    const running = sources.filter((source) => source.status === 'syncing').length;
    if (running > 0 && running < seen.running) loadAgain();
    seen.running = running;
    // "waiting": the last sync failed, and the source asked for a pause before the next one.
    if (sources.every((source) => source.status !== 'syncing')) return sources.filter((source) => source.status === 'error' || source.status === 'waiting').map((source) => source.name);
  }
  return null;
}

let following = false;

/** Loads the numbers on screen again once no sync runs any more, however long that takes. */
export async function reloadAfterSyncs(): Promise<void> {
  if (following) return;
  following = true;
  const seen = { running: 0 };
  for (let waits = WAITS_MS, done = false; !done; waits = LONG_WAIT_MS) {
    // A lost question is asked again; signed out, the pages below say so.
    done = await syncsDone(waits, seen).then((failed) => failed !== null, (error: unknown) => !unreachable(error));
  }
  following = false;
  loadAgain();
}

const FOLLOWING = 'Still syncing. The numbers will update shortly.';
const UNREACHABLE = 'WealthView can\'t reach its server right now';

/** Syncs every source and loads the numbers on screen again. A second call while it runs does nothing. */
export async function refreshAll(): Promise<void> {
  if (state.busy) return;
  change({ busy: true, result: null });
  let result: string;
  let started = false;
  try {
    await apiRequest('syncAll', { body: {} });
    started = true;
    // Also when it started none: they may all be running already.
    const failed = await syncsDone(WAITS_MS, { running: Infinity });
    result = failed === null ? FOLLOWING : failed.length > 0 ? `${failed.join(', ')} could not sync` : 'Everything is up to date';
    if (failed === null) void reloadAfterSyncs();
  } catch (error) {
    // The syncs run although one question about them was lost: asked again until they are done.
    const goesOn = started && unreachable(error);
    result = goesOn ? FOLLOWING : UNREACHABLE;
    if (goesOn) void reloadAfterSyncs();
  }
  // Beside old numbers nothing is up to date yet: that they load says it.
  change({ busy: false, result: state.old && result !== UNREACHABLE ? null : result, version: state.version + 1 });
}

/** The requests the server could not be reached for: `old`, their last numbers are on screen; `missing`, there are none. */
const lost = new Map<string, 'old' | 'missing'>();

/** Notes how the last try of a request went; null: answered, or not on screen any more. */
export function noteReach(request: string, how: 'old' | 'missing' | null): void {
  if (how) lost.set(request, how);
  else lost.delete(request);
  const away = lost.size > 0;
  const old = [...lost.values()].includes('old');
  // "Cannot reach" only answers a try while the line about old numbers stands there already; "up to date" fits no old ones.
  const result = (state.result === UNREACHABLE ? old && state.old : !old) ? state.result : null;
  if (state.away !== away || state.old !== old || state.result !== result) change({ away, old, result });
}

/** Away for this long, the numbers are worth asking for again. */
const AWAY_MS = 60_000;

/** The numbers load again when the user comes back to the app after a while, and when the connection or the server does. */
export function useRefreshOnReturn(): void {
  const waiting = useRefreshState().away;
  useEffect(() => {
    if (!waiting) return;
    // Soon while it only restarts, later more rarely.
    let timer = setTimeout(function again() {
      loadAgain();
      timer = setTimeout(again, againIn());
    }, againIn());
    return () => clearTimeout(timer);
  }, [waiting]);
  useEffect(() => {
    let left = Date.now();
    const seen = () => {
      if (document.hidden) left = Date.now();
      else if (Date.now() - left >= AWAY_MS) loadAgain();
    };
    document.addEventListener('visibilitychange', seen);
    window.addEventListener('online', loadAgain);
    return () => {
      document.removeEventListener('visibilitychange', seen);
      window.removeEventListener('online', loadAgain);
    };
  }, []);
}

// Quiet polling: reloads a request every few seconds while something runs (a sync). A failed reload is retried at the
// same pace without a word; only several failures in a row count as an error, told in plain words. One dropped
// request (the phone switching networks, a server restart) never shows a red line.
import { useEffect, useRef, useState } from 'react';
import type { ApiState } from './useApi';

export const POLL_MS = 5000;
/**
 * The first waits after polling starts: a usual sync is done within a second or two, so the page looks after 0.5, 1, 2,
 * 3 and 5 s, then every POLL_MS.
 */
const FIRST_POLLS_MS = [500, 500, 1000, 1000, 2000];
/** Failures in a row before the page shows an error. */
const QUIET_FAILURES = 3;

interface Track<T> {
  error: Error | null;
  data: T | null;
  failures: number;
  /** The last failure, kept while a retry runs, so a shown error does not blink away and back. */
  lastError: Error | null;
}

/**
 * Wraps the state of a kept request (useKeptApi: the last answer stays while reloading). While `active`, or after a
 * failure, it reloads every POLL_MS, sooner at first (FIRST_POLLS_MS). The returned state hides errors until
 * QUIET_FAILURES in a row and keeps showing "loading" while the first answer is still being retried.
 */
export function usePolling<T>(state: ApiState<T>, active: boolean): ApiState<T> {
  const [track, setTrack] = useState<Track<T>>({ error: state.error, data: state.data, failures: state.error ? 1 : 0, lastError: state.error });
  let { failures, lastError } = track;
  if (track.error !== state.error || track.data !== state.data) {
    // A new answer resets the count, a new error adds one; the moment between them (loading) changes nothing.
    if (state.data !== null && state.data !== track.data) {
      failures = 0;
      lastError = null;
    } else if (state.error !== null && state.error !== track.error) {
      failures += 1;
      lastError = state.error;
    }
    setTrack({ error: state.error, data: state.data, failures, lastError });
  }

  const { reload, loading } = state;
  const retrying = failures > 0;
  /** Reloads since `active` began. */
  const polls = useRef(0);
  useEffect(() => {
    if (!active) polls.current = 0;
    if ((!active && !retrying) || loading) return;
    // A failure is never retried early; once the error is shown (the server is down or refuses), try less often.
    const wait = failures >= QUIET_FAILURES ? POLL_MS * 6 : retrying ? POLL_MS : (FIRST_POLLS_MS[polls.current] ?? POLL_MS);
    const timer = setTimeout(() => {
      polls.current += 1;
      reload();
    }, wait);
    return () => clearTimeout(timer);
  }, [active, retrying, loading, reload, failures, state.data, state.error]);

  const shown = failures >= QUIET_FAILURES ? lastError : null;
  return {
    ...state,
    error: shown ? new Error(shown.message) : null,
    loading: state.loading || (state.data === null && retrying && shown === null),
  };
}


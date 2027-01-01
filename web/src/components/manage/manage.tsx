// Shared parts of the management pages: page wrapper with the scoped styles, action state for changes, form field,
// status label, notices.
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { UNSAFE_NavigationContext, useLocation, useNavigate, type Location } from 'react-router';
import type { ApiTypes, RouteName } from '@wealthview/shared';
import { KEPT_ROUTES } from '../../api/cache';
import { ApiError, type ApiInput } from '../../api/client';
import { useReloadOnRefresh } from '../../api/refresh';
import { useApi, type ApiState } from '../../api/useApi';
import { MENU_QUERY, useMedia } from '../layout/useNarrow';

/**
 * Changes the URL's parameters after a save, which can finish late: `change` gets the parameters the URL has at that
 * moment and returns the new ones (or the path of another page), or null to leave them. Does nothing once the user has gone to another page, also if
 * they came back since (a new form may be open). The router's history knows the next page from the click on, while this
 * one stays on screen until the next one has loaded.
 */
export function useLateParams() {
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const history = useContext(UNSAFE_NavigationContext).navigator as unknown as { location: Location };
  const shown = useRef(false);
  useLayoutEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  return (change: (current: URLSearchParams) => URLSearchParams | string | null) => {
    if (!shown.current || history.location.pathname !== pathname) return;
    const next = change(new URLSearchParams(history.location.search));
    if (next !== null) navigate(typeof next === 'string' ? next : { pathname, search: next.toString() });
  };
}

/** Wraps a management page; their page styles are scoped to it. */
export function ManagePage({ children }: { children: ReactNode }) {
  return <div className="manage">{children}</div>;
}

/** "15 min", "6 h": a sync interval in minutes. */
export function intervalLabel(minutes: number): string {
  // No-break space, so "1 h" never splits over two lines.
  return minutes < 60 ? `${minutes}\u00a0min` : `${minutes / 60}\u00a0h`;
}

/** True up to tablet width (where the side menu folds away): management tables then show fewer, stacked columns. */
export function useStackedTables(): boolean {
  return useMedia(MENU_QUERY);
}

/**
 * Like useApi, but a reload of the same request (after a change) keeps showing the last answer until the new one
 * arrives, so the page does not collapse and jump. A new request (other filter or currency) still starts empty.
 */
export function useKeptApi<N extends RouteName>(name: N, input: Omit<ApiInput<N>, 'body' | 'signal'> = {}): ApiState<ApiTypes[N]['response']> {
  const state = useApi(name, input);
  const { reload } = state;
  // useApi asks again by itself for the pages that only show numbers.
  useReloadOnRefresh(useCallback(() => void (KEPT_ROUTES.has(name) || reload()), [name, reload]));
  const key = JSON.stringify(input);
  const [kept, setKept] = useState<{ key: string; data: ApiTypes[N]['response'] } | null>(null);
  const fresh = state.data !== null && state.data !== kept?.data ? state.data : null;
  if (fresh !== null) setKept({ key, data: fresh });
  const data = fresh ?? (kept?.key === key ? kept.data : null);
  return { ...state, data, loading: state.loading && data === null };
}

interface ActionState {
  busy: boolean;
  error: string | null;
  /** Success text of the last run. */
  message: string | null;
}

/** State of one kind of change (save, delete, ...): busy flag, error or success text. A 401 goes to the login page. */
export function useAction() {
  const navigate = useNavigate();
  const [state, setState] = useState<ActionState>({ busy: false, error: null, message: null });
  const run = useCallback(
    async (task: () => Promise<string | null>): Promise<boolean> => {
      setState({ busy: true, error: null, message: null });
      try {
        const message = await task();
        setState({ busy: false, error: null, message });
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) navigate('/login');
        setState({ busy: false, error: error instanceof Error ? error.message : String(error), message: null });
        return false;
      }
    },
    [navigate],
  );
  const reset = useCallback(() => setState({ busy: false, error: null, message: null }), []);
  return { ...state, run, reset };
}

/** How long a toast stays. */
const TOAST_MS = 6000;

/** A short confirmation at the bottom of the screen ("Sync of Kraken started."), gone after a few seconds. */
export function Notice({ text }: { text: string | null }) {
  const [hidden, setHidden] = useState<string | null>(null);
  // Every action clears its text when it starts: a later, equal text is a new notice.
  if (text === null && hidden !== null) setHidden(null);
  useEffect(() => {
    if (!text) return;
    const timer = setTimeout(() => setHidden(text), TOAST_MS);
    return () => clearTimeout(timer);
  }, [text]);
  return text && hidden !== text ? (
    <p className="toast" role="status">
      {text}
    </p>
  ) : null;
}

/** Result line of an action: red error or green success text. */
export function ActionNote({ action }: { action: ActionState }) {
  if (action.error) return <p className="note note-problem" role="alert">{action.error}</p>;
  return <Notice text={action.message} />;
}

/** The alert above the buttons of a form while `errors` (by field) holds any. */
export function FieldErrorsNote({ errors }: { errors: object }) {
  if (Object.keys(errors).length === 0) return null;
  return (
    <p className="note note-problem" role="alert">
      Please check the marked fields.
    </p>
  );
}

interface ConfirmDeleteProps {
  /** Accessible name of the question ("Delete Kraken"). */
  label: string;
  /** Text of the first button. */
  button: string;
  busy: boolean;
  onDelete(): void;
  /** The two answers; the tax page is in German. */
  answers?: readonly [string, string];
  /** The question, with what gets lost. */
  children: ReactNode;
}

/** A delete button that asks once more before it deletes. */
export function ConfirmDelete({ label, button, busy, onDelete, answers = ['Delete permanently', 'Keep'], children }: ConfirmDeleteProps) {
  const [asking, setAsking] = useState(false);
  if (!asking) {
    return (
      <button type="button" className="danger" onClick={() => setAsking(true)}>
        {button}
      </button>
    );
  }
  return (
    <div className="confirm-box" role="alertdialog" aria-label={label}>
      <p>{children}</p>
      <div className="buttons">
        <button type="button" className="danger primary" disabled={busy} onClick={onDelete}>
          {answers[0]}
        </button>
        <button type="button" onClick={() => setAsking(false)}>
          {answers[1]}
        </button>
      </div>
    </div>
  );
}

export type StatusTone = 'ok' | 'problem' | 'busy' | 'off';

/** Short status with a small square marker: green ok, red problem, accent busy, gray off. */
export function StatusLabel({ tone, children }: { tone: StatusTone; children: ReactNode }) {
  return <span className={`status status-${tone}`}>{children}</span>;
}

interface FieldProps {
  label: string;
  /** Id of the control, so the label points at it. */
  htmlFor?: string;
  help?: ReactNode;
  error?: string | null;
  children: ReactNode;
}

/** Label, control, help text and error of one form field. */
export function Field({ label, htmlFor, help, error, children }: FieldProps) {
  return (
    <div className={error ? 'field field-invalid' : 'field'}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {help ? <div className="field-help">{help}</div> : null}
      {error ? <div className="field-error">{error}</div> : null}
    </div>
  );
}

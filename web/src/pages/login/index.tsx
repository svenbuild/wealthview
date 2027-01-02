// Login (DESIGN.md 5): the password; with two-factor login on, a code step follows.
import { Mark } from '../../components/layout/Mark';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { isHomeHost, MAX_PASSWORD_LENGTH } from '@wealthview/shared';
import { ApiError, apiRequest } from '../../api/client';
import { canUsePasskeys, logInWithPasskey } from '../../api/passkey';
import { deviceSwitch } from '../../components/deviceSwitch';
import { clearWidget } from '../../update/homeWidget';
import { changeServer, useChosenServer } from '../../update/server';
import { CodeStep, useDemoCodeStep } from './CodeStep';
import './login.css';

// The backdrop echoes the overview chart: net worth (line with a flat fill) above net invested (dashed).
const WORTH = '0,340 90,326 170,330 260,296 340,304 430,262 520,274 610,222 700,236 790,190 880,206 970,144 1060,160 1140,104 1200,84';
const INVESTED = '0,350 150,340 300,326 450,312 600,296 750,282 900,266 1050,252 1200,238';

/** Text for a failed login: what the server said, or a plain sentence when it could not be reached. */
export function loginErrorMessage(error: unknown, wrong = 'Wrong password.'): string {
  if (error instanceof ApiError) {
    if (error.status === 401) return wrong;
    if (error.status === 429 || error.code === 'away' || error.code === 'needs_https' || error.code === 'disk_full') return error.message;
    return 'Login failed. Please try again.';
  }
  return 'Can\'t reach the server. Check your connection.';
}

/** The server would refuse it, but the password would already have travelled. */
const overInternetHttp = () => window.location.protocol === 'http:' && !isHomeHost(window.location.hostname);

/** Over plain http others can read along; the browser alone says so only in small letters. Nothing at localhost. */
function PlainHttpNote() {
  const { protocol, hostname } = window.location;
  if (protocol !== 'http:' || /^(localhost|127\.|\[::1\])/.test(hostname)) return null;
  return (
    <p className="login-http">
      {overInternetHttp()
        ? 'This connection isn\'t encrypted, so your password could be intercepted. Open WealthView over HTTPS or at its address in your home network.'
        : 'This connection isn\'t encrypted, so others on this network could read your data. That\'s fine at home, but not on public Wi-Fi.'}
    </p>
  );
}

/** The card over the faint chart, with the brand on top; shared by the login and the first-run setup. */
export function LoginFrame({ children }: { children: ReactNode }) {
  const server = useChosenServer();
  return (
    <div className="center-screen login">
      <svg className="login-backdrop" viewBox="0 0 1200 400" preserveAspectRatio="xMidYMax slice" aria-hidden="true">
        <polygon className="login-backdrop-fill" points={`${WORTH} 1200,400 0,400`} />
        <polyline className="login-backdrop-invested" points={INVESTED} />
        <polyline className="login-backdrop-worth" points={WORTH} />
      </svg>
      <main className="login-card">
        <div className="login-head">
          <Mark className="login-mark" />
          <h1 className="login-brand">
            Wealth<em>View</em>
          </h1>
        </div>
        {children}
        <PlainHttpNote />
        {server ? (
          <p className="login-server">
            {server}
            <button type="button" className="login-link" onClick={() => void changeServer()}>
              Change server
            </button>
          </p>
        ) : null}
      </main>
    </div>
  );
}

/** This device logged in with a passkey before: it is offered at once, and first. */
const usesPasskey = deviceSwitch('wealthview.passkey');

/** The page that was open when the browser was locked (`next`), if it is one of ours; else the start page. */
export function pageAfter(next: string | null): string {
  if (!next?.startsWith('/')) return '/';
  try {
    const { origin, pathname, search } = new URL(next, window.location.origin);
    return origin === window.location.origin && !/^\/(\/|(login|setup|api)\b)/i.test(pathname) ? pathname + search : '/';
  } catch {
    return '/';
  }
}

export default function LoginPage() {
  const navigate = useNavigate();
  const after = pageAfter(useSearchParams()[0].get('next'));
  // Read once: it must not move the cursor while somebody types.
  const [passkeyFirst] = useState(() => canUsePasskeys() && usesPasskey.get());
  const [passkeys, setPasskeys] = useState(passkeyFirst);
  // A fresh instance has no password yet: its owner sets one on the setup page first.
  useEffect(() => {
    const controller = new AbortController();
    apiRequest('health', { signal: controller.signal })
      .then((health) => {
        if (health.setupRequired) navigate('/setup', { replace: true });
        setPasskeys(health.passkeys && canUsePasskeys());
      })
      .catch(() => {});
    return () => controller.abort();
  }, [navigate]);
  // Signed out, also from elsewhere: the widget forgets its numbers at once.
  useEffect(() => void clearWidget(), []);
  const input = useRef<HTMLInputElement>(null);
  const [password, setPassword] = useState('');
  const [visible, setVisible] = useState(false);
  // `rejected`: the server said the password is wrong (other errors are not the field's fault).
  const [error, setError] = useState<{ message: string; rejected: boolean } | null>(null);
  const [pending, setPending] = useState(false);
  // Set after a correct password while two-factor login is on: the code step is shown instead of the form.
  const [challenge, setChallenge] = useState<string | null>(null);
  useDemoCodeStep(setChallenge);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || password === '' || overInternetHttp()) return;
    setPending(true);
    setError(null);
    try {
      const result = await apiRequest('login', { body: { password } });
      if ('twoFactorRequired' in result) {
        setPassword('');
        setPending(false);
        setChallenge(result.challenge);
        return;
      }
      navigate(after, { replace: true });
    } catch (caught) {
      setError({ message: loginErrorMessage(caught), rejected: caught instanceof ApiError && caught.status === 401 });
      setPassword('');
      setPending(false);
      input.current?.focus();
    }
  }

  async function withPasskey() {
    if (pending) return;
    setPending(true);
    setError(null);
    try {
      if (await logInWithPasskey()) {
        usesPasskey.set(true);
        navigate(after, { replace: true });
        return;
      }
    } catch (caught) {
      setError({ message: caught instanceof ApiError && caught.status === 401 ? caught.message : loginErrorMessage(caught), rejected: false });
    }
    setPending(false);
  }

  return (
    <LoginFrame>
      {challenge ? (
        <CodeStep
          challenge={challenge}
          after={after}
          onBack={(message) => {
            setChallenge(null);
            setError(message ? { message, rejected: false } : null);
          }}
        />
      ) : (
        <form onSubmit={submit} noValidate>
          {/* Lets password managers save the password; invisible and never reached by keyboard. */}
          <input className="login-username" type="text" name="username" autoComplete="username" defaultValue="wealthview" tabIndex={-1} aria-hidden="true" readOnly />
          <label className="login-label" htmlFor="password">
            Password
          </label>
          <div className="login-field">
            <input
              id="password"
              ref={input}
              name="password"
              type={visible ? 'text' : 'password'}
              autoComplete="current-password"
              autoFocus={!passkeyFirst}
              maxLength={MAX_PASSWORD_LENGTH}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              aria-invalid={error?.rejected ? true : undefined}
              aria-describedby={error ? 'login-error' : undefined}
            />
            <button type="button" className="login-toggle" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible((value) => !value)}>
              {visible ? 'Hide' : 'Show'}
            </button>
          </div>
          {error ? (
            <p id="login-error" className="error login-error" role="alert">
              {error.message}
            </p>
          ) : null}
          <button type="submit" className="primary login-submit" disabled={pending || password === '' || overInternetHttp()} aria-busy={pending}>
            {pending ? 'Logging in…' : 'Log in'}
          </button>
          {passkeys ? (
            <button type="button" className="login-passkey" disabled={pending} autoFocus={passkeyFirst} onClick={() => void withPasskey()}>
              Use a passkey
            </button>
          ) : null}
        </form>
      )}
    </LoginFrame>
  );
}

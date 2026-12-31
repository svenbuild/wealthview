// First-run setup: a fresh instance has no password yet. Its owner enters the setup code from the
// container log and chooses the password; the server then logs them in, and the Sources page asks what they have. Once a password
// exists /api/health no longer reports the setup and this page sends everyone to the login.
// Demo/screenshot contract: `/setup?preview=form` shows the form, only when /api/health reports demo: true.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { MAX_PASSWORD_LENGTH, MIN_PASSWORD_LENGTH } from '@wealthview/shared';
import { ApiError, apiRequest } from '../../api/client';
import { LoginFrame } from '../login/index';
import { CopyButton } from '../sources/setup/Steps';
import '../login/login.css';
import './setup.css';

/** Shows the setup code of this start. */
const CODE_COMMAND = 'docker exec wealthview wv setup-code';

type Step = 'checking' | 'form';

/** Characters as a person counts them (like the server does). */
function length(text: string): number {
  return [...text].length;
}

/** Text for a failed setup: what the server said, or a plain sentence when it could not be reached. */
function setupErrorMessage(error: unknown): ReactNode {
  if (error instanceof ApiError) {
    if (error.code === 'invalid_setup_code') return 'Wrong setup code. Copy it again.';
    if (error.status === 400 || error.status === 429 || error.code === 'away') return error.message;
    if (error.status === 404) {
      return <>This instance already has a password. <Link to="/login" replace>Log in instead</Link>.</>;
    }
    return 'Setup failed. Please try again.';
  }
  return 'Cannot reach the server. Check your connection.';
}

/** Open: the form. Closed (a password exists): to the login. The demo preview shows a step without the server. */
function useStep(): Step {
  const navigate = useNavigate();
  const preview = useSearchParams()[0].get('preview');
  const [step, setStep] = useState<Step>('checking');
  useEffect(() => {
    const controller = new AbortController();
    apiRequest('health', { signal: controller.signal })
      .then((health) => {
        if (health.setupRequired) setStep('form');
        else if (health.demo && preview === 'form') setStep('form');
        else navigate('/login', { replace: true });
      })
      .catch(() => {
        if (!controller.signal.aborted) navigate('/login', { replace: true });
      });
    return () => controller.abort();
  }, [navigate, preview]);
  return step;
}

export default function SetupPage() {
  const step = useStep();
  const navigate = useNavigate();
  const codeInput = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  // Seen while it is chosen, so it has to be typed only once.
  const [visible, setVisible] = useState(true);
  const [error, setError] = useState<ReactNode>(null);
  const [pending, setPending] = useState(false);

  const tooShort = length(password) < MIN_PASSWORD_LENGTH;
  const ready = code.trim() !== '' && !tooShort;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || !ready) return;
    setPending(true);
    setError(null);
    try {
      await apiRequest('setup', { body: { code, password } });
      navigate('/sources', { replace: true });
    } catch (caught) {
      setError(setupErrorMessage(caught));
      if (caught instanceof ApiError && caught.code === 'invalid_setup_code') {
        setCode('');
        codeInput.current?.focus();
      }
    } finally {
      setPending(false);
    }
  }

  if (step === 'checking') return <LoginFrame>{null}</LoginFrame>;

  return (
    <LoginFrame>
      <form onSubmit={submit} noValidate>
        <h2 className="setup-title">First start</h2>
        <p className="muted setup-text">
          This command on the computer WealthView runs on shows the setup code.
        </p>
        <div className="setup-command">
          <code>{CODE_COMMAND}</code>
          <CopyButton text={CODE_COMMAND} label="command" />
        </div>
        <label className="login-label" htmlFor="setup-code">
          Setup code
        </label>
        <div className="login-field">
          <input
            id="setup-code"
            ref={codeInput}
            name="setup-code"
            type="text"
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus
            maxLength={64}
            placeholder="XXXX-XXXX-XXXX-XXXX"
            value={code}
            onChange={(event) => setCode(event.target.value)}
          />
        </div>
        {/* Lets password managers save the new password under the same name as the login. */}
        <input className="login-username" type="text" name="username" autoComplete="username" defaultValue="wealthview" tabIndex={-1} aria-hidden="true" readOnly />
        <label className="login-label setup-gap" htmlFor="setup-password">
          New password
        </label>
        <div className="login-field">
          <input
            id="setup-password"
            name="password"
            type={visible ? 'text' : 'password'}
            autoComplete="new-password"
            maxLength={MAX_PASSWORD_LENGTH}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            aria-describedby="setup-password-rule"
          />
          <button type="button" className="login-toggle" aria-label={visible ? 'Hide password' : 'Show password'} onClick={() => setVisible((value) => !value)}>
            {visible ? 'Hide' : 'Show'}
          </button>
        </div>
        <p id="setup-password-rule" className={`setup-rule ${password !== '' && tooShort ? 'error' : 'muted'}`}>
          At least {MIN_PASSWORD_LENGTH} characters{password !== '' && tooShort ? `, ${MIN_PASSWORD_LENGTH - length(password)} more` : ''}.
        </p>
        {error ? (
          <p className="error login-error" role="alert">
            {error}
          </p>
        ) : null}
        <button type="submit" className="primary login-submit" disabled={pending || !ready} aria-busy={pending}>
          {pending ? 'Setting the password…' : 'Set password and log in'}
        </button>
      </form>
    </LoginFrame>
  );
}

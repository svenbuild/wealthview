// Second login step while two-factor login is on: the 6-digit code from the authenticator app, or a recovery code.
// Demo/screenshot contract: `/login?twofactor=code` shows this step with a dummy challenge, only when /api/health reports
// demo: true (the demo never has two-factor login on, so the step cannot be reached otherwise).
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { ApiError, apiRequest } from '../../api/client';
import { loginErrorMessage } from './index';
import './codeStep.css';

export const EXPIRED_MESSAGE = 'The login expired. Please enter your password again.';
const DEMO_CHALLENGE = 'demo';

/** Opens the code step in demo mode when the URL asks for it (see the contract above). */
export function useDemoCodeStep(open: (challenge: string) => void): void {
  const wanted = useSearchParams()[0].get('twofactor') === 'code';
  useEffect(() => {
    if (!wanted) return;
    apiRequest('health')
      .then((health) => {
        if (health.demo) open(DEMO_CHALLENGE);
      })
      .catch(() => {});
  }, [wanted, open]);
}

interface CodeStepProps {
  challenge: string;
  /** The page to open then. */
  after: string;
  /** Back to the password step, with a message to show there (or none). */
  onBack(message: string | null): void;
}

export function CodeStep({ challenge, after, onBack }: CodeStepProps) {
  const navigate = useNavigate();
  const input = useRef<HTMLInputElement>(null);
  const [recovery, setRecovery] = useState(false);
  const [code, setCode] = useState('');
  // `rejected`: the server said the code is wrong (other errors are not the field's fault).
  const [error, setError] = useState<{ message: string; rejected: boolean } | null>(null);
  const [pending, setPending] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (pending || code.trim() === '') return;
    setPending(true);
    setError(null);
    try {
      await apiRequest('loginCode', { body: { challenge, code } });
      navigate(after, { replace: true });
    } catch (caught) {
      // Expired, 3 wrong codes or the password changed meanwhile: only the password step can start again.
      if (caught instanceof ApiError && caught.code === 'login_expired') return onBack(EXPIRED_MESSAGE);
      // The server cannot check app codes (master key missing or changed): its message says to use a recovery code.
      const unreadable = caught instanceof ApiError && caught.code === 'secret_unreadable';
      setError({
        message: unreadable ? caught.message : loginErrorMessage(caught, 'Wrong code.'),
        rejected: !unreadable && caught instanceof ApiError && caught.status === 401,
      });
      setCode('');
      setPending(false);
      input.current?.focus();
    }
  }

  const switchKind = () => {
    setRecovery((value) => !value);
    setCode('');
    setError(null);
  };

  return (
    <form onSubmit={submit} noValidate>
      <label className="login-label" htmlFor="code">
        {recovery ? 'Recovery code' : 'Code from the authenticator app'}
      </label>
      <div className="login-field">
        <input
          id="code"
          ref={input}
          name="code"
          className="login-code"
          // A new key per kind, so the browser drops the numeric keyboard and the one-time-code hint for recovery codes.
          key={recovery ? 'recovery' : 'app'}
          inputMode={recovery ? 'text' : 'numeric'}
          autoComplete={recovery ? 'off' : 'one-time-code'}
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          maxLength={recovery ? 32 : 7}
          placeholder={recovery ? 'xxxx-xxxx-xxxx-xxxx' : '000000'}
          value={code}
          onChange={(event) => setCode(event.target.value)}
          aria-invalid={error?.rejected ? true : undefined}
          aria-describedby={error ? 'code-error' : 'code-hint'}
        />
      </div>
      {error ? (
        <p id="code-error" className="error login-error" role="alert">
          {error.message}
        </p>
      ) : (
        <p id="code-hint" className="login-hint">
          {recovery ? 'Each recovery code works once.' : 'Open the app and enter the 6-digit code for WealthView.'}
        </p>
      )}
      <button type="submit" className="primary login-submit" disabled={pending || code.trim() === ''} aria-busy={pending}>
        {pending ? 'Checking…' : 'Log in'}
      </button>
      <div className="login-links">
        <button type="button" className="login-link" onClick={switchKind} disabled={pending}>
          {recovery ? 'Use the app code' : 'Use a recovery code'}
        </button>
        <button type="button" className="login-link" onClick={() => onBack(null)} disabled={pending}>
          Back to password
        </button>
      </div>
    </form>
  );
}

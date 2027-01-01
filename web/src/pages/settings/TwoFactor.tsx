// Settings section "Two-factor login" (DESIGN.md 4): status, setup with QR code and key, recovery codes shown once,
// switching off. Demo/screenshot contract: `?twofactor=setup|codes|disable` opens that step directly, only when
// the server runs the demo (the demo server shows a secret but refuses to switch anything on or off).
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import type { TwoFactorStartResponse, TwoFactorStatusResponse } from '@wealthview/shared';
import { useBoot } from '../../api/boot';
import { ApiError, apiRequest } from '../../api/client';
import { PageState } from '../../components/layout/Page';
import { Sheet } from '../../components/layout/Sheet';
import { ActionNote, Field, Notice, StatusLabel, useAction, useKeptApi } from '../../components/manage/manage';
import { QrCode } from './QrCode';
import { SettingRow, SettingsGroup } from './Groups';
import './twoFactor.css';

type Step = 'status' | 'setup' | 'codes' | 'disable';
const PREVIEW_STEPS: readonly Step[] = ['setup', 'codes', 'disable'];
/** Few enough left to ask for new ones (switch off and on again). */
const FEW_CODES_LEFT = 3;

/** Shown by the demo preview `?twofactor=codes` only; they work nowhere. */
export const DEMO_RECOVERY_CODES = [
  '7k2m-9q4t-x8vd-3hpa',
  'c5wn-r2je-6tbz-q9mf',
  'h3xa-8pvk-m4ns-2wqe',
  'z6tr-j9cd-5kxg-a7nb',
  'p2fm-w8he-3qza-k6vt',
  'b9xs-4mrc-t7je-n2dk',
  'e4qv-6zan-h8pw-5jtm',
  'r7dk-2xbf-9mse-c3wq',
  'g5nt-z3hv-a6kq-8xpe',
  'm8wa-5jre-2tbn-v9fk',
];

/** "ABCD EFGH ..." so the key can be read and typed in groups. */
function grouped(secret: string): string {
  return secret.match(/.{1,4}/g)?.join(' ') ?? secret;
}

/** Copy button with its own result line; selecting the text by hand still works where the clipboard is blocked. */
export function CopyButton({ text, label, done }: { text: string; label: string; done: string }) {
  const [result, setResult] = useState<string | null>(null);
  const copy = () => {
    // Inside then(), so a missing clipboard API (old WebView, no HTTPS) ends in the catch like a refused one.
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(text))
      .then(() => setResult(done))
      .catch(() => setResult('Copying is blocked here. Select the text and copy it manually.'));
  };
  return (
    <>
      <button type="button" onClick={copy}>
        {label}
      </button>
      {result ? (
        <span className="tf-copied muted" role="status">
          {result}
        </span>
      ) : null}
    </>
  );
}

function Setup({ onConfirmed, onCancel }: { onConfirmed(codes: string[]): void; onCancel(): void }) {
  const [enrolment, setEnrolment] = useState<TwoFactorStartResponse | null>(null);
  const [code, setCode] = useState('');
  const start = useAction();
  const runStart = start.run;
  const action = useAction();
  const codeId = useId();

  // A new secret every time the step opens; it becomes active only with a valid code.
  useEffect(() => {
    const controller = new AbortController();
    void runStart(async () => {
      try {
        setEnrolment(await apiRequest('startTwoFactor', { body: {}, signal: controller.signal }));
      } catch (error) {
        if (!controller.signal.aborted) throw error;
      }
      return null;
    });
    return () => controller.abort();
  }, [runStart]);

  const confirm = (event: FormEvent) => {
    event.preventDefault();
    if (action.busy || code.trim() === '' || !enrolment) return;
    void action.run(async () => {
      const { recoveryCodes } = await apiRequest('confirmTwoFactor', { body: { secret: enrolment.secret, code } });
      onConfirmed(recoveryCodes);
      return null;
    });
  };

  if (start.error) {
    return (
      <>
        <ActionNote action={start} />
        <div className="buttons">
          <button type="button" onClick={onCancel}>
            Back
          </button>
        </div>
      </>
    );
  }
  if (!enrolment) return <p className="muted" data-loading>Creating a key…</p>;
  return (
    <ol className="tf-steps">
      <li>
        <h3>Add WealthView to the authenticator app</h3>
        <p className="lead">
          Scan the code with an app such as Aegis, 2FAS or Google Authenticator. If you're on your phone, enter the key manually instead (time-based, 6 digits).
        </p>
        <div className="tf-pair">
          <QrCode text={enrolment.uri} label="QR code for the authenticator app" />
          <div className="tf-key-box">
            <div className="field-label">Key</div>
            <code className="tf-key">{grouped(enrolment.secret)}</code>
            <div className="buttons">
              <CopyButton text={enrolment.secret} label="Copy key" done="Key copied." />
            </div>
          </div>
        </div>
      </li>
      <li>
        <h3>Enter the code the app shows</h3>
        <form className="form tf-form" onSubmit={confirm} noValidate>
          <Field label="6-digit code" htmlFor={codeId} help="It changes every 30 seconds.">
            <input
              id={codeId}
              className="tf-code"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={7}
              value={code}
              onChange={(event) => setCode(event.target.value)}
            />
          </Field>
          <ActionNote action={action} />
          <div className="buttons">
            <button type="submit" className="primary" disabled={action.busy || code.trim() === ''}>
              {action.busy ? 'Checking…' : 'Turn on'}
            </button>
            <button type="button" onClick={onCancel} disabled={action.busy}>
              Cancel
            </button>
          </div>
        </form>
      </li>
    </ol>
  );
}

function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone(): void }) {
  return (
    <div className="form">
      <p className="lead">
        <span className="tf-attention">Save these recovery codes now. They won't be shown again.</span> Each code works once in place of an app code, for example if you lose your phone. Keep them in a password manager or on paper, not on your phone.
      </p>
      <ol className="tf-codes" aria-label="Recovery codes">
        {codes.map((code) => (
          <li key={code} className="mono">
            {code}
          </li>
        ))}
      </ol>
      <div className="buttons">
        <CopyButton text={codes.join('\n')} label="Copy codes" done="Copied. Save them somewhere safe." />
        <button type="button" className="primary" onClick={onDone}>
          I saved them
        </button>
      </div>
    </div>
  );
}

function Disable({ onDisabled, onCancel }: { onDisabled(): void; onCancel(): void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const action = useAction();
  const passwordId = useId();
  const codeId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (action.busy || password === '' || code.trim() === '') return;
    void action.run(async () => {
      try {
        await apiRequest('disableTwoFactor', { body: { password, code } });
      } catch (error) {
        // Switched off meanwhile (another tab): show the real state instead of a stale "on".
        if (!(error instanceof ApiError && error.code === 'not_on')) throw error;
      }
      onDisabled();
      return null;
    });
  };

  return (
    <form className="form tf-form" onSubmit={submit} noValidate>
      <p className="lead">Turning it off requires your password and a code. After that, you log in with just your password.</p>
      <Field label="Password" htmlFor={passwordId}>
        <input id={passwordId} type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
      <Field label="Code from the app or a recovery code" htmlFor={codeId}>
        <input
          id={codeId}
          className="tf-code"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={32}
          value={code}
          onChange={(event) => setCode(event.target.value)}
        />
      </Field>
      <ActionNote action={action} />
      <div className="buttons">
        <button type="submit" className="danger primary" disabled={action.busy || password === '' || code.trim() === ''}>
          {action.busy ? 'Checking…' : 'Turn off'}
        </button>
        <button type="button" onClick={onCancel} disabled={action.busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function statusText(status: TwoFactorStatusResponse, on: boolean) {
  if (!on) return 'You currently log in with just your password. Turn this on to also require a 6-digit code from an authenticator app on your phone.';
  // Not on yet on the server: a demo preview of the "on" steps.
  const left = status.enabled ? status.recoveryCodesLeft : DEMO_RECOVERY_CODES.length;
  return (
    <>
      You log in with your password and a code from your authenticator app.{' '}
      <span className={left <= FEW_CODES_LEFT ? 'tf-attention' : undefined}>
        {left} recovery {left === 1 ? 'code' : 'codes'} left.
      </span>
    </>
  );
}

export function TwoFactorSection() {
  // Kept while it reloads after a change, so the open step does not vanish for a moment.
  const status = useKeptApi('twoFactor');
  const { demo } = useBoot();
  const [params] = useSearchParams();
  const [chosen, setChosen] = useState<Step | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const preview = demo ? PREVIEW_STEPS.find((step) => step === params.get('twofactor')) : undefined;
  const step = chosen ?? preview ?? 'status';
  const open = (next: Step) => {
    setNotice(null);
    setChosen(next);
  };

  const close = () => setChosen('status');
  const on = status.data ? status.data.enabled || step === 'codes' || step === 'disable' : false;
  const finishCodes = () => {
    setCodes(null);
    setChosen('status');
    setNotice('Two-factor login is on. Other devices were logged out.');
  };

  return (
    <SettingsGroup title="Two-factor login">
      <PageState loading={status.loading} error={status.error} />
      <Notice text={notice} />
      {status.data ? (
        <>
          <SettingRow label={<StatusLabel tone={on ? 'ok' : 'off'}>{on ? 'On' : 'Off'}</StatusLabel>} sub={statusText(status.data, on)} stacked>
            {on ? (
              <button type="button" onClick={() => open('disable')}>
                Turn off
              </button>
            ) : (
              <button type="button" className="primary" disabled={!status.data.available} onClick={() => open('setup')}>
                Set up two-factor login
              </button>
            )}
          </SettingRow>
          {!on && !status.data.available ? (
            <p className="note note-problem">The server has no master key (WV_MASTER_KEY_FILE), so it cannot store the secret. See docs/SETTINGS.md.</p>
          ) : null}
        </>
      ) : null}
      {status.data && step === 'setup' ? (
        <Sheet title="Set up two-factor login" onClose={close}>
          <Setup
            onConfirmed={(created) => {
              setCodes(created);
              setChosen('codes');
              status.reload();
            }}
            onCancel={close}
          />
        </Sheet>
      ) : null}
      {status.data && step === 'codes' ? (
        <Sheet title="Recovery codes" onClose={finishCodes}>
          <RecoveryCodes codes={codes ?? DEMO_RECOVERY_CODES} onDone={finishCodes} />
        </Sheet>
      ) : null}
      {status.data && step === 'disable' ? (
        <Sheet title="Turn off two-factor login" variant="dialog" onClose={close}>
          <Disable
            onDisabled={() => {
              setChosen('status');
              setNotice('Two-factor login is off. Other devices were logged out.');
              status.reload();
            }}
            onCancel={close}
          />
        </Sheet>
      ) : null}
    </SettingsGroup>
  );
}

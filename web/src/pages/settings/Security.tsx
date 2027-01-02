// Settings section "Security" (DESIGN.md 4): when to ask again (in the Android app the fingerprint, in a browser the
// login) and the passkeys. Demo/screenshot contract: `?passkey=add` opens that step, only when the server runs the demo.
import { useEffect, useId, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router';
import { LOCK_SECONDS, type Passkey } from '@wealthview/shared';
import { useBoot } from '../../api/boot';
import { setBrowserLock, useBrowserLock } from '../../api/browserLock';
import { apiRequest } from '../../api/client';
import { addPasskey, canUsePasskeys, passkeyProblem } from '../../api/passkey';
import { formatLongDay } from '../../components/format';
import { PageState } from '../../components/layout/Page';
import { Select } from '../../components/layout/Select';
import { Sheet } from '../../components/layout/Sheet';
import { ActionNote, Field, useAction, useKeptApi } from '../../components/manage/manage';
import { isAndroidShell } from '../../update/apkUpdater';
import { APP_LOCK_SECONDS, appLockState, setAppLock, type AppLockState } from '../../update/appLock';
import { SettingRow, SettingsGroup } from './Groups';

/** "After 30 sec", "After 5 min", "After 1 day". */
function afterLabel(seconds: number): string {
  if (seconds === 0) return 'Every time';
  const time = seconds < 60 ? `${seconds} sec` : seconds < 3600 ? `${seconds / 60} min` : seconds < 86_400 ? `${seconds / 3600} h` : '1 day';
  return `After ${time}`;
}

const OFF = 'off';
const read = (value: string) => (value === OFF ? null : Number(value));

/** The Android app's own lock; null while it is asked, in an older app a hint. */
function AppLockRow() {
  const [state, setState] = useState<AppLockState | 'old' | null>(null);
  const action = useAction();
  useEffect(() => {
    let active = true;
    // Back from the phone's settings, where a screen lock may have been set up.
    const ask = () => void appLockState().then((now) => active && setState(now), () => {});
    ask();
    document.addEventListener('visibilitychange', ask);
    return () => {
      active = false;
      document.removeEventListener('visibilitychange', ask);
    };
  }, []);
  if (state === null) return null;
  if (state === 'old') return <SettingRow label="Fingerprint lock" sub="Update the Android app to use it." />;
  const pick = (seconds: number | null) =>
    void action.run(async () => {
      if (!(await setAppLock(seconds))) return null;
      setState({ ...state, seconds });
      return seconds === null ? 'The app opens without asking.' : null;
    });
  return (
    <>
      <SettingRow
        label="Fingerprint lock"
        sub={state.possible ? 'How long the app can be closed before it asks' : 'Set up a screen lock on your phone first.'}
        info="Asks for your fingerprint, your face or the phone's PIN when you open the app. The home screen widget keeps showing your net worth. The eye icon hides it there too."
      >
        <Select inline aria-label="Fingerprint lock" value={state.seconds ?? OFF} disabled={action.busy || (!state.possible && state.seconds === null)} onChange={(event) => pick(read(event.target.value))}>
          <option value={OFF}>Off</option>
          {APP_LOCK_SECONDS.map((seconds) => (
            <option key={seconds} value={seconds}>
              {afterLabel(seconds)}
            </option>
          ))}
        </Select>
      </SettingRow>
      <ActionNote action={action} />
    </>
  );
}

function BrowserLockRow() {
  const seconds = useBrowserLock();
  const action = useAction();
  const pick = (next: number | null) =>
    void action.run(async () => {
      await apiRequest('setLock', { body: { seconds: next } });
      setBrowserLock(next);
      return null;
    });
  return (
    <>
      <SettingRow
        label="Automatic logout"
        sub="When WealthView is closed or not in focus"
        info="Applies to every browser, not to the Android app, which has its own fingerprint lock. Off means you stay logged in for 30 days after your last visit. With a passkey, logging back in takes one touch."
      >
        <Select inline aria-label="Automatic logout" value={seconds ?? OFF} disabled={action.busy} onChange={(event) => pick(read(event.target.value))}>
          <option value={OFF}>Off</option>
          {LOCK_SECONDS.map((option) => (
            <option key={option} value={option}>
              {afterLabel(option)}
            </option>
          ))}
        </Select>
      </SettingRow>
      <ActionNote action={action} />
    </>
  );
}

function AddPasskey({ onAdded, onCancel }: { onAdded(): void; onCancel(): void }) {
  const [password, setPassword] = useState('');
  const action = useAction();
  const passwordId = useId();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (action.busy || password === '') return;
    void action.run(async () => {
      if (await addPasskey(password)) onAdded();
      return null;
    });
  };
  return (
    <form className="form" onSubmit={submit} noValidate>
      <p className="lead">Enter your password once. Your device then asks for your fingerprint, face or PIN.</p>
      <Field label="Password" htmlFor={passwordId}>
        <input id={passwordId} type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
      <ActionNote action={action} />
      <div className="buttons">
        <button type="submit" className="primary" disabled={action.busy || password === ''}>
          {action.busy ? 'Waiting for your device…' : 'Add passkey'}
        </button>
        <button type="button" onClick={onCancel} disabled={action.busy}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function PasskeyRow({ passkey, onRemoved }: { passkey: Passkey; onRemoved(): void }) {
  const action = useAction();
  const [sure, setSure] = useState(false);
  const remove = () =>
    void action.run(async () => {
      await apiRequest('deletePasskey', { params: { passkeyId: passkey.id }, body: {} });
      onRemoved();
      return null;
    });
  const elsewhere = passkey.host === window.location.hostname ? '' : ` for ${passkey.host}`;
  return (
    <>
      <SettingRow
        label={passkey.name}
        sub={`Added ${formatLongDay(passkey.createdAt)}${elsewhere}, ${passkey.lastUsedAt ? `last used ${formatLongDay(passkey.lastUsedAt)}` : 'not used yet'}`}
      >
        <button type="button" className={sure ? 'danger' : undefined} disabled={action.busy} aria-label={`${sure ? 'Really remove' : 'Remove'} ${passkey.name}`} onClick={() => (sure ? remove() : setSure(true))} onBlur={() => setSure(false)}>
          {sure ? 'Really remove?' : 'Remove'}
        </button>
      </SettingRow>
      <ActionNote action={action} />
    </>
  );
}

export function SecuritySection() {
  const security = useKeptApi('security');
  const { demo } = useBoot();
  const [params] = useSearchParams();
  const [adding, setAdding] = useState<boolean | null>(null);
  const open = adding ?? (demo && params.get('passkey') === 'add');
  const app = isAndroidShell();
  // In the app the fingerprint lock does it; its web view has no passkeys.
  const possible = canUsePasskeys();
  return (
    <SettingsGroup title="Security">
      {app ? <AppLockRow /> : <BrowserLockRow />}
      <PageState loading={security.loading} error={security.error} />
      {security.data && !(app && security.data.passkeys.length === 0) ? (
        <>
          <SettingRow
            label="Passkeys"
            sub={app ? 'Add one in a browser.' : possible ? 'Log in with your fingerprint, face or PIN' : passkeyProblem()}
            info="A passkey replaces the password and the two-factor code. It stays on your device or in your password manager, and only works at this address. You can always log in with your password."
          >
            {app ? null : (
              <button type="button" disabled={!possible} onClick={() => setAdding(true)}>
                Add
              </button>
            )}
          </SettingRow>
          {security.data.passkeys.map((passkey) => (
            <PasskeyRow key={passkey.id} passkey={passkey} onRemoved={security.reload} />
          ))}
        </>
      ) : null}
      {open ? (
        <Sheet title="Add a passkey" variant="dialog" onClose={() => setAdding(false)}>
          <AddPasskey
            onAdded={() => {
              setAdding(false);
              security.reload();
            }}
            onCancel={() => setAdding(false)}
          />
        </Sheet>
      ) : null}
    </SettingsGroup>
  );
}

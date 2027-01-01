// Update gate (DESIGN.md 2.9): compares the shell versionCode (App.getInfo()) with MIN_SHELL_VERSION_CODE and the server
// manifest, then shows nothing, a dismissible banner or the blocking "Update required" screen.
// Login and the update itself are never blocked. In a browser there is no shell, so nothing is shown.
// Demo/screenshot contract: `?shell=available` and `?shell=required` fake the shell version, only when /api/health
// reports demo: true.
import { useEffect, useState, type ReactNode } from 'react';
import { Link, matchPath, useLocation } from 'react-router';
import { MIN_SHELL_VERSION_CODE, updateState, versionNameOf, type AndroidManifestResponse } from '@wealthview/shared';
import { ApiError, apiRequest } from '../api/client';
import { useAmountsHidden } from '../components/privacy';
import { installUpdate, isAndroidShell, shellInfo, type ShellInfo } from './apkUpdater';
import { hideWidgetAmounts } from './homeWidget';
import { SystemScreen } from '../components/layout/SystemScreen';
import './update.css';

/** Why there is no manifest: signed out, nothing published for this app, or another failure. */
type ManifestProblem = 'signed-out' | 'none-published' | 'failed';

/** Demo only: a shell just old enough for the banner, or just too old for the app. */
function fakeShell(kind: FakeKind): ShellInfo {
  const versionCode = kind === 'available' ? MIN_SHELL_VERSION_CODE : MIN_SHELL_VERSION_CODE - 1;
  return { versionCode, versionName: versionNameOf(versionCode) };
}

type FakeKind = 'available' | 'required';

function isFakeKind(value: string | null): value is FakeKind {
  return value === 'available' || value === 'required';
}

async function findShell(fake: string | null): Promise<ShellInfo | null> {
  const native = await shellInfo();
  if (native) return native;
  if (!isFakeKind(fake)) return null;
  const health = await apiRequest('health');
  return health.demo ? fakeShell(fake) : null;
}

function megabytes(bytes: number): string {
  return `${(bytes / 1_048_576).toFixed(1)} MB`;
}

/** Download, verify and open the installer, with progress and errors. */
function useInstall(manifest: AndroidManifestResponse | null) {
  const [progress, setProgress] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [signedOut, setSignedOut] = useState(false);
  const start = async () => {
    if (!manifest || busy) return;
    setBusy(true);
    setError(null);
    setSignedOut(false);
    setOpened(false);
    setProgress(0);
    try {
      await installUpdate(manifest, ({ downloaded, total }) => setProgress(total > 0 ? Math.min(downloaded / total, 1) : null));
      setOpened(true);
    } catch (problem) {
      // The plugin rejects with code http_401 when the session ended after the manifest was loaded.
      if ((problem as { code?: string } | null)?.code === 'http_401') setSignedOut(true);
      else setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  return { start, busy, progress, error, signedOut, opened };
}

/** Progress, result or error of an install, with a login link when the session has ended. */
function InstallStatus({ install }: { install: ReturnType<typeof useInstall> }) {
  if (install.signedOut) {
    return (
      <span className="negative">
        You've been logged out. <Link to="/login">Log in</Link> again, then tap Update.
      </span>
    );
  }
  if (install.error) return <span className="negative">Update failed: {install.error}</span>;
  if (install.busy) return <span className="update-status">{install.progress === null ? 'Downloading the update' : `Downloading ${Math.round(install.progress * 100)} %`}</span>;
  if (install.opened) return <span className="update-status">Confirm the installation in the Android dialog.</span>;
  return null;
}

function Progress({ value }: { value: number | null }) {
  return (
    <div className="update-progress" aria-hidden="true">
      <span style={{ width: `${(value ?? 0) * 100}%` }} />
    </div>
  );
}

function UpdateBanner({ manifest, onLater }: { manifest: AndroidManifestResponse; onLater(): void }) {
  const install = useInstall(manifest);
  return (
    <div className="banner update-banner" role="status">
      <div className="update-banner-text">
        <span className="update-tag">Update</span>
        <span>
          An app update is available: <b>WealthView {manifest.versionName}</b>
          <span className="muted"> · {megabytes(manifest.size)}</span>
        </span>
        {manifest.notes ? <span className="muted update-notes">{manifest.notes}</span> : null}
        <InstallStatus install={install} />
      </div>
      <div className="update-actions">
        <button type="button" onClick={onLater} disabled={install.busy}>
          Later
        </button>
        <button type="button" className="primary" onClick={() => void install.start()} disabled={install.busy}>
          Update
        </button>
      </div>
      {install.busy ? <Progress value={install.progress} /> : null}
    </div>
  );
}

function UpdateRequired({ shell, manifest, problem }: { shell: ShellInfo; manifest: AndroidManifestResponse | null; problem: ManifestProblem | null }) {
  // Only a release that clears this screen is offered (a published APK may still be below the minimum).
  const usable = manifest !== null && manifest.versionCode >= MIN_SHELL_VERSION_CODE && manifest.versionCode > shell.versionCode;
  const install = useInstall(usable ? manifest : null);
  return (
    <SystemScreen title="Update required" className="update-panel">
        <p className="muted">This app version is too old for the server. Install the update to continue. Your data and login are kept.</p>
        <dl className="facts update-versions">
          <dt>Installed</dt>
          <dd className="num negative">
            {shell.versionName} ({shell.versionCode})
          </dd>
          <dt>Needed</dt>
          <dd className="num">
            {versionNameOf(MIN_SHELL_VERSION_CODE)} ({MIN_SHELL_VERSION_CODE}) or newer
          </dd>
          <dt>Available</dt>
          <dd className="num update-status">{manifest ? `${manifest.versionName} (${manifest.versionCode}), ${megabytes(manifest.size)}` : 'Not known yet'}</dd>
        </dl>
        {manifest?.notes ? <p className="update-notes">{manifest.notes}</p> : null}
        {problem === 'signed-out' ? (
          <p>
            <Link to="/login">Log in</Link> to load the update.
          </p>
        ) : null}
        {problem === 'none-published' || (manifest && !usable) ? <p className="negative">The server has no update for this app. Get the new version from wherever you installed this one.</p> : null}
        {problem === 'failed' ? <p className="negative">The update couldn't be downloaded. Close and reopen the app to try again.</p> : null}
        <button type="button" className="primary update-wide" onClick={() => void install.start()} disabled={!usable || install.busy}>
          Update
        </button>
        {install.busy ? <Progress value={install.progress} /> : null}
        <div className="update-result">
          <InstallStatus install={install} />
        </div>
        <p className="muted update-hint">Android asks you to confirm the installation.</p>
    </SystemScreen>
  );
}

export default function UpdateGate({ children }: { children: ReactNode }) {
  const location = useLocation();
  const onLogin = matchPath('/login', location.pathname) !== null;
  // Read once: the faked shell stays for the whole app run, like a real one.
  const [fake] = useState(() => new URLSearchParams(location.search).get('shell'));
  // undefined = not known yet, null = browser. A browser without a demo fake is known at once.
  const [shell, setShell] = useState<ShellInfo | null | undefined>(() => (isAndroidShell() || isFakeKind(fake) ? undefined : null));
  const [manifest, setManifest] = useState<AndroidManifestResponse | null>(null);
  const [problem, setProblem] = useState<ManifestProblem | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const amountsHidden = useAmountsHidden();

  // The widget on the home screen follows the eye, from the app's start on.
  useEffect(() => void hideWidgetAmounts(amountsHidden), [amountsHidden]);

  useEffect(() => {
    if (shell !== undefined) return;
    let active = true;
    findShell(fake)
      .catch(() => null)
      .then((found) => {
        if (active) setShell(found);
      });
    return () => {
      active = false;
    };
  }, [fake, shell]);

  // The manifest needs a session: load it once signed in (again after a login if the first try was signed out).
  useEffect(() => {
    if (!shell || onLogin || manifest) return;
    const controller = new AbortController();
    setProblem(null);
    apiRequest('androidManifest', { signal: controller.signal })
      .then((loaded) => {
        const forOther = loaded.appId !== undefined && shell.appId !== undefined && loaded.appId !== shell.appId;
        setManifest(forOther ? null : loaded);
        setProblem(forOther ? 'none-published' : null);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401) setProblem('signed-out');
        else if (error instanceof ApiError && error.status === 404) setProblem('none-published');
        else setProblem('failed');
      });
    return () => controller.abort();
  }, [shell, onLogin, manifest]);

  // Until the shell is known, the app is not started: switching to the blocking screen later would cut its requests off.
  // The login page never waits.
  if (shell === undefined && !onLogin) return <div className="center-screen" data-loading />;
  const state = updateState(shell?.versionCode ?? null, manifest?.versionCode ?? null);
  if (state === 'required' && shell && !onLogin) return <UpdateRequired shell={shell} manifest={manifest} problem={problem} />;
  return (
    <>
      {state === 'available' && manifest && !dismissed && !onLogin ? <UpdateBanner manifest={manifest} onLater={() => setDismissed(true)} /> : null}
      {children}
    </>
  );
}

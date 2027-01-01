import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { Link, MemoryRouter, Route, Routes } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN_SHELL_VERSION_CODE, versionNameOf, type AndroidManifestResponse } from '@wealthview/shared';
import { stubApi } from '../components/testing';
import type { DownloadProgress, ShellInfo } from './apkUpdater';
import UpdateGate from './UpdateGate';

const shell = vi.hoisted(() => ({
  isAndroidShell: vi.fn(() => false),
  shellInfo: vi.fn(async (): Promise<ShellInfo | null> => null),
  installUpdate: vi.fn(async (_manifest: AndroidManifestResponse, _onProgress: (progress: DownloadProgress) => void) => {}),
}));
vi.mock('./apkUpdater', () => shell);

// A release above the minimum shell, so raising MIN_SHELL_VERSION_CODE never breaks these tests.
const RELEASE = Math.max(MIN_SHELL_VERSION_CODE, 10000) + 1;
const manifest: AndroidManifestResponse = {
  versionName: versionNameOf(RELEASE),
  versionCode: RELEASE,
  sha256: 'b'.repeat(64),
  size: 6_291_456,
  notes: 'Fixes the chart.',
  publishedAt: '2026-11-21T10:00:00.000Z',
};

/** Server answers: health with `demo`, the manifest with `manifestStatus` (200 = `published`). */
function serve({ demo = false, manifestStatus = 200, published = manifest } = {}) {
  stubApi((call) => {
    if (call.name === 'health') return { version: manifest.versionName, demo };
    if (call.name !== 'androidManifest') return undefined;
    return manifestStatus === 200 ? published : Response.json({ error: 'x', message: 'x' }, { status: manifestStatus });
  });
}

function androidShell(versionCode: number) {
  shell.isAndroidShell.mockReturnValue(true);
  shell.shellInfo.mockResolvedValue({ versionCode, versionName: `shell ${versionCode}` });
}

function calledPaths(): string[] {
  return vi.mocked(fetch).mock.calls.map(([input]) => new URL(String(input), 'http://localhost').pathname);
}

/** The version facts of the "Update required" screen: label -> value. */
function versionFacts(): Record<string, string> {
  const list = document.querySelector('dl.facts')!;
  const values = [...list.querySelectorAll('dd')].map((value) => value.textContent!.trim());
  return Object.fromEntries([...list.querySelectorAll('dt')].map((label, index) => [label.textContent, values[index]]));
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <UpdateGate>
        <Routes>
          <Route
            path="/login"
            element={
              <>
                <h1>Login page</h1>
                <Link to="/">Signed in</Link>
              </>
            }
          />
          <Route path="*" element={<h1>App page</h1>} />
        </Routes>
      </UpdateGate>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  shell.isAndroidShell.mockReturnValue(false);
  shell.shellInfo.mockResolvedValue(null);
  shell.installUpdate.mockReset().mockResolvedValue(undefined);
  serve();
});
describe('in a browser', () => {
  it('shows the app at once and asks the server nothing', () => {
    renderAt('/');
    expect(screen.getByRole('heading', { name: 'App page' })).toBeTruthy();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('fakes the shell with ?shell= in demo mode only', async () => {
    serve({ demo: false });
    renderAt('/?shell=required');
    await screen.findByRole('heading', { name: 'App page' });
    expect(screen.queryByText('Update required')).toBeNull();
    expect(calledPaths()).toEqual(['/api/health']);
  });

  it('shows the banner for a faked old shell in demo mode', async () => {
    serve({ demo: true });
    renderAt('/?shell=available');
    await screen.findByText(/An app update is available/);
    expect(screen.getByRole('heading', { name: 'App page' })).toBeTruthy();
  });
});

describe('in the Android app', () => {
  it('shows a dismissible banner when a newer release exists', async () => {
    androidShell(RELEASE - 1);
    renderAt('/');
    const banner = await screen.findByRole('status');
    expect(banner.textContent).toContain(`WealthView ${manifest.versionName}`);
    expect(banner.textContent).toContain('6.0 MB');
    expect(banner.textContent).toContain('Fixes the chart.');
    fireEvent.click(screen.getByRole('button', { name: 'Later' }));
    expect(screen.queryByRole('status')).toBeNull();
    expect(screen.getByRole('heading', { name: 'App page' })).toBeTruthy();
  });

  it('shows nothing when the shell is current', async () => {
    androidShell(RELEASE);
    renderAt('/');
    await waitFor(() => expect(calledPaths()).toContain('/api/app/android/manifest'));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('downloads and installs from the banner, with progress', async () => {
    androidShell(RELEASE - 1);
    let finish = () => {};
    shell.installUpdate.mockImplementation((_manifest, onProgress) => {
      onProgress({ downloaded: 3_000_000, total: 6_000_000 });
      return new Promise<void>((resolve) => (finish = resolve));
    });
    renderAt('/');
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Downloading 50 %');
    expect(shell.installUpdate).toHaveBeenCalledWith(manifest, expect.any(Function));
    finish();
    await screen.findByText('Confirm the installation in the Android dialog.');
  });

  it('offers the login when the session ended before the download', async () => {
    androidShell(RELEASE - 1);
    shell.installUpdate.mockRejectedValueOnce(Object.assign(new Error('Download failed with HTTP 401'), { code: 'http_401' }));
    renderAt('/');
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText(/You've been logged out/);
    // The login page shows no banner; after the login the banner starts fresh and the update works.
    fireEvent.click(screen.getByRole('link', { name: 'Log in' }));
    await screen.findByRole('heading', { name: 'Login page' });
    expect(screen.queryByRole('status')).toBeNull();
    fireEvent.click(screen.getByRole('link', { name: 'Signed in' }));
    await screen.findByRole('status');
    expect(screen.queryByText(/You've been logged out/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Confirm the installation in the Android dialog.');
  });

  it('shows the login page while the shell version is still unknown', async () => {
    shell.isAndroidShell.mockReturnValue(true);
    shell.shellInfo.mockReturnValue(new Promise(() => {}));
    renderAt('/login');
    expect(screen.getByRole('heading', { name: 'Login page' })).toBeTruthy();
  });

  it('shows a failed update and allows another try', async () => {
    androidShell(RELEASE - 1);
    shell.installUpdate.mockRejectedValueOnce(new Error('The download does not match the published checksum'));
    renderAt('/');
    await screen.findByRole('status');
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await screen.findByText('Update failed: The download does not match the published checksum');
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('update required', () => {
  it('blocks the app and offers the update', async () => {
    androidShell(MIN_SHELL_VERSION_CODE - 1);
    renderAt('/');
    await screen.findByRole('heading', { name: 'Update required' });
    expect(screen.queryByRole('heading', { name: 'App page' })).toBeNull();
    await screen.findByText(`${manifest.versionName} (${manifest.versionCode}), 6.0 MB`);
    expect(versionFacts()).toEqual({
      Installed: `shell ${MIN_SHELL_VERSION_CODE - 1} (${MIN_SHELL_VERSION_CODE - 1})`,
      Needed: `${versionNameOf(MIN_SHELL_VERSION_CODE)} (${MIN_SHELL_VERSION_CODE}) or newer`,
      Available: `${manifest.versionName} (${manifest.versionCode}), 6.0 MB`,
    });
    fireEvent.click(screen.getByRole('button', { name: 'Update' }));
    await waitFor(() => expect(shell.installUpdate).toHaveBeenCalledWith(manifest, expect.any(Function)));
  });

  it('does not offer a published APK that is still below the minimum', async () => {
    androidShell(MIN_SHELL_VERSION_CODE - 2);
    serve({ published: { ...manifest, versionName: versionNameOf(MIN_SHELL_VERSION_CODE - 1), versionCode: MIN_SHELL_VERSION_CODE - 1 } });
    renderAt('/');
    await screen.findByText('The server has no update for this app. Get the new version from wherever you installed this one.');
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('still allows the login, then the update', async () => {
    androidShell(MIN_SHELL_VERSION_CODE - 1);
    renderAt('/login');
    await screen.findByRole('heading', { name: 'Login page' });
    expect(calledPaths()).not.toContain('/api/app/android/manifest');
    fireEvent.click(screen.getByRole('link', { name: 'Signed in' }));
    await screen.findByRole('heading', { name: 'Update required' });
    await screen.findByText(`${manifest.versionName} (${manifest.versionCode}), 6.0 MB`);
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(false);
  });

  it('links to the login when signed out', async () => {
    androidShell(MIN_SHELL_VERSION_CODE - 1);
    serve({ manifestStatus: 401 });
    renderAt('/');
    await screen.findByRole('link', { name: 'Log in' });
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(true);
    expect(versionFacts().Available).toBe('Not known yet');
  });

  it('never offers an update of another app', async () => {
    shell.isAndroidShell.mockReturnValue(true);
    shell.shellInfo.mockResolvedValue({ versionCode: MIN_SHELL_VERSION_CODE - 1, versionName: 'old', appId: 'org.example.app' });
    serve({ published: { ...manifest, appId: 'org.example.other' } });
    const { unmount } = renderAt('/');
    await screen.findByText('The server has no update for this app. Get the new version from wherever you installed this one.');
    expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(true);
    unmount();
    serve({ published: { ...manifest, appId: 'org.example.app' } });
    renderAt('/');
    await waitFor(() => expect((screen.getByRole('button', { name: 'Update' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('says so when no release is published', async () => {
    androidShell(MIN_SHELL_VERSION_CODE - 1);
    serve({ manifestStatus: 404 });
    renderAt('/');
    await screen.findByText('The server has no update for this app. Get the new version from wherever you installed this one.');
  });
});

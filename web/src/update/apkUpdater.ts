// TypeScript side of the local ApkUpdater plugin (web/android/.../update/ApkUpdater.kt) and the shell version.
// Capacitor itself is loaded only inside the Android app: a browser never needs it.
import type { PluginListenerHandle } from '@capacitor/core';
import type { AndroidManifestResponse } from '@wealthview/shared';

export interface DownloadProgress {
  downloaded: number;
  /** -1 when the server sent no length. */
  total: number;
}

interface ApkUpdaterPlugin {
  /** The plugin builds the URL itself from the server of the app and this integer; no URL is passed. */
  download(options: { versionCode: number; sha256: string; size: number }): Promise<void>;
  /** Opens the Android installer for the verified download (asks for the install permission first if needed). */
  install(): Promise<void>;
  addListener(event: 'downloadProgress', listener: (progress: DownloadProgress) => void): Promise<PluginListenerHandle>;
}

let registered: ApkUpdaterPlugin | undefined;

/**
 * The plugin, registered once. Wrapped in an object: a Capacitor plugin answers every property with a native call, so
 * a promise resolving to the plugin itself would call its `then`.
 */
async function apkUpdater(): Promise<{ plugin: ApkUpdaterPlugin }> {
  if (!registered) {
    const { registerPlugin } = await import('@capacitor/core');
    registered ??= registerPlugin<ApkUpdaterPlugin>('ApkUpdater');
  }
  return { plugin: registered };
}

export interface ShellInfo {
  versionCode: number;
  versionName: string;
  /** The id Android knows the app by; missing when it cannot be read. */
  appId?: string;
}

/**
 * True inside the Android app, false in a browser. The bridge object the Android app puts into the page before any
 * script runs: what Capacitor's own isNativePlatform() looks at.
 */
export function isAndroidShell(): boolean {
  return Boolean((window as { androidBridge?: unknown }).androidBridge);
}

/** The installed Android shell, or null in a browser. An unreadable version counts as 0 (oldest), never as a browser. */
export async function shellInfo(): Promise<ShellInfo | null> {
  if (!isAndroidShell()) return null;
  try {
    const { App } = await import('@capacitor/app');
    const info = await App.getInfo();
    // `build` is the Android versionCode.
    return { versionCode: Number(info.build) || 0, versionName: info.version, appId: info.id };
  } catch {
    return { versionCode: 0, versionName: 'unknown' };
  }
}

/** Downloads and verifies the APK of `manifest`, then hands it to the Android installer. */
export async function installUpdate(manifest: AndroidManifestResponse, onProgress: (progress: DownloadProgress) => void): Promise<void> {
  if (!isAndroidShell()) throw new Error('Updates can only be installed in the Android app.');
  const { plugin } = await apkUpdater();
  const listener = await plugin.addListener('downloadProgress', onProgress);
  try {
    await plugin.download({ versionCode: manifest.versionCode, sha256: manifest.sha256, size: manifest.size });
  } finally {
    await listener.remove();
  }
  await plugin.install();
}

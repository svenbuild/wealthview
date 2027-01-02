// TypeScript side of the local AppLock plugin (web/android/.../AppLock.kt): the app asks for the fingerprint, the face or
// the phone's code. An app installed before it has no such plugin.
import { isAndroidShell } from './apkUpdater';

/** Seconds the app may be closed before it asks; 0: every time. */
export const APP_LOCK_SECONDS = [0, 30, 60, 300, 900, 3600] as const;

export interface AppLockState {
  /** null: off. */
  seconds: number | null;
  /** The phone has a fingerprint, a face or a screen lock to ask for. */
  possible: boolean;
}

interface AppLockPlugin {
  state(): Promise<{ seconds?: number; possible: boolean }>;
  /** Asks for the fingerprint first. `seconds` missing: off. */
  set(options: { seconds?: number }): Promise<{ changed: boolean }>;
}

let registered: AppLockPlugin | undefined;

async function appLock(): Promise<{ plugin: AppLockPlugin } | null> {
  const { Capacitor, registerPlugin } = await import('@capacitor/core');
  if (!Capacitor.isPluginAvailable('AppLock')) return null;
  registered ??= registerPlugin<AppLockPlugin>('AppLock');
  return { plugin: registered };
}

/** 'old': an Android app from before the lock; null: a browser. */
export async function appLockState(): Promise<AppLockState | 'old' | null> {
  if (!isAndroidShell()) return null;
  const lock = await appLock();
  if (!lock) return 'old';
  const { seconds, possible } = await lock.plugin.state();
  return { seconds: seconds ?? null, possible };
}

/** False: the user did not confirm. */
export async function setAppLock(seconds: number | null): Promise<boolean> {
  const lock = await appLock();
  return (await lock?.plugin.set(seconds === null ? {} : { seconds }))?.changed ?? false;
}

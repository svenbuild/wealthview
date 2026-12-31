// Version rules of the Android shell (DESIGN.md 2.9), shared by the web app, the server route (routes/app.ts),
// web/capacitor.config.ts and scripts/release-android.mjs (plain Node, so: no imports except types, no DOM).
import type { AndroidManifestResponse } from './api';

/**
 * Lowest shell versionCode this web build works with. Raise it only when the web code needs a newer shell
 * (a new plugin or permission); shells below it see the blocking "Update required" screen.
 * 10000 = 1.0.0, the first published shell (0.1.0 was never released). The release script refuses a value above the APK it publishes.
 */
export const MIN_SHELL_VERSION_CODE = 10000;

/** Highest versionCode Android accepts. */
const MAX_VERSION_CODE = 2_100_000_000;

/** versionCode of a semver version: major × 10000 + minor × 100 + patch (1.4.2 -> 10402). Same rule as android/app/build.gradle. */
export function versionCodeOf(versionName: string): number {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(versionName);
  if (!match) throw new Error(`Version "${versionName}" must be plain semver like 1.4.2`);
  const [major, minor, patch] = match.slice(1).map(Number) as [number, number, number];
  if (minor > 99 || patch > 99) throw new Error(`Version "${versionName}": minor and patch must be at most 99`);
  const code = major * 10000 + minor * 100 + patch;
  if (code < 1 || code > MAX_VERSION_CODE) throw new Error(`Version "${versionName}" gives versionCode ${code}, outside 1 to ${MAX_VERSION_CODE}`);
  return code;
}

/** Inverse of versionCodeOf (10402 -> 1.4.2). */
export function versionNameOf(versionCode: number): string {
  return `${Math.floor(versionCode / 10000)}.${Math.floor(versionCode / 100) % 100}.${versionCode % 100}`;
}

/** True for a versionCode Android accepts (positive integer up to 2,100,000,000). */
export function isVersionCode(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_VERSION_CODE;
}

/** File name of a published APK in the release folder (release script writes it, server route reads it). */
export function apkFileName(versionCode: number): string {
  return `wealthview-${versionCode}.apk`;
}

export type UpdateState = 'none' | 'available' | 'required';

/**
 * What the app shows. `shellVersionCode` null = not inside the Android shell (browser): never an update.
 * `manifestVersionCode` null = no release published (or not loaded yet).
 */
export function updateState(shellVersionCode: number | null, manifestVersionCode: number | null, minShellVersionCode = MIN_SHELL_VERSION_CODE): UpdateState {
  if (shellVersionCode === null) return 'none';
  if (shellVersionCode < minShellVersionCode) return 'required';
  if (manifestVersionCode !== null && manifestVersionCode > shellVersionCode) return 'available';
  return 'none';
}

/** Checks a release manifest (written by the release script, served by the server). Throws with the first problem. */
export function parseManifest(value: unknown): AndroidManifestResponse {
  const fail = (problem: string): never => {
    throw new Error(`Invalid Android manifest: ${problem}`);
  };
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return fail('not an object');
  const data = value as Record<string, unknown>;
  const { appId, versionName, versionCode, sha256, size, notes, publishedAt } = data;
  if (typeof versionName !== 'string') return fail('versionName missing');
  let expectedCode: number;
  try {
    expectedCode = versionCodeOf(versionName);
  } catch (error) {
    return fail((error as Error).message);
  }
  if (versionCode !== expectedCode) return fail(`versionCode ${String(versionCode)} does not match versionName ${versionName} (${expectedCode})`);
  if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return fail('sha256 must be 64 lowercase hex characters');
  if (typeof size !== 'number' || !Number.isInteger(size) || size <= 0) return fail('size must be a positive integer');
  if (typeof notes !== 'string') return fail('notes missing');
  if (typeof publishedAt !== 'string' || Number.isNaN(Date.parse(publishedAt)) || new Date(publishedAt).toISOString() !== publishedAt) {
    return fail('publishedAt must be an ISO UTC time');
  }
  if (appId !== undefined && (typeof appId !== 'string' || !/^[A-Za-z]\w*(\.[A-Za-z]\w*)+$/.test(appId))) return fail('appId must look like org.example.app');
  return { ...(appId === undefined ? {} : { appId }), versionName, versionCode: expectedCode, sha256, size, notes, publishedAt };
}

/**
 * The hosted WealthView URL the APK loads (build-time setting WV_SERVER_URL, see web/capacitor.config.ts).
 * Only a bare https origin is accepted: the ApkUpdater plugin builds its download URL from this host.
 */
export function parseServerUrl(value: string): { origin: string } {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`WV_SERVER_URL "${value}" is not a URL`);
  }
  if (url.protocol !== 'https:') throw new Error(`WV_SERVER_URL "${value}" must use https`);
  // No port: the download URL of the ApkUpdater plugin is built from the host name alone.
  if (url.username || url.password || url.port || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`WV_SERVER_URL "${value}" must be a bare origin without a port, like https://wealthview.example.net`);
  }
  return { origin: url.origin };
}

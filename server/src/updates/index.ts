// Whether there is a newer version of WealthView: asked once a day where its source code is (GitHub), and only shown. The request
// says nothing about the user or the installation, and it can be switched off under Settings. Installing is up to the operator:
// this app never gets the rights that would need (docs/UPDATE.md).
import { createHash } from 'node:crypto';
import { mkdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { apkFileName, parseManifest, versionCodeOf, type AndroidManifestResponse, type Logger, type RateLimitedHttp, type VersionCheck, type VersionCheckRequest } from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { getSetting, setSetting } from '../db/repo/settings';
import { errorMessage } from '../errorMessage';
import { readLimited } from '../http/readLimited';
import { RequestError } from '../sync/index';

export const RELEASES_HOST = 'api.github.com';
const ASK_EVERY_MS = 24 * 3_600_000;
/** After a failure (offline, limit of GitHub) not at every step of the scheduler. */
const AGAIN_MS = 3_600_000;
const [CHOICE, FOUND, APK] = ['updates', 'updates_found', 'updates_apk'] as const;
const MAX_NOTES = 12;
/** Finding the links in a line of 100'000 brackets takes seconds. */
const MAX_LINE = 2000;
/** Where GitHub keeps the files of a release. */
const DOWNLOAD_HOSTS = ['release-assets.githubusercontent.com', 'objects.githubusercontent.com'];
const MAX_APK_BYTES = 100 * 1024 * 1024;

interface Release {
  tag_name?: unknown;
  html_url?: unknown;
  body?: unknown;
  draft?: unknown;
  prerelease?: unknown;
  assets?: unknown;
}
interface Found {
  version: string;
  notes: string[];
  security: boolean;
  url: string;
  beta: boolean;
}

/** 1.2.3 and 1.2.3-beta.4 as numbers that sort; null for anything else. */
function parts(version: string): number[] | null {
  const match = /^v?(\d{1,4})\.(\d{1,4})\.(\d{1,4})(?:-beta\.?(\d{1,4})?)?$/.exec(version);
  // A beta comes before its version.
  return match ? [Number(match[1]), Number(match[2]), Number(match[3]), version.includes('-') ? Number(match[4] ?? 0) : Infinity] : null;
}
export function isNewer(version: string, than: string): boolean {
  const [a, b] = [parts(version), parts(than)];
  if (!a || !b) return false;
  const index = a.findIndex((value, at) => value !== b[at]);
  return index >= 0 && a[index]! > b[index]!;
}

/** The points of a release text, as plain lines. */
function notesOf(body: string): string[] {
  return body
    .split(/\r?\n/)
    .flatMap((line) => /^\s*[-*] +(.+)$/.exec(line.slice(0, MAX_LINE))?.[1] ?? [])
    .map((line) => line.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`]/g, '').trim().slice(0, 300))
    .filter(Boolean)
    .slice(0, MAX_NOTES);
}
/** The text of a release has a part "Security" when it closes a hole. */
const isSecurity = (body: string) => /^#+ *security\b/im.test(body);

interface ApkRelease {
  versionCode: number;
  manifest: string;
  apk: string;
}
/** The Android app of the newest version up to the running one: a newer app could ask for what this server does not know yet. */
function apkRelease(releases: Release[], repo: string, version: string): ApkRelease | null {
  const found = releases.flatMap((release) => {
    const name = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/, '') : '';
    if (release.draft === true || release.prerelease === true || !/^\d+\.\d+\.\d+$/.test(name) || isNewer(name, version)) return [];
    const versionCode = versionCodeOf(name);
    const addressOf = (file: string) => {
      const address = `https://github.com/${repo}/releases/download/${String(release.tag_name)}/${file}`;
      return Array.isArray(release.assets) && (release.assets as { browser_download_url?: unknown }[]).some((asset) => asset.browser_download_url === address) ? address : null;
    };
    const [manifest, apk] = [addressOf('manifest.json'), addressOf(apkFileName(versionCode))];
    return manifest && apk ? [{ versionCode, manifest, apk }] : [];
  });
  return found.reduce<ApkRelease | null>((best, item) => (best === null || item.versionCode > best.versionCode ? item : best), null);
}

interface UpdateDeps {
  db: Db;
  config: Pick<Config, 'demo' | 'version' | 'sourceUrl' | 'now'>;
  http: RateLimitedHttp;
  log: Logger;
}

/** "owner/repo" of the source code; null when it is not on GitHub: nobody to ask. */
const repoOf = (sourceUrl: string) => /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(sourceUrl)?.[1] ?? null;

export function updateSettings({ db, config }: Pick<UpdateDeps, 'db' | 'config'>): VersionCheck {
  const { check = true, beta = false } = JSON.parse(getSetting(db, CHOICE) ?? '{}') as { check?: boolean; beta?: boolean };
  const isPossible = !config.demo && repoOf(config.sourceUrl) !== null;
  const found = (JSON.parse(getSetting(db, FOUND) ?? '[]') as Found[]).filter((item) => (beta || !item.beta) && isNewer(item.version, config.version));
  const newest = found.reduce<Found | null>((best, item) => (best === null || isNewer(item.version, best.version) ? item : best), null);
  return {
    check: isPossible ? check : null,
    beta,
    newer: check && isPossible && newest ? { version: newest.version, notes: newest.notes, url: newest.url, security: found.some((item) => item.security) } : null,
  };
}

export function createUpdateCheck({ db, config, http, log }: UpdateDeps) {
  let nextAt = 0;
  /** Asks when it is time; errors are logged, never thrown. */
  async function refresh(): Promise<void> {
    const repo = repoOf(config.sourceUrl);
    const now = config.now().getTime();
    if (!repo || !updateSettings({ db, config }).check || now < nextAt) return;
    nextAt = now + AGAIN_MS;
    try {
      const releases = await http.json<Release[]>(`https://${RELEASES_HOST}/repos/${repo}/releases?per_page=30`, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'WealthView' }, maxRetries: 0 });
      const found = (Array.isArray(releases) ? releases : []).flatMap((release): Found[] => {
        const version = typeof release.tag_name === 'string' ? release.tag_name.replace(/^v/, '') : '';
        const url = typeof release.html_url === 'string' ? release.html_url : '';
        const body = typeof release.body === 'string' ? release.body : '';
        if (release.draft === true || !isNewer(version, config.version) || !url.startsWith(`https://github.com/${repo}/`)) return [];
        return [{ version, url, notes: notesOf(body), security: isSecurity(body), beta: release.prerelease === true || version.includes('-') }];
      });
      setSetting(db, FOUND, JSON.stringify(found));
      const apk = apkRelease(Array.isArray(releases) ? releases : [], repo, config.version);
      if (apk) setSetting(db, APK, JSON.stringify(apk));
      nextAt = now + ASK_EVERY_MS;
    } catch (error) {
      log.info('No answer about newer versions', { error: errorMessage(error) });
    }
  }
  let fetching: Promise<void> | null = null;
  /** A phone asks at every start: what failed is not loaded again each time (up to 100 MB). */
  let fetchAgainAt = 0;
  /**
   * Fetches the Android app into the release folder when it is newer than what is there: its manifest is the last file, so
   * it is never offered by halves. An app with another id was put there by who runs this server, for their phones: it stays.
   */
  async function fetchApk(have: AndroidManifestResponse | null, folder: string): Promise<void> {
    const release = JSON.parse(getSetting(db, APK) ?? 'null') as ApkRelease | null;
    if (!release || release.versionCode <= (have?.versionCode ?? 0) || !updateSettings({ db, config }).check) return;
    const load = async (address: string, most: number, timeoutMs: number) => {
      const response = await http.request(address, { redirectHosts: DOWNLOAD_HOSTS, maxRetries: 1, maxBytes: most, timeoutMs, headers: { 'user-agent': 'WealthView' } });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return readLimited(response, most);
    };
    const text = await load(release.manifest, 64 * 1024, 30_000);
    const manifest = parseManifest(JSON.parse(text.toString('utf8')));
    if (manifest.versionCode !== release.versionCode) throw new Error('The manifest is of another version');
    if (have && have.appId !== manifest.appId) {
      fetchAgainAt = config.now().getTime() + AGAIN_MS;
      return;
    }
    const apk = await load(release.apk, MAX_APK_BYTES, 10 * 60_000);
    if (apk.length !== manifest.size || createHash('sha256').update(apk).digest('hex') !== manifest.sha256) throw new Error('The app is not the one of its manifest');
    await mkdir(folder, { recursive: true });
    for (const [name, content] of [[apkFileName(manifest.versionCode), apk], ['manifest.json', text]] as const) {
      const file = join(folder, name);
      await writeFile(`${file}.part`, content);
      await rename(`${file}.part`, file);
    }
    log.info('Android app fetched', { version: manifest.versionName });
  }

  return {
    refresh,
    /** For a phone that asks: in the background, it asks again at its next start. */
    fetchApk(have: AndroidManifestResponse | null, folder: string): Promise<void> {
      if (config.now().getTime() < fetchAgainAt) return Promise.resolve();
      fetching ??= fetchApk(have, folder)
        .catch((error: unknown) => {
          fetchAgainAt = config.now().getTime() + AGAIN_MS;
          log.warn('Android app not fetched', { error: errorMessage(error) });
        })
        .finally(() => (fetching = null));
      return fetching;
    },
    choose(input: Partial<VersionCheckRequest>): VersionCheck {
      const before = updateSettings({ db, config });
      for (const value of [input.check, input.beta]) if (value !== undefined && typeof value !== 'boolean') throw new RequestError(400, 'Only on or off');
      setSetting(db, CHOICE, JSON.stringify({ check: input.check ?? before.check ?? true, beta: input.beta ?? before.beta }));
      if (input.check === false) setSetting(db, FOUND, '[]');
      if (input.check || input.beta) nextAt = 0;
      return updateSettings({ db, config });
    },
  };
}
export type UpdateCheck = ReturnType<typeof createUpdateCheck>;

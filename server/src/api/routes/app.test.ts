// Android update routes (DESIGN.md 2.9) and the publish part of scripts/release-android.mjs, which writes the folder
// these routes read.
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { API_ROUTES } from '@wealthview/shared';
import rootPackage from '../../../../package.json';
// @ts-expect-error -- plain Node script without type declarations
import * as release from '../../../../scripts/release-android.mjs';
import { MIN_SHELL_VERSION_CODE, versionCodeOf, versionNameOf } from '@wealthview/shared';
import { createTestServer } from '../../testServer';
import { APK_CONTENT_TYPE, DEMO_MANIFEST, releaseDir } from './app';

type TestServer = Awaited<ReturnType<typeof createTestServer>>;

// Two releases at or above the minimum shell, so raising MIN_SHELL_VERSION_CODE never breaks these tests.
const FIRST = Math.max(MIN_SHELL_VERSION_CODE, 10000);
const SECOND = FIRST + 1;
const FIRST_NAME = versionNameOf(FIRST);
const SECOND_NAME = versionNameOf(SECOND);

let server: TestServer;
let work: string;

/** A dummy APK with recognizable bytes. */
function dummyApk(name: string, content: string): string {
  const path = join(work, name);
  writeFileSync(path, content);
  return path;
}

/** Publishes like `npm run android:release` does after the build, into the test server's release folder. */
function publish(versionName: string, content: string, target = release.localTarget(releaseDir(server.config))) {
  const apkPath = dummyApk(`app-${versionName}.apk`, content);
  const manifest = release.buildManifest({ apkPath, versionName, notes: `Notes for ${versionName}`, publishedAt: '2026-11-21T10:00:00.000Z' });
  release.publishRelease({ apkPath, manifest, target });
  return manifest;
}

beforeEach(async () => {
  server = await createTestServer();
  work = mkdtempSync(join(tmpdir(), 'wv-app-test-'));
  // The routes read config at request time: point the data folder at a fresh one, outside demo mode.
  server.config.dataDir = join(work, 'data');
  server.config.demo = false;
  mkdirSync(releaseDir(server.config), { recursive: true });
});

afterEach(async () => {
  await server.app.close();
  rmSync(work, { recursive: true, force: true });
});

describe('GET /api/app/android/manifest', () => {
  it('answers 404 when no release exists', async () => {
    const response = await server.inject({ method: 'GET', url: '/api/app/android/manifest' });
    expect(response.statusCode).toBe(404);
    expect(response.json().error).toBe('not_found');
  });

  it('serves the published manifest with all fields', async () => {
    const manifest = publish(FIRST_NAME, 'apk one');
    const response = await server.inject({ method: 'GET', url: '/api/app/android/manifest' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.json()).toEqual(manifest);
    expect(manifest).toEqual({
      versionName: FIRST_NAME,
      versionCode: FIRST,
      sha256: createHash('sha256').update('apk one').digest('hex'),
      size: 'apk one'.length,
      notes: `Notes for ${FIRST_NAME}`,
      publishedAt: '2026-11-21T10:00:00.000Z',
    });
  });

  it('answers 500 for an invalid manifest instead of serving it', async () => {
    writeFileSync(join(releaseDir(server.config), 'manifest.json'), JSON.stringify({ versionName: '1.0.0', versionCode: 99 }));
    const response = await server.inject({ method: 'GET', url: '/api/app/android/manifest' });
    expect(response.statusCode).toBe(500);
    expect(response.json().error).toBe('invalid_release');
  });

  it('serves only the demo manifest and no APK in demo mode', async () => {
    publish(FIRST_NAME, 'apk one');
    server.config.demo = true;
    const response = await server.inject({ method: 'GET', url: '/api/app/android/manifest' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(DEMO_MANIFEST);
    // The demo release is newer than the faked demo shell (web/src/update/UpdateGate.tsx).
    expect(DEMO_MANIFEST.versionCode).toBeGreaterThan(MIN_SHELL_VERSION_CODE);
    expect((await server.inject({ method: 'GET', url: `/api/app/android/apk/${FIRST}` })).statusCode).toBe(404);
  });
});

describe('GET /api/app/android/apk/:versionCode', () => {
  it('streams exactly that APK with content type and length', async () => {
    const manifest = publish(FIRST_NAME, 'apk one bytes');
    const response = await server.inject({ method: 'GET', url: `/api/app/android/apk/${manifest.versionCode}` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe(APK_CONTENT_TYPE);
    expect(response.headers['content-length']).toBe(String(manifest.size));
    expect(response.headers['content-disposition']).toBe(`attachment; filename="wealthview-${FIRST}.apk"`);
    expect(response.body).toBe('apk one bytes');
    expect(release.sha256OfFile(join(releaseDir(server.config), `wealthview-${FIRST}.apk`))).toBe(manifest.sha256);
  });

  it('still serves the previous APK after a new publish', async () => {
    publish(FIRST_NAME, 'apk one');
    const second = publish(SECOND_NAME, 'apk two');
    const manifest = await server.inject({ method: 'GET', url: '/api/app/android/manifest' });
    expect(manifest.json()).toEqual(second);
    expect((await server.inject({ method: 'GET', url: `/api/app/android/apk/${SECOND}` })).body).toBe('apk two');
    expect((await server.inject({ method: 'GET', url: `/api/app/android/apk/${FIRST}` })).body).toBe('apk one');
  });

  it.each(['abc', '1.5', '-1', '0', '010', '1e3', '0x10', '99999999999', '..%2fmanifest.json', '10000%00'])('rejects versionCode %s with 400', async (code) => {
    publish(FIRST_NAME, 'apk one');
    const response = await server.inject({ method: 'GET', url: `/api/app/android/apk/${code}` });
    expect(response.statusCode).toBe(400);
    expect(response.json().error).toBe('invalid_version_code');
  });

  it('never serves a file outside the APK names', async () => {
    publish(FIRST_NAME, 'apk one');
    for (const url of ['/api/app/android/apk/%2e%2e', '/api/app/android/apk/../manifest', '/api/app/android/apk/%2e%2e%2fmanifest.json']) {
      // `..` may be normalized to another route (e.g. the manifest), but never to a file sent as an APK.
      const response = await server.inject({ method: 'GET', url });
      expect(response.headers['content-type'], url).not.toBe(APK_CONTENT_TYPE);
    }
  });

  it('answers 404 when no APK exists for that versionCode', async () => {
    expect((await server.inject({ method: 'GET', url: `/api/app/android/apk/${FIRST}` })).statusCode).toBe(404);
    // A folder with an APK name is not a file.
    mkdirSync(join(releaseDir(server.config), `wealthview-${SECOND}.apk`));
    expect((await server.inject({ method: 'GET', url: `/api/app/android/apk/${SECOND}` })).statusCode).toBe(404);
  });
});

describe('access', () => {
  it('answers 401 on both routes without a session', async () => {
    publish(FIRST_NAME, 'apk one');
    for (const url of ['/api/app/android/manifest', `/api/app/android/apk/${FIRST}`]) {
      expect((await server.app.inject({ method: 'GET', url })).statusCode, url).toBe(401);
    }
  });

  it('has no route that writes to the release folder', async () => {
    const appRoutes = Object.values(API_ROUTES).filter((route) => route.path.startsWith('/api/app/'));
    expect(appRoutes.every((route) => route.method === 'GET')).toBe(true);
    publish(FIRST_NAME, 'apk one');
    const before = readdirSync(releaseDir(server.config)).sort();
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE'] as const) {
      for (const url of ['/api/app/android/manifest', `/api/app/android/apk/${FIRST}`, `/api/app/android/apk/${SECOND}`, '/api/app/android/apk']) {
        const response = await server.inject({ method, url, payload: { versionCode: SECOND } });
        expect(response.statusCode, `${method} ${url}`).toBe(404);
      }
    }
    expect(readdirSync(releaseDir(server.config)).sort()).toEqual(before);
    expect(readFileSync(join(releaseDir(server.config), `wealthview-${FIRST}.apk`), 'utf8')).toBe('apk one');
  });
});

describe('release script', () => {
  it('writes a manifest with all fields valid and the sha256 of the APK', () => {
    const apkPath = dummyApk('app.apk', 'release bytes');
    const manifest = release.buildManifest({ apkPath, versionName: '1.4.2', notes: 'Fixes', publishedAt: '2026-11-21T10:00:00.000Z' });
    expect(manifest).toEqual({
      versionName: '1.4.2',
      versionCode: 10402,
      sha256: createHash('sha256').update('release bytes').digest('hex'),
      size: 13,
      notes: 'Fixes',
      publishedAt: '2026-11-21T10:00:00.000Z',
    });
    expect(() => release.buildManifest({ apkPath, versionName: '1.4', notes: '', publishedAt: '2026-11-21T10:00:00.000Z' })).toThrow(/semver/);
    expect(() => release.buildManifest({ apkPath, versionName: '1.4.2', notes: '', publishedAt: 'yesterday' })).toThrow(/publishedAt/);
  });

  it('uploads the APK, then the manifest, each as .tmp renamed into place', () => {
    const folder = releaseDir(server.config);
    const local = release.localTarget(folder);
    const steps: string[] = [];
    // The temporary names carry a random part per run.
    const runless = (name: string) => name.replace(/\.[0-9a-f]{12}\.tmp$/, '.<run>.tmp');
    const recording = {
      description: 'recording',
      readManifest: () => local.readManifest(),
      upload(file: string, name: string) {
        // When the manifest arrives, the APK it names is already complete.
        if (name.startsWith('manifest.json.')) expect(readFileSync(join(folder, `wealthview-${SECOND}.apk`), 'utf8')).toBe('apk two');
        steps.push(`upload ${runless(name)}`);
        local.upload(file, name);
      },
      rename(from: string, to: string) {
        // The old manifest stays valid until the rename.
        expect(local.readManifest().versionCode).toBe(FIRST);
        steps.push(`rename ${runless(from)} ${to}`);
        local.rename(from, to);
      },
    };
    publish(FIRST_NAME, 'apk one');
    publish(SECOND_NAME, 'apk two', recording);
    expect(steps).toEqual([
      `upload wealthview-${SECOND}.apk.<run>.tmp`,
      `rename wealthview-${SECOND}.apk.<run>.tmp wealthview-${SECOND}.apk`,
      'upload manifest.json.<run>.tmp',
      'rename manifest.json.<run>.tmp manifest.json',
    ]);
    expect(readdirSync(folder).sort()).toEqual(['manifest.json', `wealthview-${FIRST}.apk`, `wealthview-${SECOND}.apk`]);
    expect(local.readManifest().versionCode).toBe(SECOND);
  });

  it('refuses a versionCode that is not higher than the published one', () => {
    publish(SECOND_NAME, 'apk two');
    expect(() => publish(SECOND_NAME, 'again')).toThrow(`not higher than the published ${SECOND}`);
    expect(() => publish(FIRST_NAME, 'older')).toThrow(/not higher/);
    // The refused runs uploaded nothing.
    expect(readdirSync(releaseDir(server.config)).sort()).toEqual(['manifest.json', `wealthview-${SECOND}.apk`]);
    expect(readFileSync(join(releaseDir(server.config), `wealthview-${SECOND}.apk`), 'utf8')).toBe('apk two');
  });

  it('refuses a MIN_SHELL_VERSION_CODE above the APK it publishes', () => {
    expect(() => release.checkRelease({ versionCode: 10001, published: null, minShellVersionCode: 10002 })).toThrow(/MIN_SHELL_VERSION_CODE 10002/);
    expect(() => release.checkRelease({ versionCode: 10002, published: null, minShellVersionCode: 10002 })).not.toThrow();
    // The constant of this web build fits the version this repo would release.
    expect(() => release.checkRelease({ versionCode: versionCodeOf(rootPackage.version), published: null })).not.toThrow();
  });

  it('accepts only safe ssh targets', () => {
    expect(release.sshTarget('core@nas.local:/srv/wealthview/data/releases/android').description).toContain('core@');
    for (const bad of ['core@nas:relative/path', 'core@nas:/path with space', 'core@nas:/x;rm -rf /', 'core@nas:/$(id)', '-oProxyCommand=x@nas:/x', 'core@-nas:/x']) {
      expect(() => release.sshTarget(bad), bad).toThrow(/WV_RELEASE_TARGET/);
    }
    expect(() => release.releaseTarget('')).toThrow(/WV_RELEASE_TARGET/);
  });

  it('publishes over ssh with legacy scp (-O), APK renamed first, manifest renamed last', () => {
    const calls: string[][] = [];
    // Records the commands instead of running them; the published manifest is read over ssh (none yet).
    const recorder = (command: string, args: string[]) => {
      calls.push([command, ...args]);
      return '';
    };
    const dir = '/srv/wealthview/data/releases/android';
    const target = release.sshTarget(`core@nas.local:${dir}`, recorder);
    const manifest = publish(SECOND_NAME, 'apk two', target);
    // Both temporary names carry the same random part of this run.
    const runId = /\.([0-9a-f]{12})\.tmp$/.exec(calls[1]?.at(-1) ?? '')?.[1];
    expect(runId).toBeDefined();
    const apk = `${dir}/wealthview-${SECOND}.apk`;
    expect(calls).toEqual([
      ['ssh', '--', 'core@nas.local', `if [ -f ${dir}/manifest.json ]; then cat ${dir}/manifest.json; fi`],
      ['scp', '-O', '-q', '--', join(work, `app-${SECOND_NAME}.apk`), `core@nas.local:${apk}.${runId}.tmp`],
      ['ssh', '--', 'core@nas.local', `mv -f ${apk}.${runId}.tmp ${apk}`],
      ['scp', '-O', '-q', '--', expect.stringMatching(/manifest\.json$/), `core@nas.local:${dir}/manifest.json.${runId}.tmp`],
      ['ssh', '--', 'core@nas.local', `mv -f ${dir}/manifest.json.${runId}.tmp ${dir}/manifest.json`],
    ]);
    expect(manifest.versionCode).toBe(SECOND);
  });

  it('accepts only an APK signed by the release key', () => {
    const certs = (digest: string, signer = 1) =>
      `Signer #${signer} certificate DN: CN=WealthView, O=Example\r\nSigner #${signer} certificate SHA-256 digest: ${digest}\r\nSigner #${signer} certificate SHA-1 digest: ${'a'.repeat(40)}\r\n`;
    const releaseKey = release.RELEASE_CERT_SHA256.replaceAll(':', '').toLowerCase();
    // Real output of apksigner 35 for the 1.0.0 APK (CRLF on Windows).
    if (!process.env.WV_RELEASE_CERT) expect(releaseKey).toBe('3c46f314e0b12ba5a99528400337f017946876c63085a8bab22252bc32bfb83a');
    const otherKey = '0'.repeat(64);
    expect(() => release.checkSigner(certs(releaseKey))).not.toThrow();
    expect(() => release.checkSigner(certs(releaseKey.toUpperCase()))).not.toThrow();
    expect(() => release.checkSigner(certs(otherKey))).toThrow(/not signed with the release key/);
    expect(() => release.checkSigner('')).toThrow(/no signer certificate/);
    expect(() => release.checkSigner('Verifies\r\n')).toThrow(/no signer certificate/);
    // Every signer counts: a second one, or a v3.1 signer for newer Android versions, with another key is refused.
    expect(() => release.checkSigner(certs(releaseKey) + certs(otherKey, 2))).toThrow(/not signed with the release key/);
    const v31 = (digest: string) => `Signer (minSdkVersion=33, maxSdkVersion=2147483647) certificate SHA-256 digest: ${digest}\r\n`;
    expect(() => release.checkSigner(certs(releaseKey) + v31(releaseKey))).not.toThrow();
    expect(() => release.checkSigner(certs(releaseKey) + v31(otherKey))).toThrow(/not signed with the release key/);
    // A certificate subject that imitates a digest line is refused, never read as a signer.
    const fakeDn = `Signer #1 certificate DN: CN=x Signer #1 certificate SHA-256 digest: ${releaseKey}\r\n`;
    expect(() => release.checkSigner(fakeDn)).toThrow(/not signed with the release key/);
    // Any other line with a digest fails closed.
    const stamp = `Source Stamp Signer certificate SHA-256 digest: ${releaseKey}\r\n`;
    expect(() => release.checkSigner(certs(releaseKey) + stamp)).toThrow(/Source Stamp/);
  });

  it('publishes to WV_RELEASE_TARGET without arguments (notes from the tag)', () => {
    const folder = releaseDir(server.config);
    const options = release.releaseOptions([], { WV_RELEASE_TARGET: folder, WV_RELEASE_NOTES: 'ignored' });
    expect(options).toEqual({ buildOnly: false, target: expect.objectContaining({ description: folder }) });
    expect(() => release.releaseOptions([], {})).toThrow(/WV_RELEASE_TARGET/);
  });

  it('--build-only writes into a local folder with notes from WV_RELEASE_NOTES, never over ssh', () => {
    const folder = mkdtempSync(join(work, 'build-only-'));
    const options = release.releaseOptions(['--build-only', folder], { WV_RELEASE_NOTES: '  First release \n', WV_RELEASE_TARGET: 'core@nas:/x' });
    expect(options.buildOnly).toBe(true);
    expect(options.notes).toBe('First release');
    // Writes exactly the files to upload by hand: the APK, then manifest.json.
    publish(FIRST_NAME, 'apk one', options.target);
    expect(readdirSync(folder).sort()).toEqual(['manifest.json', `wealthview-${FIRST}.apk`]);
    expect(options.target.readManifest().versionCode).toBe(FIRST);

    const notes = { WV_RELEASE_NOTES: 'Notes' };
    expect(() => release.releaseOptions(['--build-only', folder], {})).toThrow(/WV_RELEASE_NOTES/);
    expect(() => release.releaseOptions(['--build-only', folder], { WV_RELEASE_NOTES: '  ' })).toThrow(/WV_RELEASE_NOTES/);
    expect(() => release.releaseOptions(['--build-only', 'core@nas:/srv/releases'], notes)).toThrow(/not an existing local folder/);
    expect(() => release.releaseOptions(['--build-only', join(folder, 'manifest.json')], notes)).toThrow(/not an existing local folder/);
    for (const bad of [['--build-only'], ['--buildonly', folder], ['--build-only', folder, 'extra']]) {
      expect(() => release.releaseOptions(bad, notes), bad.join(' ')).toThrow(/Usage/);
    }
  });
});

// Android update routes (DESIGN.md 2.9) and the start answer of the app. All need a session (auth plugin). The server only reads the release folder <dataDir>/releases/android/ (manifest.json +
// wealthview-<versionCode>.apk, written by scripts/release-android.mjs); no route writes to it.
import { createReadStream } from 'node:fs';
import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import type { AndroidManifestResponse } from '@wealthview/shared';
import { apkFileName, isVersionCode, MIN_SHELL_VERSION_CODE, parseManifest, versionNameOf } from '@wealthview/shared';
import type { Config } from '../../config';
import { lockSeconds } from '../../auth/lock';
import { updateSettings } from '../../updates/index';
import { defineRoute, savedMode } from '../define';
import type { ApiDeps } from '../index';
import { logoAddresses } from './logos';
import { viewsAnswer } from './views';

export const APK_CONTENT_TYPE = 'application/vnd.android.package-archive';

/**
 * Demo mode: a fixed manifest one step above the minimum shell, so both update screens can be shown. The demo never
 * reads the release folder and serves no APK (the sha256 is a placeholder).
 */
export const DEMO_MANIFEST: AndroidManifestResponse = {
  versionName: versionNameOf(MIN_SHELL_VERSION_CODE + 1),
  versionCode: MIN_SHELL_VERSION_CODE + 1,
  sha256: 'd2c5f0b1e9a84c7f3b6e0a1d4c8f2b5e9a7c3d1f0e8b6a4c2d0f9e7b5a3c1d8e',
  size: 6_291_456,
  notes: 'Faster start and a new app icon.',
  publishedAt: '2026-11-18T12:00:00.000Z',
};

/** Read at request time, so a new release shows up without a restart. */
export function releaseDir(config: Config): string {
  return join(config.dataDir, 'releases', 'android');
}

/** The published manifest, or null when none exists. Throws when the file is not a valid manifest. */
async function readManifest(config: Config): Promise<AndroidManifestResponse | null> {
  let text: string;
  try {
    text = await readFile(join(releaseDir(config), 'manifest.json'), 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  return parseManifest(JSON.parse(text));
}

export const appRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  defineRoute(app, 'androidManifest', async (request, reply) => {
    reply.header('cache-control', 'no-store');
    // The demo never reads the release folder.
    if (deps.config.demo) return DEMO_MANIFEST;
    let manifest: AndroidManifestResponse | null;
    try {
      manifest = await readManifest(deps.config);
    } catch (error) {
      request.log.error({ err: error }, 'Android release manifest is invalid');
      return reply.code(500).send({ error: 'invalid_release', message: 'The published Android release is invalid' });
    }
    void deps.updates.fetchApk(manifest, releaseDir(deps.config));
    if (!manifest) return reply.code(404).send({ error: 'not_found', message: 'No Android release published' });
    return manifest;
  });

  defineRoute(app, 'androidApk', async (request, reply) => {
    // Digits only (no sign, no leading zero, no exponent), so the file name is always wealthview-<integer>.apk.
    const text = request.params.versionCode;
    const versionCode = /^[1-9][0-9]*$/.test(text) ? Number(text) : NaN;
    if (!isVersionCode(versionCode)) {
      return reply.code(400).send({ error: 'invalid_version_code', message: 'versionCode must be a positive integer' });
    }
    if (deps.config.demo) return reply.code(404).send({ error: 'not_found', message: 'The demo has no APK' });
    const file = join(releaseDir(deps.config), apkFileName(versionCode));
    // A regular file only (no folder, no link).
    const info = await lstat(file).catch(() => null);
    if (!info?.isFile()) return reply.code(404).send({ error: 'not_found', message: `No APK for versionCode ${versionCode}` });
    reply
      .header('content-type', APK_CONTENT_TYPE)
      .header('content-length', info.size)
      .header('content-disposition', `attachment; filename="${apkFileName(versionCode)}"`)
      .header('cache-control', 'no-store');
    return reply.send(createReadStream(file));
  });

  // Everything the signed-in app asks for when it starts, in one answer.
  defineRoute(app, 'boot', async () => ({ demo: deps.config.demo, displayMode: savedMode(deps.db), logos: logoAddresses(deps), views: viewsAnswer(deps.db), newer: updateSettings(deps).newer, demoLook: deps.config.demoLook === true, lockSeconds: lockSeconds(deps.db) }));
};

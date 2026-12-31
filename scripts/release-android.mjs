// Android build and release (DESIGN.md 2.8, 2.9; steps in docs/RELEASE.md).
//   npm run android:build    -> debug: cap sync, Kotlin unit tests, debug APK (CI and dev PC)
//   npm run android:release  -> release: checks, cap sync, Kotlin unit tests, signed APK, apksigner verify,
//                               signer check, manifest, upload to the server (APK, then manifest, each under a temporary name, renamed)
//   npm run android:release -- --build-only <folder>
//                            -> the same release build before the tag exists, written into a local folder (no upload)
// Settings (environment): WV_APP_ID (required for release, never changes), WV_SERVER_URL (an app for this one server; without it the app asks for the address), WV_KEYSTORE_PATH, WV_KEYSTORE_PASSWORD,
// WV_KEY_ALIAS, WV_KEY_PASSWORD (release signing), WV_RELEASE_TARGET (user@host:/abs/dir via ssh/scp, or a local folder),
// WV_RELEASE_NOTES (only with --build-only; a normal release takes the notes from the tag).
// The functions below are exported for server/src/api/routes/app.test.ts; nothing runs on import.
import { spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apkFileName, MIN_SHELL_VERSION_CODE, parseManifest, parseServerUrl, versionCodeOf } from '../shared/src/version.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB_DIR = join(ROOT, 'web');
const ANDROID_DIR = join(WEB_DIR, 'android');
const WINDOWS = process.platform === 'win32';

const MANIFEST_FILE = 'manifest.json';

export function sha256OfFile(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

/** Manifest of an APK file, validated with the same rules the server applies. */
export function buildManifest({ apkPath, appId, versionName, notes, publishedAt }) {
  return parseManifest({
    appId,
    versionName,
    versionCode: versionCodeOf(versionName),
    sha256: sha256OfFile(apkPath),
    size: statSync(apkPath).size,
    notes,
    publishedAt,
  });
}

/**
 * Refuses a release that would break updates: the versionCode must be higher than the published one, and the web
 * build's MIN_SHELL_VERSION_CODE must not be above the APK being published (no shell could satisfy it).
 */
export function checkRelease({ versionCode, published, minShellVersionCode = MIN_SHELL_VERSION_CODE }) {
  if (published && versionCode <= published.versionCode) {
    throw new Error(`versionCode ${versionCode} is not higher than the published ${published.versionCode} (${published.versionName}); bump the version in package.json`);
  }
  if (minShellVersionCode > versionCode) {
    throw new Error(`MIN_SHELL_VERSION_CODE ${minShellVersionCode} (shared/src/version.ts) is above this APK's versionCode ${versionCode}`);
  }
}

/** SHA-256 of the release signing certificate (docs/RELEASE.md). The key never changes. WV_RELEASE_CERT: who publishes an app of their own. */
export const RELEASE_CERT_SHA256 = process.env.WV_RELEASE_CERT ?? '3C:46:F3:14:E0:B1:2B:A5:A9:95:28:40:03:37:F0:17:94:68:76:C6:30:85:A8:BA:B2:22:52:BC:32:BF:B8:3A';

/**
 * Checks the output of `apksigner verify --print-certs`: every certificate it lists (one per signer, also the v3.1 signers
 * for an SDK range) is the release certificate. Any other line with a digest is refused, so the check fails closed.
 * An APK signed with any other key is never published (phones with the app installed could not update to it).
 */
export function checkSigner(printCerts) {
  const expected = RELEASE_CERT_SHA256.replaceAll(':', '').toLowerCase();
  const lines = printCerts.split(/\r?\n/).filter((line) => /SHA-256 digest/i.test(line));
  if (!lines.length) throw new Error('apksigner shows no signer certificate');
  for (const line of lines) {
    // "Signer #1 ..." or "Signer (minSdkVersion=33, ...) ...": no ":" before the digest, so a DN line never matches.
    const match = /^Signer\b[^:]* certificate SHA-256 digest: ([0-9a-f]{64})\s*$/i.exec(line);
    if (match?.[1].toLowerCase() !== expected) throw new Error(`The APK is not signed with the release key ${expected} only (docs/RELEASE.md): ${line.trim()}`);
  }
}

/** A release folder on this machine (tests, or a mounted NAS share). */
export function localTarget(dir) {
  return {
    description: dir,
    readManifest() {
      const file = join(dir, MANIFEST_FILE);
      return existsSync(file) ? parseManifest(JSON.parse(readFileSync(file, 'utf8'))) : null;
    },
    upload(localFile, name) {
      copyFileSync(localFile, join(dir, name));
    },
    rename(from, to) {
      renameReplacing(join(dir, from), join(dir, to));
    },
  };
}

/**
 * renameSync over an existing file. Windows refuses it (EPERM, EACCES, EBUSY) while another process, e.g. the virus
 * scanner looking at the file just written, holds the target open for a moment: up to 20 tries, 50 ms apart.
 */
function renameReplacing(from, to) {
  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(from, to);
      return;
    } catch (error) {
      if (attempt >= 20 || !['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
    }
  }
}

/**
 * A release folder on another host over ssh/scp (keys from the user's ssh setup). `runCommand` is only replaced by tests.
 * scp uses the legacy protocol (-O): the SFTP server of some NAS systems does not see the whole disk.
 */
export function sshTarget(spec, runCommand = run) {
  // No leading "-" in user or host, so ssh/scp never read the target as an option.
  const match = /^([A-Za-z0-9_][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9.-]*):(\/[A-Za-z0-9._/-]+)$/.exec(spec);
  if (!match) throw new Error(`WV_RELEASE_TARGET "${spec}" must look like user@host:/absolute/folder (letters, digits, . _ - / only)`);
  const [, host, dir] = match;
  const ssh = (command) => runCommand('ssh', ['--', host, command], { capture: true });
  return {
    description: spec,
    readManifest() {
      const text = ssh(`if [ -f ${dir}/${MANIFEST_FILE} ]; then cat ${dir}/${MANIFEST_FILE}; fi`);
      return text.trim() ? parseManifest(JSON.parse(text)) : null;
    },
    upload(localFile, name) {
      runCommand('scp', ['-O', '-q', '--', localFile, `${host}:${dir}/${name}`]);
    },
    rename(from, to) {
      ssh(`mv -f ${dir}/${from} ${dir}/${to}`);
    },
  };
}

export function releaseTarget(spec) {
  if (!spec) throw new Error('Set WV_RELEASE_TARGET to the release folder, e.g. user@nas:/path/to/data/releases/android');
  return spec.includes('@') && spec.includes(':/') ? sshTarget(spec) : localTarget(spec);
}

/**
 * Target and notes of a release run (the arguments after "release"). Without arguments: WV_RELEASE_TARGET, notes from
 * the tag. `--build-only <folder>`: a build before the tag exists (the tag follows when the release is published). It
 * writes the APK and manifest.json into that existing local folder, ready to upload by hand; notes from WV_RELEASE_NOTES.
 */
export function releaseOptions(args, env = process.env) {
  if (args.length === 0) return { buildOnly: false, target: releaseTarget(env.WV_RELEASE_TARGET) };
  const [flag, folder, ...rest] = args;
  if (flag !== '--build-only' || !folder || rest.length > 0) throw new Error('Usage: node scripts/release-android.mjs release [--build-only <local folder>]');
  if (!existsSync(folder) || !statSync(folder).isDirectory()) throw new Error(`--build-only: ${folder} is not an existing local folder`);
  const notes = env.WV_RELEASE_NOTES?.trim();
  if (!notes) throw new Error('Set WV_RELEASE_NOTES for --build-only (a normal release takes the notes from the tag)');
  return { buildOnly: true, target: localTarget(folder), notes };
}

/**
 * Publishes in an order that never leaves a half-written file under a name the server serves: the APK and then the
 * manifest are each uploaded under a temporary name of this run and renamed (atomic `mv`), the manifest last.
 * Older APKs stay. The published version is checked again right before the upload (releases run one at a time).
 */
export function publishRelease({ apkPath, manifest, target }) {
  checkRelease({ versionCode: manifest.versionCode, published: target.readManifest() });
  const runId = randomBytes(6).toString('hex');
  const apkName = apkFileName(manifest.versionCode);
  target.upload(apkPath, `${apkName}.${runId}.tmp`);
  target.rename(`${apkName}.${runId}.tmp`, apkName);
  const tempDir = mkdtempSync(join(tmpdir(), 'wv-manifest-'));
  try {
    const tempFile = join(tempDir, MANIFEST_FILE);
    writeFileSync(tempFile, `${JSON.stringify(manifest, null, 2)}\n`);
    target.upload(tempFile, `${MANIFEST_FILE}.${runId}.tmp`);
    target.rename(`${MANIFEST_FILE}.${runId}.tmp`, MANIFEST_FILE);
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }
}

// ---- Build steps (need Node, a JDK 21 and the Android SDK) ----

/** Runs a command and fails on a non-zero exit. `capture`: returns stdout instead of showing it. */
function run(command, args, { cwd = ROOT, capture = false, env = process.env } = {}) {
  // .bat/.cmd files need a shell on Windows: one command line, arguments with spaces quoted.
  const shell = WINDOWS && /\.(bat|cmd)$/i.test(command);
  const quote = (value) => (/\s/.test(value) ? `"${value}"` : value);
  const result = spawnSync(shell ? [`"${command}"`, ...args.map(quote)].join(' ') : command, shell ? [] : args, {
    cwd,
    env,
    shell,
    encoding: 'utf8',
    stdio: capture ? ['inherit', 'pipe', 'inherit'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} failed with exit code ${result.status}`);
  return result.stdout ?? '';
}

function capacitorSync(serverUrl) {
  // capacitor.config.ts reads WV_SERVER_URL; the CLI writes it into the APK assets.
  run(process.execPath, [join(ROOT, 'node_modules', '@capacitor', 'cli', 'bin', 'capacitor'), 'sync', 'android'], {
    cwd: WEB_DIR,
    env: serverUrl ? { ...process.env, WV_SERVER_URL: serverUrl } : process.env,
  });
}

function gradle(tasks) {
  if (WINDOWS) run(join(ANDROID_DIR, 'gradlew.bat'), [...tasks, '--no-daemon'], { cwd: ANDROID_DIR });
  else run('sh', ['gradlew', ...tasks, '--no-daemon'], { cwd: ANDROID_DIR });
}

/** Newest build-tools folder of the Android SDK (apksigner, aapt2). */
function buildTools() {
  const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT;
  if (!sdk) throw new Error('Set ANDROID_HOME to the Android SDK');
  const folder = join(sdk, 'build-tools');
  const versions = existsSync(folder) ? readdirSync(folder).filter((name) => /^\d+\.\d+\.\d+$/.test(name)) : [];
  if (!versions.length) throw new Error(`No build-tools in ${folder}`);
  const newest = versions.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).at(-1);
  const tool = (name) => join(folder, newest, WINDOWS ? `${name}${name === 'aapt2' ? '.exe' : '.bat'}` : name);
  return { apksigner: tool('apksigner'), aapt2: tool('aapt2') };
}

/** The built APK must carry exactly the version from package.json (build.gradle computes it on its own) and the wanted id. */
function checkApk(apkPath, versionName, appId) {
  const badging = run(buildTools().aapt2, ['dump', 'badging', apkPath], { capture: true });
  const match = /versionCode='(\d+)' versionName='([^']*)'/.exec(badging);
  const id = /package: name='([^']*)'/.exec(badging)?.[1];
  if (appId && id !== appId) throw new Error(`APK has the id ${id}, expected ${appId}`);
  const expected = versionCodeOf(versionName);
  if (!match || Number(match[1]) !== expected || match[2] !== versionName) {
    throw new Error(`APK has version ${match?.[2]} (${match?.[1]}), expected ${versionName} (${expected})`);
  }
}

function rootVersion() {
  return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
}

function git(args) {
  return run('git', args, { capture: true }).trim();
}

function requireEnv(name) {
  const value = process.env[name];
  if (!value) throw new Error(`Set ${name} (see docs/RELEASE.md)`);
  return value;
}

function buildDebug() {
  const versionName = rootVersion();
  capacitorSync(process.env.WV_SERVER_URL);
  gradle(['testDebugUnitTest', 'assembleDebug']);
  const apkPath = join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'debug', 'app-debug.apk');
  checkApk(apkPath, versionName);
  console.log(`Debug APK ${versionName} (${versionCodeOf(versionName)}): ${apkPath}`);
}

/** Notes of a normal release: the message of the annotated tag vX.Y.Z, which must point at HEAD. */
function tagNotes(versionName) {
  const tag = `v${versionName}`;
  if (!git(['tag', '-l', tag])) throw new Error(`Tag ${tag} is missing; create it first (git tag -a ${tag} -m "<release notes>")`);
  // The notes come from the tag message; a lightweight tag has none (git would return the commit message).
  if (git(['cat-file', '-t', tag]) !== 'tag') throw new Error(`Tag ${tag} must be annotated (git tag -a ${tag} -m "<release notes>")`);
  if (git(['rev-parse', `${tag}^{commit}`]) !== git(['rev-parse', 'HEAD'])) throw new Error(`Tag ${tag} does not point at HEAD`);
  return git(['tag', '-l', '--format=%(contents:subject)%0a%0a%(contents:body)', tag]);
}

function buildRelease(args) {
  const { buildOnly, target, notes: buildOnlyNotes } = releaseOptions(args);
  const versionName = rootVersion();
  const versionCode = versionCodeOf(versionName);
  // Said out loud on every release: with another id Android takes the app for another one, without its login and widget.
  const appId = requireEnv('WV_APP_ID');
  // Without it: an app for any server, which asks for the address.
  const serverUrl = process.env.WV_SERVER_URL ? parseServerUrl(process.env.WV_SERVER_URL).origin : '';
  const keystore = requireEnv('WV_KEYSTORE_PATH');
  if (!existsSync(keystore)) throw new Error(`Keystore ${keystore} not found`);
  for (const name of ['WV_KEYSTORE_PASSWORD', 'WV_KEY_ALIAS', 'WV_KEY_PASSWORD']) requireEnv(name);

  // The release is built from a commit, with nothing uncommitted (a normal release: the tagged one).
  if (git(['status', '--porcelain'])) throw new Error('The working tree has uncommitted changes');
  // The tag created later for a build-only release must point at exactly this commit.
  const commit = git(['rev-parse', 'HEAD']);
  const notes = buildOnly ? buildOnlyNotes : tagNotes(versionName);

  // Fail before the long build if the release would be refused anyway.
  checkRelease({ versionCode, published: target.readManifest() });

  capacitorSync(serverUrl);
  gradle(['testReleaseUnitTest', 'assembleRelease']);
  const apkPath = join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  if (!existsSync(apkPath)) throw new Error(`Signed APK ${apkPath} missing (an unsigned build is never published)`);
  const certificates = run(buildTools().apksigner, ['verify', '--print-certs', apkPath], { capture: true });
  console.log(certificates.trim());
  checkSigner(certificates);
  checkApk(apkPath, versionName, appId);

  const manifest = buildManifest({ apkPath, appId, versionName, notes, publishedAt: new Date().toISOString() });
  publishRelease({ apkPath, manifest, target });
  const summary = `${versionName} (${versionCode}, ${manifest.size} bytes, sha256 ${manifest.sha256}), app ${appId} for ${serverUrl || 'any server'}`;
  if (buildOnly) console.log(`Built ${summary} from commit ${commit} into ${target.description}; tag that commit, upload ${apkFileName(versionCode)} first, then ${MANIFEST_FILE} (docs/RELEASE.md)`);
  else console.log(`Published ${summary} to ${target.description}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const mode = process.argv[2];
  try {
    if (mode === 'debug') buildDebug();
    else if (mode === 'release') buildRelease(process.argv.slice(3));
    else {
      console.error('Usage: node scripts/release-android.mjs <debug|release [--build-only <local folder>]>');
      process.exit(2);
    }
  } catch (error) {
    console.error(`android ${mode}: ${error.message}`);
    process.exit(1);
  }
}

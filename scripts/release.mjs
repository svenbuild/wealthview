// One command for a new version (docs/RELEASE.md):  npm run release -- <patch|minor|major|1.2.3> [--beta] [--dry-run]
//
// It checks everything it needs before it changes anything, raises the version, turns "Unreleased" of CHANGELOG.md into the text of the
// release, runs all checks, builds and signs the Android app here (the key never leaves this computer), and only then uploads: the
// commit, the tag, and a draft of the release with the app, that nobody sees. GitHub builds the images from the tag, tries the update from
// the version before, and makes the release visible when all is green (.github/workflows/release.yml).
//
// Settings of this computer: ~/.config/wealthview/release.json (or WV_RELEASE_CONFIG):
//   { "appId": "the id of the app, never changes", "keystore": "/path/key.jks", "alias": "name", "secrets": ["command", "that", "sets", "WV_KEYSTORE_PASSWORD", "and", "WV_KEY_PASSWORD", "--"] }
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { apkFileName, versionCodeOf } from '../shared/src/version.ts';

const ROOT = process.env.WV_RELEASE_ROOT ?? fileURLToPath(new URL('..', import.meta.url));
const BRANCH = 'main';

export function nextVersion(current, wanted) {
  const [major, minor, patch] = current.split('.').map(Number);
  const next = { patch: `${major}.${minor}.${patch + 1}`, minor: `${major}.${minor + 1}.0`, major: `${major + 1}.0.0` }[wanted] ?? wanted;
  if (!/^\d+\.\d+\.\d+$/.test(next ?? '')) throw new Error('Which version? patch, minor, major or a number like 1.2.3');
  // Throws too when minor or patch do not fit the number of the Android app.
  if (versionCodeOf(next) <= versionCodeOf(current)) throw new Error(`${next} is not newer than ${current}`);
  return next;
}

/** The text under "Unreleased", and the file with it under the new version. */
export function takeNotes(changelog, version, day) {
  const match = /^## Unreleased\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(changelog);
  const notes = match?.[1].trim() ?? '';
  if (!notes) throw new Error('CHANGELOG.md says nothing under "## Unreleased": write what is new for users first');
  return { notes, changelog: changelog.replace(match[0], `## Unreleased\n\n## ${version} (${day})\n\n${notes}\n\n`) };
}

function run(command, args, { capture = false, env = process.env } = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, env, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit' });
  if (result.error || result.status !== 0) throw new Error(`${command} ${args.slice(0, 3).join(' ')} failed${capture ? `: ${(result.error?.message ?? result.stderr).trim()}` : ''}`);
  return (result.stdout ?? '').trim();
}
const ask = (command, ...args) => run(command, args, { capture: true });

/** Everything that could stop the release later is looked at now. */
function preflight() {
  const problems = [];
  const check = (text, isFine) => {
    try {
      if (!isFine()) problems.push(text);
    } catch (error) {
      problems.push(`${text} (${error.message})`);
    }
  };
  const file = process.env.WV_RELEASE_CONFIG ?? join(homedir(), '.config', 'wealthview', 'release.json');
  let config = null;
  check(`${file} is missing or no JSON`, () => (config = JSON.parse(readFileSync(file, 'utf8'))) !== null);
  check('There are changes that are not committed', () => ask('git', 'status', '--porcelain') === '');
  check(`This is not the branch ${BRANCH}`, () => ask('git', 'branch', '--show-current') === BRANCH);
  check(`${BRANCH} is not the same as on GitHub: pull or push first`, () => (ask('git', 'fetch', '-q', 'origin'), ask('git', 'rev-parse', 'HEAD') === ask('git', 'rev-parse', `origin/${BRANCH}`)));
  check('gh is not signed in to GitHub', () => (ask('gh', 'auth', 'status'), true));
  check('ANDROID_HOME does not name an Android SDK', () => existsSync(join(process.env.ANDROID_HOME ?? '', 'build-tools')));
  check('JAVA_HOME does not name a JDK 21', () => /version "21\./.test(spawnSync(join(process.env.JAVA_HOME ?? '', 'bin', 'java'), ['-version'], { encoding: 'utf8' }).stderr));
  if (config) {
    check(`${file} does not say the appId`, () => /^[a-z]\w*(\.[a-z]\w*)+$/i.test(config.appId));
    check(`The key ${config.keystore} is not there`, () => existsSync(config.keystore));
    // Only whether they are there: neither is ever written anywhere.
    check('The password of the key does not come', () => signed(config, process.execPath, ['-e', 'process.exit(process.env.WV_KEYSTORE_PASSWORD && process.env.WV_KEY_PASSWORD ? 0 : 1)'], true) === '');
  }
  if (problems.length > 0) throw new Error(`Nothing was changed. First:\n- ${problems.join('\n- ')}`);
  return config;
}
function signed({ appId, keystore, alias, secrets = [] }, command, args, capture = false, env = {}) {
  const [first, ...rest] = [...secrets, command, ...args];
  return run(first, rest, { capture, env: { ...process.env, WV_APP_ID: appId, WV_SERVER_URL: '', WV_KEYSTORE_PATH: keystore, WV_KEY_ALIAS: alias, ...env } });
}

function release(args) {
  const isBeta = args.includes('--beta');
  const isDry = args.includes('--dry-run');
  const [wanted, ...more] = args.filter((arg) => !arg.startsWith('--'));
  if (more.length > 0) throw new Error('One version only');
  const packageFile = join(ROOT, 'package.json');
  const before = JSON.parse(readFileSync(packageFile, 'utf8')).version;
  const version = nextVersion(before, wanted);
  const changelogFile = join(ROOT, 'CHANGELOG.md');
  const { notes, changelog } = takeNotes(readFileSync(changelogFile, 'utf8'), version, new Date().toISOString().slice(0, 10));
  const config = preflight();
  const tag = `v${version}`;
  console.log(`\nWealthView ${version}${isBeta ? ' (beta)' : ''}, after ${before}:\n\n${notes}\n`);
  if (isDry) return console.log('Everything needed is there. Dry run: nothing was changed.');

  const folder = mkdtempSync(join(tmpdir(), 'wv-release-'));
  const files = [apkFileName(versionCodeOf(version)), 'manifest.json'];
  let isCommitted = false;
  try {
    writeFileSync(packageFile, readFileSync(packageFile, 'utf8').replace(`"version": "${before}"`, `"version": "${version}"`));
    writeFileSync(changelogFile, changelog);
    run('npm', ['run', 'mocks']);
    run('npm', ['run', 'third-party']);
    for (const script of ['typecheck', 'lint', 'test']) run('npm', ['run', script]);
    run('git', ['commit', '-qam', `Version ${version}`]);
    isCommitted = true;
    signed(config, 'npm', ['run', 'android:release', '--', '--build-only', folder], false, { WV_RELEASE_NOTES: notes });
    writeFileSync(join(folder, 'SHA256SUMS'), files.map((name) => `${createHash('sha256').update(readFileSync(join(folder, name))).digest('hex')}  ${name}\n`).join(''));
    writeFileSync(join(folder, 'notes.md'), `${notes}\n`);
    run('git', ['tag', '-a', tag, '-m', `WealthView ${version}`]);
  } catch (error) {
    // Nothing has left this computer: back to where it was.
    if (isCommitted) run('git', ['reset', '-q', '--hard', 'HEAD~1']);
    else run('git', ['checkout', '-q', '--', '.']);
    rmSync(folder, { recursive: true, force: true });
    throw new Error(`${error.message}\nNothing was uploaded, and this folder is as before.`, { cause: error });
  }

  // The draft first: the build that the tag starts needs it, and a draft is seen by nobody.
  run('git', ['push', '-q', 'origin', BRANCH]);
  run('gh', ['release', 'create', tag, '--draft', '--target', ask('git', 'rev-parse', 'HEAD'), '--title', `WealthView ${version}`, '--notes-file', join(folder, 'notes.md'), ...(isBeta ? ['--prerelease'] : []), ...[...files, 'SHA256SUMS'].map((name) => join(folder, name))]);
  run('git', ['push', '-q', 'origin', tag]);
  rmSync(folder, { recursive: true, force: true });
  console.log(`\n${tag} is on its way: GitHub builds the images and makes the release visible when all is green.\nWatch it: gh run watch`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    release(process.argv.slice(2));
  } catch (error) {
    console.error(`\nrelease: ${error.message}`);
    process.exit(1);
  }
}

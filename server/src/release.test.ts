// The release command (scripts/release.mjs) against a GitHub that is only a folder: git with a bare repository, and a `gh` that writes down what it is asked.
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const SCRIPT = resolve('scripts/release.mjs');
let base: string;
let root: string;
const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const tool = (name: string, text: string) => {
  writeFileSync(join(base, 'bin', name), `#!/bin/sh\n${text}\n`);
  chmodSync(join(base, 'bin', name), 0o755);
};

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'wv-release-test-'));
  root = join(base, 'repo');
  for (const folder of ['repo', 'bin', 'sdk/build-tools', 'jdk/bin']) mkdirSync(join(base, folder), { recursive: true });
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', join(base, 'origin.git')]);
  git('init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'Test'], ['user.email', 'test@example.org'], ['commit.gpgsign', 'false'], ['tag.gpgsign', 'false']]) git('config', key!, value!);
  writeFileSync(join(root, 'package.json'), '{\n  "version": "1.2.3"\n}\n');
  writeFileSync(join(root, 'CHANGELOG.md'), '# Changes\n\n## Unreleased\n\n- Faster start\n\n## 1.2.3 (2027-01-01)\n\n- Old\n');
  git('add', '-A');
  git('commit', '-qm', 'Start');
  git('remote', 'add', 'origin', join(base, 'origin.git'));
  git('push', '-q', 'origin', 'main');
  writeFileSync(join(base, 'key.jks'), 'key');
  writeFileSync(join(base, 'release.json'), JSON.stringify({ appId: 'org.example.app', keystore: join(base, 'key.jks'), alias: 'a', secrets: ['env', 'WV_KEYSTORE_PASSWORD=hidden-1', 'WV_KEY_PASSWORD=hidden-1'] }));
  writeFileSync(join(base, 'jdk', 'bin', 'java'), '#!/bin/sh\necho \'openjdk version "21.0.1"\' >&2\n');
  chmodSync(join(base, 'jdk', 'bin', 'java'), 0o755);
  tool('gh', `echo "$@" >> ${join(base, 'gh.log')}; for f in "$@"; do case "$f" in */SHA256SUMS|*/notes.md) cat "$f" >> ${join(base, 'gh.log')};; esac; done`);
  // The app is not really built: its files are written as the real script would.
  tool('npm', `echo "npm $2" >> ${join(base, 'npm.log')}; [ "$2" = "$FAIL_AT" ] && exit 1; if [ "$2" = android:release ]; then [ "$WV_KEYSTORE_PASSWORD" = hidden-1 ] || exit 9; echo apk > "$5/wealthview-\${APK_CODE:-10204}.apk"; echo '{}' > "$5/manifest.json"; fi; exit 0`);
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

function release(args: string[], env: Record<string, string> = {}) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, PATH: `${join(base, 'bin')}:${process.env.PATH}`, WV_RELEASE_ROOT: root, WV_RELEASE_CONFIG: join(base, 'release.json'), ANDROID_HOME: join(base, 'sdk'), JAVA_HOME: join(base, 'jdk'), ...env },
  });
  return { status, output: stdout + stderr };
}
const uploaded = () => (existsSync(join(base, 'gh.log')) ? readFileSync(join(base, 'gh.log'), 'utf8').split('\n').filter((line) => !line.startsWith('auth')).join('\n') : '');
const onGitHub = () => execFileSync('git', ['--git-dir', join(base, 'origin.git'), 'log', '--format=%s', 'main'], { encoding: 'utf8' }).trim().split('\n');
const tags = () => execFileSync('git', ['--git-dir', join(base, 'origin.git'), 'tag'], { encoding: 'utf8' }).trim();

// The tools it starts are shell scripts here; releases are made on Linux or macOS (docs/RELEASE.md).
describe.skipIf(process.platform === 'win32')('npm run release', () => {
  it('raises the version, takes the notes, and uploads a draft with the app before the tag', () => {
    const { status, output } = release(['patch']);
    expect(output).toContain('v1.2.4 is on its way');
    expect(status).toBe(0);
    expect(readFileSync(join(root, 'CHANGELOG.md'), 'utf8')).toMatch(/^# Changes\n\n## Unreleased\n\n## 1\.2\.4 \(\d{4}-\d\d-\d\d\)\n\n- Faster start\n\n## 1\.2\.3/);
    expect(readFileSync(join(base, 'npm.log'), 'utf8').split('\n')).toEqual(['npm mocks', 'npm third-party', 'npm typecheck', 'npm lint', 'npm test', 'npm android:release', '']);
    expect(onGitHub()[0]).toBe('Version 1.2.4');
    expect(tags()).toBe('v1.2.4');
    const log = uploaded();
    expect(log).toMatch(/^release create v1\.2\.4 --draft --target [0-9a-f]{40} /);
    expect(log).toMatch(/[0-9a-f]{64} {2}wealthview-10204\.apk\n[0-9a-f]{64} {2}manifest\.json/);
    expect(log).toContain('- Faster start');
    expect(log).not.toContain('--prerelease');
    expect(output + log).not.toContain('hidden-1');
  });

  it('changes nothing when something is missing, and says all of it at once', () => {
    writeFileSync(join(root, 'new.txt'), 'x');
    rmSync(join(base, 'key.jks'));
    const { status, output } = release(['patch'], { ANDROID_HOME: '/nowhere' });
    expect(status).toBe(1);
    for (const text of ['Nothing was changed', 'not committed', 'Android SDK', 'key.jks is not there']) expect(output).toContain(text);
    writeFileSync(join(base, 'release.json'), JSON.stringify({ keystore: join(base, 'gh.log'), alias: 'a', secrets: ['env', 'X=1'] }));
    const { output: without } = release(['patch']);
    for (const text of ['The password of the key does not come', 'does not say the appId']) expect(without).toContain(text);
    expect([git('status', '--porcelain'), uploaded(), tags(), onGitHub()]).toEqual(['?? new.txt', '', '', ['Start']]);
  });

  it.each(['test', 'android:release'])('puts everything back when "%s" fails, before anything is uploaded', (step) => {
    const { status, output } = release(['minor'], { FAIL_AT: step });
    expect(status).toBe(1);
    expect(output).toContain('Nothing was uploaded');
    expect([git('status', '--porcelain'), git('log', '--format=%s'), git('tag'), uploaded(), tags()]).toEqual(['', 'Start', '', '', '']);
  });

  it('refuses versions that are not newer, and one without notes', () => {
    for (const wrong of ['1.2.3', '1.0.0', 'big', '']) expect(release(wrong ? [wrong] : []).status).toBe(1);
    writeFileSync(join(root, 'CHANGELOG.md'), '# Changes\n\n## Unreleased\n\n## 1.2.3\n\n- Old\n');
    expect(release(['patch']).output).toContain('says nothing under');
  });

  it('marks a beta, and a dry run only looks', () => {
    expect(release(['patch', '--dry-run']).output).toContain('nothing was changed');
    expect(uploaded()).toBe('');
    // The app is of another version than asked for: nothing goes out.
    expect(release(['2.0.0', '--beta']).status).toBe(1);
    expect([git('log', '--format=%s'), git('tag'), uploaded()]).toEqual(['Start', '', '']);
    expect(release(['2.0.0', '--beta'], { APK_CODE: '20000' }).status).toBe(0);
    expect(uploaded()).toMatch(/^release create v2\.0\.0 --draft .* --prerelease /);
  });
});

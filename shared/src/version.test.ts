import { describe, expect, it } from 'vitest';
import rootPackage from '../../package.json';
import { apkFileName, MIN_SHELL_VERSION_CODE, parseManifest, parseServerUrl, updateState, versionCodeOf, versionNameOf } from './version';

const manifest = {
  versionName: '1.0.1',
  versionCode: 10001,
  sha256: 'a'.repeat(64),
  size: 6_000_000,
  notes: 'Fixes',
  publishedAt: '2026-11-21T10:00:00.000Z',
};

describe('versionCodeOf', () => {
  it.each([
    ['0.1.0', 100],
    ['1.0.0', 10000],
    ['1.0.1', 10001],
    ['1.4.2', 10402],
    ['2.99.99', 29999],
    ['210000.0.0', 2_100_000_000],
  ])('%s -> %i and back', (name, code) => {
    expect(versionCodeOf(name)).toBe(code);
    expect(versionNameOf(code)).toBe(name);
  });

  it.each(['1.4', '1.4.2-beta', 'v1.4.2', '1.100.0', '1.0.100', '0.0.0', '210000.0.1', ''])('rejects %s', (name) => {
    expect(() => versionCodeOf(name)).toThrow();
  });

  it('keeps MIN_SHELL_VERSION_CODE at or below the version this repo releases', () => {
    expect(MIN_SHELL_VERSION_CODE).toBeLessThanOrEqual(versionCodeOf(rootPackage.version));
  });
});

describe('updateState', () => {
  // A fixed minimum of 10000, so raising MIN_SHELL_VERSION_CODE (manual test in docs/RELEASE.md) never breaks these.
  it.each([
    ['browser', null, 10001, 'none'],
    ['browser without a release', null, null, 'none'],
    ['shell older than the release', 10000, 10001, 'available'],
    ['shell equal to the release', 10001, 10001, 'none'],
    ['shell newer than the release', 10002, 10001, 'none'],
    ['no release published', 10000, null, 'none'],
  ] as const)('%s', (_name, shell, release, expected) => {
    expect(updateState(shell, release, 10000)).toBe(expected);
  });

  it.each([
    ['shell below the minimum', MIN_SHELL_VERSION_CODE - 1, MIN_SHELL_VERSION_CODE + 1, 'required'],
    ['shell below the minimum, no release', MIN_SHELL_VERSION_CODE - 1, null, 'required'],
    ['shell exactly at the minimum', MIN_SHELL_VERSION_CODE, null, 'none'],
  ] as const)('%s (configured minimum)', (_name, shell, release, expected) => {
    expect(updateState(shell, release)).toBe(expected);
  });

  it('uses the given minimum', () => {
    expect(updateState(10000, 10001, 10001)).toBe('required');
    expect(updateState(10001, 10001, 10001)).toBe('none');
  });
});

describe('parseManifest', () => {
  it('accepts a complete manifest', () => {
    expect(parseManifest(manifest)).toEqual(manifest);
    expect(parseManifest({ ...manifest, appId: 'org.example.app' })).toEqual({ ...manifest, appId: 'org.example.app' });
  });

  it.each([
    ['not an object', null],
    ['array', []],
    ['versionName missing', { ...manifest, versionName: undefined }],
    ['versionCode not matching the name', { ...manifest, versionCode: 10002 }],
    ['versionCode as text', { ...manifest, versionCode: '10001' }],
    ['an app id that is none', { ...manifest, appId: '../x' }],
    ['uppercase sha256', { ...manifest, sha256: 'A'.repeat(64) }],
    ['short sha256', { ...manifest, sha256: 'a'.repeat(63) }],
    ['size 0', { ...manifest, size: 0 }],
    ['size not an integer', { ...manifest, size: 1.5 }],
    ['notes missing', { ...manifest, notes: undefined }],
    ['publishedAt not ISO', { ...manifest, publishedAt: '21.11.2026' }],
    ['publishedAt without milliseconds', { ...manifest, publishedAt: '2026-11-21T10:00:00Z' }],
  ])('rejects %s', (_name, value) => {
    expect(() => parseManifest(value)).toThrow(/Invalid Android manifest/);
  });
});

describe('parseServerUrl', () => {
  it('accepts a bare https origin', () => {
    expect(parseServerUrl('https://wealthview.example.net')).toEqual({ origin: 'https://wealthview.example.net' });
    expect(parseServerUrl('https://wealthview.example.net/').origin).toBe('https://wealthview.example.net');
  });

  it.each(['http://wealthview.example.net', 'https://wealthview.example.net/app', 'https://a:b@wealthview.example.net', 'https://x.net/?a=1', 'https://x.net/#a', 'https://x.net:8443', 'wealthview.example.net'])(
    'rejects %s',
    (value) => {
      expect(() => parseServerUrl(value)).toThrow(/WV_SERVER_URL/);
    },
  );
});

it('names APK files by versionCode', () => {
  expect(apkFileName(10001)).toBe('wealthview-10001.apk');
});

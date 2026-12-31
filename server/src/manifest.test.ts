// The web app manifest: what a phone needs to install the app on its home screen.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createTestServer } from './testServer';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));
const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8');

describe('web app manifest', () => {
  const manifest = JSON.parse(read('assets/manifest.webmanifest')) as {
    name: string;
    short_name: string;
    display: string;
    start_url: string;
    theme_color: string;
    background_color: string;
    icons: { src: string; sizes: string; purpose: string }[];
  };

  it('opens full screen with the app colors and the WV icons in the sizes phones need', () => {
    expect(manifest).toMatchObject({ name: 'WealthView', short_name: 'WealthView', display: 'standalone', start_url: '/' });
    const background = read('web/src/styles/tokens.css').match(/--bg: (#[0-9a-f]{6})/)![1];
    expect(manifest.theme_color).toBe(background);
    expect(manifest.background_color).toBe(background);
    expect(manifest.icons.map((icon) => `${icon.sizes} ${icon.purpose}`)).toEqual(expect.arrayContaining(['192x192 any', '512x512 any', '512x512 maskable']));
    for (const icon of manifest.icons) expect(readdirSync(join(repoRoot, 'assets'))).toContain(icon.src.slice(1));
    const html = read('web/index.html');
    for (const tag of ['rel="manifest" href="/manifest.webmanifest"', 'name="apple-mobile-web-app-capable" content="yes"', 'name="mobile-web-app-capable" content="yes"', 'rel="apple-touch-icon"', `name="theme-color" content="${background}"`]) {
      expect(html, tag).toContain(tag);
    }
  });

  it('is served with its media type and without a session', async () => {
    const webDir = mkdtempSync(join(tmpdir(), 'wv-web-'));
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>WealthView</title>');
    writeFileSync(join(webDir, 'manifest.webmanifest'), read('assets/manifest.webmanifest'));
    const { app } = await createTestServer({ webDir });
    const response = await app.inject({ url: '/manifest.webmanifest' });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toMatch(/^application\/manifest\+json/);
    expect(response.json()).toMatchObject({ name: 'WealthView' });
    await app.close();
  });
});

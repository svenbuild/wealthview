import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { lookPages } from './look';
import { NO_CACHE } from './server';
import { createTestServer } from './testServer';

const PAGE = '<!doctype html><html lang="en"><head><meta name="color-scheme" content="dark" /><meta name="theme-color" content="#000000" /></head><body></body></html>';

function webDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'wv-look-'));
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), PAGE);
  writeFileSync(join(dir, 'assets', 'looks-Ab_1-2.css'), ':root{}');
  return dir;
}

it('the page has the picked look before any script runs', () => {
  const page = lookPages(webDir())('other=1; wv-look=light.glass.blue.eceef4');
  expect(page).toContain('<html lang="en" data-color="light" data-accent="blue" data-style="glass">');
  expect(page).toContain('name="theme-color" content="#eceef4"');
  expect(page).toContain('name="color-scheme" content="light"');
  expect(page).toContain('<link rel="stylesheet" crossorigin href="/assets/looks-Ab_1-2.css"></head>');
});

it('the plain style needs no second stylesheet', () => {
  const page = lookPages(webDir())('wv-look=dark.plain.mint.19191c');
  expect(page).toContain('data-color="dark"');
  expect(page).not.toContain('looks-');
  expect(page).not.toContain('data-style');
});

it('nothing picked, or anything that is no look: the file as it is', () => {
  const pages = lookPages(webDir());
  for (const cookie of [undefined, '', 'wv-look=', 'wv-look=light.glass.blue', 'wv-look=light.glass.blue."><script>', 'wv-look=pink.glass.blue.000000']) expect(pages(cookie), String(cookie)).toBeNull();
});

it('the start page and every page of the app come in the picked look, scripts and answers do not change', async () => {
  const { app } = await createTestServer({ webDir: webDir() });
  const headers = { cookie: 'wv-look=light.plain.mint.ffffff', accept: 'text/html' };
  for (const url of ['/', '/plan', '/login?x=1']) {
    const answer = await app.inject({ url, headers });
    expect(answer.statusCode, url).toBe(200);
    expect(answer.headers['cache-control'], url).toBe(NO_CACHE);
    expect(answer.headers['content-type'], url).toContain('text/html');
    expect(answer.headers['content-security-policy'], url).toContain("default-src 'self'");
    expect(answer.body, url).toContain('data-color="light"');
  }
  expect((await app.inject({ url: '/' })).body).toBe(PAGE);
  expect((await app.inject({ url: '/assets/looks-Ab_1-2.css', headers })).body).toBe(':root{}');
  expect((await app.inject({ url: '/api/health', headers })).json()).toHaveProperty('version');
});

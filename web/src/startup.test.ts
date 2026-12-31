import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('explains how to open WealthView even when the module cannot start', () => {
  const html = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');
  const page = new DOMParser().parseFromString(html, 'text/html');
  const message = page.getElementById('root')!.textContent;
  expect(message).toContain('JavaScript');
  expect(message).toContain('browser');
});

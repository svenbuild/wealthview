import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { LogosResponse } from '@wealthview/shared';
import { loadConfig } from '../config';
import { createTestServer } from '../testServer';
import { issuerMark } from './issuers';

describe('the mark of a fund or share', () => {
  const own = ['ubs', 'muster', 'muster gold', 'c+a'];
  it.each([
    ['fund', 'Gold', 'UBS Gold Fund CHF', 'issuer:fund:ubs:gold'],
    ['fund', 'Futura Global Stock', 'Raiffeisen Futura Global Stock', 'issuer:fund:raiffeisen'],
    ['stock', 'X', 'Apple Inc.', 'issuer:stock:apple'],
    ['stock', 'X', 'Snapple Group', 'issuer:stock:'],
    ['fund', 'X', 'Some Muster Gold Fund', 'issuer:fund:muster gold:gold'],
    ['fund', 'X', 'Musterhaus Fund', 'issuer:fund:'],
    ['stock', 'X', 'C+A Corporation', 'issuer:stock:c+a'],
    ['stock', 'Nobody Corp', 'Nobody Corporation', 'issuer:stock:'],
    ['crypto', 'PAXG', 'PAX Gold', null],
  ] as const)('%s %s %s', (kind, symbol, name, mark) => {
    expect(issuerMark({ id: symbol, kind, symbol, name }, own)).toBe(mark);
  });
});

it('hands out the logos the operator put into the data folder, and nothing beside them', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'wv-logos-'));
  const own = join(folder, 'logos', 'own');
  mkdirSync(own, { recursive: true });
  writeFileSync(join(own, 'kraken.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  writeFileSync(join(own, 'example fund.png'), 'x');
  writeFileSync(join(own, 'notes.txt'), 'x');
  writeFileSync(join(own, 'big.png'), Buffer.alloc(300 * 1024));
  writeFileSync(join(folder, 'secret.svg'), 'secret');
  symlinkSync(folder, join(own, 'folder.svg'));
  const { app, inject } = await createTestServer({ config: { ...loadConfig({ WV_DATA_DIR: folder }), webDir: join(folder, 'none') } });
  const { logos } = (await inject({ url: '/api/logos' })).json() as LogosResponse;
  expect(Object.keys(logos)).toEqual(['OWN:EXAMPLE FUND', 'OWN:KRAKEN']);
  const logo = await inject({ url: logos['OWN:KRAKEN']! });
  expect(logo.headers).toMatchObject({ 'content-type': 'image/svg+xml', 'x-content-type-options': 'nosniff' });
  // Opened by itself, nothing in it runs.
  expect(logo.headers['content-security-policy']).toMatch(/default-src 'none'.*sandbox/);
  expect((await inject({ url: logos['OWN:EXAMPLE FUND']! })).statusCode).toBe(200);
  for (const file of ['notes.txt', 'big.png', 'folder.svg', '..%2F..%2Fsecret.svg', 'none.svg']) expect((await inject({ url: `/api/logos/own/${file}` })).statusCode).toBe(404);
  expect((await app.inject({ url: logos['OWN:KRAKEN']! })).statusCode).toBe(401);
  await app.close();
  rmSync(folder, { recursive: true, force: true });
});

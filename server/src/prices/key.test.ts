// The optional key for CoinGecko: from a file or entered in Settings, sealed. Invented keys.
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { SettingsResponse } from '@wealthview/shared';
import { getSetting } from '../db/repo/settings';
import { generateMasterKey, holdsEncryptedSecrets } from '../secrets/index';
import { testServer } from '../sync/testing';
import { coingeckoKeyOrNull } from './key';
import { fakeHttp, jsonResponse } from './testSupport';

const folder = mkdtempSync(join(tmpdir(), 'wv-key-'));
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const KEY = 'CG-inventedKey123';

async function opened(status = 200) {
  const { http, calls } = fakeHttp(() => jsonResponse(status === 200 ? { bitcoin: { chf: 1 } } : { status: { error_code: 10_002 } }, status));
  const server = await testServer({ http });
  const put = (key: unknown) => server.inject({ method: 'PUT', url: '/api/settings/coingecko', payload: { key } });
  const state = async () => ((await server.inject({ url: '/api/settings' })).json() as SettingsResponse).coingecko.state;
  return { ...server, calls, put, state };
}

describe('the key for CoinGecko', () => {
  it('is not needed, and is stored sealed once CoinGecko took it', async () => {
    const server = await opened();
    expect(await server.state()).toBe('off');
    expect((await server.put(` ${KEY} `)).json()).toEqual({ state: 'on' });
    expect(server.calls[0]!.headers['x-cg-demo-api-key']).toBe(KEY);
    expect(coingeckoKeyOrNull(server)).toBe(KEY);
    expect(getSetting(server.db, 'coingecko_key')).not.toContain(KEY);
    expect((await server.inject({ url: '/api/settings' })).body).not.toContain(KEY);
    // A new master key could not open it: the start has to know.
    expect(holdsEncryptedSecrets(server.db)).toBe(true);
    expect(coingeckoKeyOrNull({ ...server, masterKey: generateMasterKey() })).toBeNull();
    expect((await server.inject({ method: 'DELETE', url: '/api/settings/coingecko', payload: {} })).json()).toEqual({ state: 'off' });
    expect(holdsEncryptedSecrets(server.db)).toBe(false);
  });

  it.each([
    [401, KEY, /does not accept this key/],
    [503, KEY, /does not answer/],
    [429, KEY, /does not answer/],
    [200, 'two words here', /no key of CoinGecko/],
    [200, 7, /no key of CoinGecko/],
  ])('is not stored after a %s for %j', async (status, key, message) => {
    const server = await opened(status);
    const answer = await server.put(key);
    expect([answer.statusCode, (answer.json() as { message: string }).message]).toEqual([400, expect.stringMatching(message)]);
    expect(await server.state()).toBe('off');
  });

  it('in a file of the server counts before the entered one', async () => {
    const server = await opened();
    await server.put(KEY);
    const file = join(folder, 'key');
    writeFileSync(file, 'CG-ofTheServer\n');
    Object.assign(server.config, { coingeckoKeyFile: file });
    expect(await server.state()).toBe('server');
    expect(coingeckoKeyOrNull(server)).toBe('CG-ofTheServer');
    expect((await server.put(KEY)).statusCode).toBe(400);
    // An empty file is none.
    writeFileSync(file, '\n');
    expect(await server.state()).toBe('on');
  });
});

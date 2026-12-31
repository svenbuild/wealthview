import { expect, it } from 'vitest';
import type { OverviewResponse, SettingsResponse } from '@wealthview/shared';
import { loadConfig } from '../config';
import { connectorRegistry } from '../connectors/index';
import { createTestServer, TEST_DATA_DIR } from '../testServer';
import { generateMasterKey } from './index';

async function server(env: Record<string, string>) {
  const { inject, db } = await createTestServer({ config: loadConfig({ WV_DATA_DIR: TEST_DATA_DIR, ...env }), connectors: connectorRegistry(false), masterKey: generateMasterKey() });
  const warned = async () => ((await inject({ url: '/api/overview' })).json() as OverviewResponse).warnings.some((warning) => warning.kind === 'master_key');
  const state = async () => ((await inject({ url: '/api/settings' })).json() as SettingsResponse).masterKey;
  const store = () => db.prepare("INSERT INTO two_factor (id, secret_enc, created_at) VALUES (1, x'00', '2026-12-31')").run();
  return { inject, warned, state, store };
}

it('reminds of a copy of its own master key once something is encrypted, until the user has one', async () => {
  const { inject, warned, state, store } = await server({});
  expect(await state()).toEqual({ copied: false });
  expect(await warned()).toBe(false);
  store();
  expect(await warned()).toBe(true);
  expect((await inject({ method: 'PUT', url: '/api/settings/master-key', payload: {} })).statusCode).toBe(200);
  expect(await warned()).toBe(false);
  expect(await state()).toEqual({ copied: true });
});

it('leaves an operator with a key file of his own in peace', async () => {
  const { warned, state, store } = await server({ WV_MASTER_KEY_FILE: '/run/secrets/master_key' });
  store();
  expect(await state()).toBeNull();
  expect(await warned()).toBe(false);
});

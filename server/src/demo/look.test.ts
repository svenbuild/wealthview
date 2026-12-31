import { afterEach, describe, expect, it } from 'vitest';
import type { BootResponse, SourcesResponse } from '@wealthview/shared';
import { sessionHeaders } from '../auth/testSession';
import { buildServer } from '../server';
import { setup } from '../sync/testing';
import { createTestServer, silentLog } from '../testServer';
import { DemoLook } from './look';

let look: DemoLook;
afterEach(() => look.close());

async function realServer() {
  const parts = setup();
  look = new DemoLook(parts.config, buildServer, silentLog);
  const server = await createTestServer({ ...parts, serverOptions: { demoLook: look } });
  const { cookie } = (await sessionHeaders(parts.db, parts.config)) as { cookie: string };
  const get = async <T>(url: string, cookies: string) => (await server.app.inject({ url, headers: { cookie: cookies } })).json() as T;
  const start = async () => String((await server.app.inject({ method: 'POST', url: '/api/demo', headers: { cookie }, payload: {} })).headers['set-cookie']).split(';').find((part) => part.startsWith('wv_demo='))!;
  return { ...server, cookie, get, start };
}

describe('the demo inside a real WealthView', () => {
  it('shows invented numbers to who has its cookie, and leaves the real ones alone', async () => {
    const { cookie, get, start } = await realServer();
    const demo = await start();
    const both = `${cookie}; ${demo}`;
    expect((await get<SourcesResponse>('/api/sources', both)).sources.map((source) => source.name)).toEqual(['Kraken', 'OneKey', 'Revolut X', 'Finanzen Invest', 'Raiffeisen', 'Revolut']);
    expect(await get<BootResponse>('/api/boot', both)).toMatchObject({ demo: true, demoLook: true });
    expect((await get<SourcesResponse>('/api/sources', cookie)).sources).toEqual([]);
    expect(await get<BootResponse>('/api/boot', cookie)).toMatchObject({ demo: false, demoLook: false });
  }, 30_000);

  it('needs a login, takes no invented cookie and never answers with a session of its own', async () => {
    const { app, cookie, start } = await realServer();
    expect((await app.inject({ method: 'POST', url: '/api/demo', payload: {} })).statusCode).toBe(401);
    const demo = await start();
    expect((await app.inject({ url: '/api/sources', headers: { cookie: 'wv_demo=nonsense' } })).statusCode).toBe(401);
    const changed = await app.inject({ method: 'PUT', url: '/api/settings', headers: { cookie: `${cookie}; ${demo}` }, payload: { displayMode: 'USD' } });
    expect([changed.statusCode, changed.headers['set-cookie']]).toEqual([200, undefined]);
  }, 30_000);

  it('is over after leaving it, and for everybody after a logout', async () => {
    const { app, cookie, get, start } = await realServer();
    const demo = await start();
    const both = { cookie: `${cookie}; ${demo}` };
    const left = await app.inject({ method: 'POST', url: '/api/demo/leave', headers: both, payload: {} });
    expect(String(left.headers['set-cookie'])).toMatch(/wv_demo=; Max-Age=0/);
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout', headers: both, payload: {} })).statusCode).toBe(200);
    expect(await get<{ error?: string }>('/api/sources', both.cookie)).toHaveProperty('error');
  }, 30_000);

  it('writes nothing into the real data from a tab that still shows it when it is over', async () => {
    const { app, cookie, get, start } = await realServer();
    const headers = { cookie: `${cookie}; ${await start()}` };
    // Two hours are over, or the server started again.
    await look.close();
    const late = await app.inject({ method: 'PUT', url: '/api/settings', headers, payload: { displayMode: 'USD' } });
    expect([late.statusCode, late.json<{ error: string }>().error]).toEqual([409, 'demo_over']);
    expect((await get<BootResponse>('/api/boot', cookie)).displayMode).toBe('CHF');
    // The script of the old tab does not end it, loading the page does.
    expect((await app.inject({ url: '/assets/old.js', headers })).headers['set-cookie']).toBeUndefined();
    expect(String((await app.inject({ url: '/sources', headers: { ...headers, accept: 'text/html' } })).headers['set-cookie'])).toMatch(/wv_demo=; Max-Age=0; Path=\/; HttpOnly; SameSite=Strict/);
  }, 30_000);

  it('is not ended by a stranger who sends a logout', async () => {
    const { app, cookie, get, start } = await realServer();
    const both = `${cookie}; ${await start()}`;
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout', payload: {} })).statusCode).toBe(401);
    expect(await get<BootResponse>('/api/boot', both)).toMatchObject({ demo: true });
  }, 30_000);
});

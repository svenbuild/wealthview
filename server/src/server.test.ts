import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from 'node:zlib';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { API_ROUTES } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import rootPackage from '../../package.json';
import { SCREENS } from '../../web/src/screens';
import { chooseEncoding } from './compress';
import { loadConfig } from './config';
import { seedDemo } from './demo/seed';
import { ICON_CACHE, IMMUTABLE_CACHE, NO_CACHE } from './server';
import { createTestServer, silentLog, TEST_DATA_DIR } from './testServer';

describe('server', () => {
  it('GET /api/health returns 200 with the version', async () => {
    const { app } = await createTestServer();
    const response = await app.inject({ method: 'GET', url: '/api/health' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ version: rootPackage.version, demo: true, setupRequired: false, passkeys: false });
  });

  it('logs no line for a good health check, one for a failed one, and both lines for other requests', async () => {
    const lines: Record<string, unknown>[] = [];
    const logger = { level: 'info', stream: { write: (line: string) => lines.push(JSON.parse(line) as Record<string, unknown>) } };
    // With a setup code the health route reads the database, so closing it makes the route throw.
    const { app, db } = await createTestServer({ serverOptions: { logger }, setupCode: { code: 'unused' } as never });
    for (const request of [{ url: '/api/health' }, { url: '/api/health?from=docker' }, { method: 'HEAD' as const, url: '/api/health' }]) {
      expect((await app.inject(request)).statusCode).toBe(200);
    }
    expect(lines).toEqual([]);

    for (const url of ['/api/healthz', '/api/health/x']) {
      lines.length = 0;
      await app.inject({ url });
      expect(lines.map((line) => line.msg), url).toEqual(expect.arrayContaining(['incoming request', 'request completed']));
    }

    lines.length = 0;
    db.close();
    expect((await app.inject({ url: '/api/health' })).statusCode).toBe(500);
    // Two lines: the error itself and the outcome.
    expect(lines).toHaveLength(2);
    expect(lines[1]).toMatchObject({ msg: 'request completed', req: { method: 'GET', url: '/api/health' }, res: { statusCode: 500 }, responseTime: expect.any(Number) });
  });

  it('logs one line for a health check that answers an error status', async () => {
    const lines: Record<string, unknown>[] = [];
    const logger = { level: 'info', stream: { write: (line: string) => lines.push(JSON.parse(line) as Record<string, unknown>) } };
    const { app } = await createTestServer({ serverOptions: { logger } });
    app.addHook('onRequest', async (_request, reply) => reply.code(503).send());
    expect((await app.inject({ url: '/api/health' })).statusCode).toBe(503);
    expect(lines).toEqual([
      expect.objectContaining({ msg: 'request completed', req: expect.objectContaining({ method: 'GET', url: '/api/health' }), res: { statusCode: 503 }, responseTime: expect.any(Number) }),
    ]);
  });

  it('registers every route of the shared route table', async () => {
    const { app } = await createTestServer();
    for (const route of Object.values(API_ROUTES)) {
      expect(app.hasRoute({ method: route.method, url: route.path }), `${route.method} ${route.path}`).toBe(true);
    }
  });

  it('does not wait forever for a request that never ends', async () => {
    const { app } = await createTestServer();
    expect(app.server.requestTimeout).toBe(10 * 60_000);
    await app.close();
  });

  it('answers unknown API routes with JSON 404', async () => {
    const { inject } = await createTestServer();
    for (const url of ['/api/nope', '/api']) {
      const response = await inject({ url, headers: { accept: 'text/html' } });
      expect(response.statusCode, url).toBe(404);
      expect(response.json().error, url).toBe('not_found');
    }
  });

  it('serves the web build: index.html no-cache, hashed assets immutable, client routes get the shell', async () => {
    // A web root whose own path contains "assets" must not make index.html immutable.
    const webDir = join(mkdtempSync(join(tmpdir(), 'wv-web-')), 'assets', 'dist');
    mkdirSync(join(webDir, 'assets'), { recursive: true });
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>WealthView</title>');
    writeFileSync(join(webDir, 'assets', 'index-abc123.js'), 'console.log(1)');
    writeFileSync(join(webDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    writeFileSync(join(webDir, 'manifest.webmanifest'), '{}');
    const { app } = await createTestServer({ webDir });

    const root = await app.inject({ url: '/' });
    expect(root.statusCode).toBe(200);
    expect(root.headers['cache-control']).toBe(NO_CACHE);
    expect(root.body).toContain('WealthView');

    const asset = await app.inject({ url: '/assets/index-abc123.js' });
    expect(asset.statusCode).toBe(200);
    expect(asset.headers['cache-control']).toBe(IMMUTABLE_CACHE);

    // The icons keep their names: asked for again at most once a day, not on every page change.
    expect((await app.inject({ url: '/icon.svg' })).headers['cache-control']).toBe(ICON_CACHE);
    expect((await app.inject({ url: '/manifest.webmanifest' })).headers['cache-control']).toBe(NO_CACHE);

    const page = await app.inject({ url: '/performance?range=1Y' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['cache-control']).toBe(NO_CACHE);
    expect(page.body).toContain('WealthView');

    // The asset detail route shares the /assets/ prefix with the hashed files.
    const detail = await app.inject({ url: '/assets/BTC' });
    expect(detail.statusCode).toBe(200);
    expect(detail.body).toContain('WealthView');
    // Asset ids may contain a dot (Kraken .T assets); a browser reload asks for HTML and gets the shell.
    const dotted = await app.inject({ url: '/assets/AAPLx.T', headers: { accept: 'text/html,application/xhtml+xml' } });
    expect(dotted.statusCode).toBe(200);
    expect(dotted.body).toContain('WealthView');
    // A missing script (fetched with */*) stays a 404.
    expect((await app.inject({ url: '/assets/missing.js', headers: { accept: '*/*' } })).statusCode).toBe(404);
  });

  it('names the numbers of the start page with the page, by the addresses the app asks for (web/src/api/early.test.tsx)', async () => {
    const webDir = mkdtempSync(join(tmpdir(), 'wv-web-'));
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>WealthView</title>');
    const { app, inject } = await createTestServer({ webDir });
    const linked = async (url: string) => [...String((await inject({ url, headers: { accept: 'text/html', 'sec-fetch-site': 'none' } })).headers.link ?? '').matchAll(/<([^>]+)>; rel=preload; as=fetch; crossorigin/g)].map((match) => match[1]);
    expect(await linked('/')).toEqual(['/api/boot', '/api/overview?range=ALL&currency=CHF&priceCurrency=CHF', '/api/sources']);
    await inject({ method: 'PUT', url: '/api/settings', payload: { displayMode: 'MIXED' } });
    expect(await linked('/')).toContain('/api/overview?range=ALL&currency=CHF&priceCurrency=USD');
    // Another page or range needs others, and who is signed out none.
    for (const url of ['/plan', '/?range=1Y', '/login', '/api/boot']) expect(await linked(url), url).toEqual([]);
    for (const headers of [{ accept: 'text/html', 'sec-fetch-site': 'none' }, { accept: 'text/html' }]) expect((await app.inject({ url: '/', headers })).headers.link).toBeUndefined();
    await app.close();
  });

  it('sends a signed-out browser that opens a page of the app straight to the login page', async () => {
    const webDir = mkdtempSync(join(tmpdir(), 'wv-web-'));
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>WealthView</title>');
    const { app, inject } = await createTestServer({ webDir });
    // A browser says where a visit comes from: typed or a bookmark (none), or a link inside the app (same-origin).
    const html = { accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'sec-fetch-site': 'none' };
    for (const url of ['/', '/performance?range=1Y', '/assets/BTC', '/Settings/', '/no-such-page']) {
      const response = await app.inject({ url, headers: html });
      expect(response.statusCode, url).toBe(302);
      expect(response.headers.location, url).toBe('/login');
      expect(response.headers['cache-control'], url).toBe('no-store');
      expect(response.body, url).not.toContain('WealthView');
    }
    // The pages that need no session, as the router of the web app reads them.
    for (const url of ['/login', '/setup', '/login/', '/LOGIN?twofactor=code']) {
      const response = await app.inject({ url, headers: html });
      expect(response.statusCode, url).toBe(200);
      expect(response.body, url).toContain('WealthView');
    }
    // Every screen of the web app: exactly those that need a session send a signed-out browser to the login page.
    for (const screen of SCREENS) {
      const response = await app.inject({ url: screen.path.replace(':assetId', 'BTC'), headers: html });
      expect(response.statusCode, screen.path).toBe(screen.auth ? 302 : 200);
    }
    // Signed in: the app.
    for (const url of ['/', '/performance?range=1Y']) expect((await inject({ url, headers: html })).statusCode, url).toBe(200);
    // An ended session counts as signed out.
    expect((await app.inject({ url: '/', headers: { ...html, cookie: `__Host-wv_session=${'a'.repeat(43)}` } })).statusCode).toBe(302);
    expect((await app.inject({ url: '/', headers: { ...html, 'sec-fetch-site': 'same-origin' } })).statusCode).toBe(302);
    // A link on another site: the browser leaves the SameSite=Strict cookie out although the user may be signed in. The
    // app starts and its own requests carry the cookie. The same for a browser that does not say where it comes from.
    expect((await app.inject({ url: '/', headers: { ...html, 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/', headers: { accept: html.accept } })).statusCode).toBe(200);
    // The demo's faked Android shell shows its update screen before any login.
    for (const url of ['/?shell=required', '/?range=1Y&%73hell=available']) expect((await app.inject({ url, headers: html })).statusCode, url).toBe(200);
    // Not a browser opening a page: answered as before (an asset id may end like a file; the app then sends to the login).
    expect((await app.inject({ url: '/' })).statusCode).toBe(200);
    expect((await app.inject({ url: '/assets/AAPLx.T', headers: html })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/overview', headers: html })).statusCode).toBe(401);
  });

  it('packs JSON answers for clients that accept it, and leaves small or unaccepted ones alone', async () => {
    const server = await createTestServer();
    await seedDemo(server.db);
    const inject = server.inject;
    const plain = await inject({ url: '/api/transactions' });
    expect(plain.headers['content-encoding']).toBeUndefined();
    expect(plain.body.length).toBeGreaterThan(1024);
    const packedBr = await inject({ url: '/api/transactions', headers: { 'accept-encoding': 'gzip, deflate, br, zstd' } });
    expect(packedBr.headers['content-encoding']).toBe('br');
    expect(packedBr.headers.vary).toBe('accept-encoding');
    expect(brotliDecompressSync(packedBr.rawPayload).toString()).toBe(plain.body);
    const packedGzip = await inject({ url: '/api/transactions', headers: { 'accept-encoding': 'gzip' } });
    expect(packedGzip.headers['content-encoding']).toBe('gzip');
    expect(gunzipSync(packedGzip.rawPayload).toString()).toBe(plain.body);
    // Tiny answers stay as they are.
    expect((await inject({ url: '/api/health', headers: { 'accept-encoding': 'br' } })).headers['content-encoding']).toBeUndefined();
  });

  it('answers 304 without a body when the client still holds the JSON answer', async () => {
    const server = await createTestServer();
    await seedDemo(server.db);
    const url = '/api/transactions';
    const headers = { 'accept-encoding': 'br' };
    const full = await server.inject({ url, headers });
    const tag = String(full.headers.etag);
    expect(tag).toMatch(/^W\/"[\w-]{43}"$/);
    const strong = tag.slice(2);
    // Also as a proxy or another encoding may send it back.
    for (const held of [tag, strong, `"other", ${tag}`, `${strong},"other"`]) {
      for (const encoding of ['br', 'gzip', 'identity']) {
        const same = await server.inject({ url, headers: { 'accept-encoding': encoding, 'if-none-match': held } });
        expect(same.statusCode, held).toBe(304);
        expect(same.rawPayload.length).toBe(0);
        // Every header but those of the body: security, no-store, the session cookie, Vary.
        const { 'content-type': _type, 'content-encoding': _encoding, 'content-length': _length, date: _date, ...rest } = full.headers;
        const { date: _now, ...sent } = same.headers;
        expect(sent).toEqual(rest);
        expect(sent).toMatchObject({ 'cache-control': 'no-store', vary: 'accept-encoding', 'x-frame-options': 'DENY' });
        expect(String(sent['set-cookie'])).toContain('__Host-wv_session=');
      }
    }
    for (const other of ['"other"', '', tag.slice(0, -2), tag.toLowerCase()]) {
      const sent = await server.inject({ url, headers: { ...headers, 'if-none-match': other } });
      expect(sent.statusCode, other).toBe(200);
      expect(sent.rawPayload).toEqual(full.rawPayload);
    }
    // Changed data: the whole new answer under a new tag.
    server.db.prepare('DELETE FROM entry WHERE id = (SELECT id FROM entry LIMIT 1)').run();
    const changed = await server.inject({ url, headers: { ...headers, 'if-none-match': tag } });
    expect(changed.statusCode).toBe(200);
    expect(changed.headers.etag).not.toBe(tag);
    expect(brotliDecompressSync(changed.rawPayload).toString()).not.toBe(brotliDecompressSync(full.rawPayload).toString());
  });

  it('renews the session with a 304 as with a full answer', async () => {
    const clock = { now: Date.parse('2026-12-01T10:00:00Z') };
    const server = await createTestServer({ config: { ...loadConfig({ WV_DATA_DIR: TEST_DATA_DIR, WV_DEMO: '1' }), now: () => new Date(clock.now) } });
    const url = '/api/settings';
    const tag = String((await server.inject({ url })).headers.etag);
    const expiry = server.db.prepare('SELECT expires_at FROM session').pluck();
    const before = String(expiry.get());
    clock.now += 2 * 86_400_000;
    const same = await server.inject({ url, headers: { 'if-none-match': tag } });
    expect(same.statusCode).toBe(304);
    expect(Date.parse(String(expiry.get())) - Date.parse(before)).toBe(2 * 86_400_000);
    expect(String(same.headers['set-cookie'])).toContain('__Host-wv_session=');
  });

  it('gives no tag and no 304 to errors, a missing session, HEAD, changes and CSV', async () => {
    const server = await createTestServer();
    await seedDemo(server.db);
    const tag = String((await server.inject({ url: '/api/transactions' })).headers.etag);
    const headers = { 'if-none-match': tag };
    const signedOut = await server.app.inject({ url: '/api/transactions', headers });
    expect(signedOut.statusCode).toBe(401);
    const saved = await server.inject({ method: 'PUT', url: '/api/settings', headers, payload: { displayMode: 'CHF' } });
    expect(saved.statusCode).toBe(200);
    const answers = [
      signedOut,
      await server.inject({ url: '/api/nope', headers }),
      await server.inject({ method: 'HEAD', url: '/api/transactions', headers }),
      saved,
      await server.inject({ url: '/api/transactions/export.csv', headers }),
    ];
    for (const answer of answers) {
      expect(answer.statusCode).not.toBe(304);
      expect(answer.headers.etag).toBeUndefined();
      expect(answer.headers['content-type']).toBeDefined();
    }
  });

  it('chooses Brotli before gzip and respects a refusal (q=0)', () => {
    expect(chooseEncoding('gzip, deflate, br, zstd')).toBe('br');
    expect(chooseEncoding('gzip;q=1.0, br;q=0')).toBe('gzip');
    expect(chooseEncoding('gzip;q=1, br;q=0.1')).toBe('gzip');
    expect(chooseEncoding('*')).toBe('br');
    expect(chooseEncoding('br;q=0, gzip;q=0')).toBeNull();
    expect(chooseEncoding('identity')).toBeNull();
    expect(chooseEncoding(undefined)).toBeNull();
  });

  it('sends the packed copies of the web build', async () => {
    const webDir = mkdtempSync(join(tmpdir(), 'wv-web-'));
    mkdirSync(join(webDir, 'assets'), { recursive: true });
    const script = 'console.log("wealthview");'.repeat(100);
    writeFileSync(join(webDir, 'index.html'), '<!doctype html><title>WealthView</title>');
    writeFileSync(join(webDir, 'assets', 'index-abc123.js'), script);
    writeFileSync(join(webDir, 'assets', 'index-abc123.js.br'), brotliCompressSync(script));
    writeFileSync(join(webDir, 'assets', 'index-abc123.js.gz'), gzipSync(script));
    const { app } = await createTestServer({ webDir });
    const packed = await app.inject({ url: '/assets/index-abc123.js', headers: { 'accept-encoding': 'gzip, br' } });
    expect(packed.headers['content-encoding']).toBe('br');
    expect(packed.headers['cache-control']).toBe(IMMUTABLE_CACHE);
    expect(brotliDecompressSync(packed.rawPayload).toString()).toBe(script);
    // A refused encoding is never sent, also not through "*".
    const refused = await app.inject({ url: '/assets/index-abc123.js', headers: { 'accept-encoding': 'gzip;q=0, *;q=1' } });
    expect(refused.headers['content-encoding']).toBe('br');
    const gzipOnly = await app.inject({ url: '/assets/index-abc123.js', headers: { 'accept-encoding': 'br;q=0, *' } });
    expect(gzipOnly.headers['content-encoding']).toBe('gzip');
    // A part of the file refers to the plain bytes.
    const part = await app.inject({ url: '/assets/index-abc123.js', headers: { 'accept-encoding': 'gzip, br', range: 'bytes=0-9' } });
    expect(part.statusCode).toBe(206);
    expect(part.headers['content-encoding']).toBeUndefined();
    expect(part.body).toBe(script.slice(0, 10));
    const raw = await app.inject({ url: '/assets/index-abc123.js' });
    expect(raw.headers['content-encoding']).toBeUndefined();
    expect(raw.body).toBe(script);
    // The files keep their own tags.
    const unchanged = await app.inject({ url: '/assets/index-abc123.js', headers: { 'if-none-match': String(raw.headers.etag) } });
    expect(unchanged.statusCode).toBe(304);
    expect(unchanged.headers.etag).toBe(raw.headers.etag);
  });
});

describe('a reverse proxy the server was not told about', () => {
  const visit = async (trustProxy: string | false, headers: Record<string, string>) => {
    const said: string[] = [];
    const config = { ...loadConfig({ WV_DEMO: '1', WV_DATA_DIR: TEST_DATA_DIR }), trustProxy };
    const { app } = await createTestServer({ config, log: { ...silentLog, warn: (line) => void said.push(line) } });
    for (let i = 0; i < 3; i += 1) await app.inject({ url: '/api/health', remoteAddress: '172.18.0.2', headers });
    return said;
  };

  const forwarded = { 'x-forwarded-for': '203.0.113.7' };

  it('is named once in the log, with the setting', async () => {
    expect(await visit(false, forwarded)).toEqual([expect.stringContaining('WV_TRUST_PROXY=172.18.0.2')]);
    expect(await visit('10.0.0.1', forwarded)).toHaveLength(1);
    // One that sends no X-Forwarded-For (nginx without further settings).
    expect(await visit(false, { origin: 'https://wealth.example.com' })).toHaveLength(1);
  });

  it('is not named when it is known or there is none', async () => {
    expect(await visit('172.18.0.0/16', forwarded)).toEqual([]);
    expect(await visit(false, {})).toEqual([]);
    expect(await visit(false, { origin: 'http://192.168.1.20:8080' })).toEqual([]);
  });
});

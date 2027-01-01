// Builds the Fastify app: packed answers, auth plugin, API, static web build (index.html no-cache, hashed assets
// immutable, sent packed from the build's .br/.gz copies).
import fastifyStatic from '@fastify/static';
import Fastify, { LogController, type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { existsSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { API_ROUTES, buildQuery, currenciesOf, type Logger } from '@wealthview/shared';
import { savedMode } from './api/define';
import { registerApi, type ApiDeps } from './api/index';
import { useErrorAnswers } from './api/routes/errors';
import { authPlugin } from './auth/index';
import { findSessionCookie } from './auth/sessions';
import type { Db } from './db/db';
import { registerCompression } from './compress';
import { lookPages } from './look';
import { notFound } from './notFound';
import { demoRoutes, routeToDemo, type DemoLook } from './demo/look';
import { redact } from './secrets/redact';

export const IMMUTABLE_CACHE = 'public, max-age=31536000, immutable';
export const NO_CACHE = 'no-cache';
/** The app icons and the logo: the same files for months, so a browser asks at most once a day whether they changed. */
export const ICON_CACHE = 'public, max-age=86400';
const ICON_FILE = /\.(svg|png|ico)(\.(br|gz))?$/;

interface ServerOptions {
  /** The demo a new user can look at; default none. */
  demoLook?: DemoLook;
  /** Default: no request log. `stream` default: stdout. */
  logger?: { level: string; stream?: { write(line: string): void } };
}

/** The Docker health check asks every 30 seconds: a good answer writes no log line, a failed one writes one. */
class RequestLog extends LogController {
  override incomingRequest(request: FastifyRequest, reply: FastifyReply): void {
    if (request.routeOptions.url !== API_ROUTES.health.path) super.incomingRequest(request, reply);
  }

  override requestCompleted(error: Error | null | undefined, request: FastifyRequest, reply: FastifyReply): void {
    if (request.routeOptions.url !== API_ROUTES.health.path) super.requestCompleted(error, request, reply);
    // With the request: there is no "incoming request" line that names method and url.
    else if (error || reply.statusCode >= 400) reply.log.warn({ req: request, res: reply, err: error ?? undefined, responseTime: reply.elapsedTime }, 'request completed');
  }
}

export async function buildServer(deps: ApiDeps, options: ServerOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: options.logger ?? false,
    logController: new RequestLog(),
    trustProxy: deps.config.trustProxy,
    bodyLimit: 1024 * 1024,
    // Every value is one text, as the routes expect: a name given twice counts once (the last).
    routerOptions: { querystringParser: (text) => Object.fromEntries(new URLSearchParams(text)) },
    // A request that never ends would hold its connection for good. Enough for the largest file on a slow line.
    requestTimeout: 10 * 60_000,
  });

  if (options.demoLook) routeToDemo(app, options.demoLook);
  registerCompression(app);
  // Also for the login and the setup, which have no handler of their own.
  useErrorAnswers(app);
  warnAboutUnknownProxy(app, deps.log);
  await app.register(authPlugin, { db: deps.db, config: deps.config, masterKey: deps.masterKey, setupCode: deps.setupCode ?? null });
  await registerApi(app, deps);
  demoRoutes(app, options.demoLook ?? null);

  // The start page needs these in any case. Named here, the browser asks for them together with the scripts, not only once
  // those have arrived and run (web/src/api/early.ts asks for the very same addresses and takes the answers over).
  app.addHook('onSend', async (request, reply, payload) => {
    if (request.method === 'GET' && request.url === '/' && findSessionCookie(deps.db, request)) reply.header('link', startAnswers(deps.db));
    return payload;
  });

  const hasWeb = existsSync(join(deps.config.webDir, 'index.html'));
  const lookPage = hasWeb ? lookPages(deps.config.webDir) : () => null;
  if (hasWeb) {
    app.addHook('preHandler', async (request, reply) => {
      const page = request.method === 'GET' && request.url.split('?')[0] === '/' ? lookPage(request.headers.cookie) : null;
      if (page) return reply.header('cache-control', NO_CACHE).type('text/html').send(page);
    });
    await app.register(fastifyStatic, {
      root: deps.config.webDir,
      wildcard: true,
      // The web build holds a .br and a .gz copy of each text file (the precompress plugin in web/vite.config.ts).
      preCompressed: true,
      setHeaders(reply, path) {
        // Vite puts content-hashed files under assets/ of the web root, and the app asks for the coin logos under
        // coins/ with their version (?v=, web/coinLogos.ts). The icons beside index.html keep their names: without a
        // lifetime the browser asks for them again on every page change. Everything else (index.html) is revalidated.
        const file = relative(deps.config.webDir, path);
        const versioned = file.startsWith(`assets${sep}`) || file.startsWith(`coins${sep}`);
        reply.header('cache-control', versioned ? IMMUTABLE_CACHE : ICON_FILE.test(file) ? ICON_CACHE : NO_CACHE);
      },
    });
  }

  app.setNotFoundHandler((request, reply) => {
    // A page is a GET outside /api that a browser navigates to (Accept: text/html) or that has no file extension.
    // So /assets/BTC and /assets/AAPLx.T are pages, while a missing /assets/x.js (fetched with */*) stays 404.
    const pathname = request.url.split('?')[0]!;
    const isApi = pathname === '/api' || pathname.startsWith('/api/');
    const wantsHtml = request.headers.accept?.includes('text/html') ?? false;
    const isPage = request.method === 'GET' && !isApi && (wantsHtml || !/\.[A-Za-z0-9]+$/.test(pathname));
    if (isPage && hasWeb) {
      // Client-side routes (e.g. /performance) get the app shell.
      const page = lookPage(request.headers.cookie);
      reply.header('cache-control', NO_CACHE).type('text/html');
      return page ? reply.send(page) : reply.sendFile('index.html');
    }
    return notFound(request, reply);
  });

  return app;
}

function startAnswers(db: Db): string {
  const query = { range: 'ALL', ...currenciesOf(savedMode(db)) };
  const addresses = [API_ROUTES.boot.path, `${API_ROUTES.overview.path}${buildQuery(query)}`, API_ROUTES.sources.path];
  return addresses.map((address) => `<${address}>; rel=preload; as=fetch; crossorigin`).join(', ');
}

/**
 * Without WV_TRUST_PROXY (or with a wrong one) every visitor seems to come from the proxy: they share one login limit, so
 * a stranger's wrong passwords keep the owner out. Said once, with the address to enter.
 */
function warnAboutUnknownProxy(app: FastifyInstance, log: Logger | undefined): void {
  let said = log === undefined;
  app.addHook('onRequest', async (request) => {
    const proxy = request.socket.remoteAddress;
    // The server itself never speaks https: a page opened over it came through a proxy, also one that does not say for whom.
    const throughProxy = request.headers['x-forwarded-for'] !== undefined || request.headers.origin?.startsWith('https://');
    if (said || proxy === undefined || !throughProxy || request.ip !== proxy) return;
    said = true;
    const address = proxy.replace(/^::ffff:/, '');
    log!.warn(`Requests are coming through a proxy at ${address} that WealthView doesn't recognize. If it is your own reverse proxy, set WV_TRUST_PROXY=${address} (or its network) and let it send X-Forwarded-For, otherwise all visitors share one login limit (docs/HTTPS.md)`);
  });
}

/** Plain JSON-lines logger for background work (sync, HTTP); secrets are redacted. */
export function createConsoleLogger(
  secrets: () => Iterable<string> = () => [],
  output: (line: string) => void = (line) => process.stdout.write(line),
): Logger {
  const write = (level: string, message: string, data?: Record<string, unknown>) => {
    const known = [...secrets()];
    const time = new Date().toISOString();
    // Redact every string before JSON encoding: encoding escapes newlines, so a multiline key (PEM) would no longer match.
    // Errors keep name, message and code (e.g. ECONNRESET); BigInt becomes text.
    const replacer = (_key: string, value: unknown): unknown => {
      if (value instanceof Error) {
        const code = (value as NodeJS.ErrnoException).code;
        return { name: value.name, message: redact(value.message, known), ...(typeof code === 'string' ? { code } : {}) };
      }
      if (typeof value === 'bigint') return value.toString();
      return typeof value === 'string' ? redact(value, known) : value;
    };
    let line: string;
    try {
      // The logger's own fields come first and cannot be replaced by data; a toJSON in data is ignored.
      // Spreading copies "__proto__" as a plain key, so data can never change the record's prototype.
      const { time: _time, level: _level, message: _message, toJSON: _toJSON, ...fields } = data ?? {};
      line = JSON.stringify({ time, level, message, ...fields }, replacer);
    } catch {
      // e.g. circular data or a throwing getter: keep the message and say that the data was left out.
      line = JSON.stringify({ time, level, message: redact(message, known), dataDropped: true });
    }
    output(`${line}\n`);
  };
  return {
    debug: () => {},
    info: (message, data) => write('info', message, data),
    warn: (message, data) => write('warn', message, data),
    error: (message, data) => write('error', message, data),
  };
}

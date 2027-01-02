// The demo inside a real WealthView: somebody who has nothing in it yet can look at one that is full. It is a second app
// with the invented numbers in a folder of its own, made when it is asked for and gone after two hours. A cookie of the
// signed-in user leads their requests there; the real app and its data are not touched.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { API_ROUTES, type Logger } from '@wealthview/shared';
import { openedOver } from '../auth/plainHttp';
import { SESSION_MS } from '../auth/lock';
import { COOKIE_NAME, createSession } from '../auth/sessions';
import { defineRoute } from '../api/define';
import { loadConfig, type Config } from '../config';
import { errorMessage } from '../errorMessage';
import { createHttp } from '../http/index';
import { notFound } from '../notFound';
import { createPriceService } from '../prices/index';
import { nameStoredAssets } from '../prices/names';
import { generateMasterKey } from '../secrets/index';
import type { buildServer } from '../server';
import { createSyncService } from '../sync/index';
import { createUpdateCheck } from '../updates/index';
import { fullDemoConnectors } from './full';
import { prepareDemoDatabase } from './seed';

const COOKIE = 'wv_demo';
const LASTS_MS = 2 * 60 * 60_000;
/** The cookie outlives the demo: a tab that still shows it is told so, and does not go on in the real data. */
const COOKIE_SECONDS = SESSION_MS / 1000;
const silent: Logger = { debug() {}, info() {}, warn() {}, error() {} };

const cookiesOf = (request: IncomingMessage) => request.headers.cookie?.split(/;\s*/) ?? [];

interface Look {
  /** What the cookie has to say. */
  id: string;
  /** Session of the demo, made here: it has no password anybody could enter. */
  session: string;
  app: FastifyInstance;
  close(): Promise<void>;
}

export class DemoLook {
  private look: Promise<Look> | null = null;
  private current: Look | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /** `build`: buildServer, handed over because the server builds this one too. */
  constructor(
    private readonly config: Config,
    private readonly build: typeof buildServer,
    private readonly log: Logger,
  ) {}

  /** Starts the demo, or finds the running one. */
  async open(): Promise<string> {
    this.look ??= this.make().then(
      (look) => (this.current = look),
      (error: unknown) => {
        this.look = null;
        throw error;
      },
    );
    const { id } = await this.look;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.close(), LASTS_MS);
    this.timer.unref();
    return id;
  }

  async close(): Promise<void> {
    if (this.timer) clearTimeout(this.timer);
    const look = await this.look?.catch(() => null);
    this.look = this.current = null;
    await look?.close().catch((error: unknown) => this.log.warn('The demo did not close cleanly', { error: errorMessage(error) }));
  }

  /** The demo when the request has its cookie; null: the real app answers. */
  appFor(request: IncomingMessage): Look | null {
    const { current } = this;
    return current && cookiesOf(request).includes(`${COOKIE}=${current.id}`) ? current : null;
  }

  private async make(): Promise<Look> {
    const dataDir = mkdtempSync(join(tmpdir(), 'wealthview-look-'));
    // Nothing of the real settings but where the pages are.
    const config: Config = { ...loadConfig({ WV_DEMO: '1', WV_DATA_DIR: dataDir }), webDir: this.config.webDir, trustProxy: this.config.trustProxy, demoLook: true };
    try {
      const masterKey = generateMasterKey();
      const db = await prepareDemoDatabase(config.dbPath, masterKey);
      nameStoredAssets(db);
      const http = createHttp({ allowedHosts: [], plainHttpHosts: [] });
      const connectors = fullDemoConnectors;
      const updates = createUpdateCheck({ db, config, http, log: silent });
      const sync = createSyncService({ db, config, connectors, prices: createPriceService({ db, http, config, log: silent }), http, masterKey, log: silent, updates });
      const app = await this.build({ db, config, connectors, sync, masterKey, http, updates });
      // Its cookies have the names of the real ones.
      app.addHook('onSend', async (_request, reply) => void reply.removeHeader('set-cookie'));
      await sync.recompute();
      await app.ready();
      const close = async () => {
        await app.close();
        await sync.stop();
        db.close();
        rmSync(dataDir, { recursive: true, force: true });
      };
      return { id: randomBytes(24).toString('base64url'), session: createSession(db, config, undefined).id, app, close };
    } catch (error) {
      rmSync(dataDir, { recursive: true, force: true });
      throw error;
    }
  }
}

const cookie = (value: string, seconds: number, secure: boolean) => `${COOKIE}=${value}; Max-Age=${seconds}; Path=/; HttpOnly; ${secure ? 'Secure; ' : ''}SameSite=Strict`;
/** These belong to the real app, also while the demo is shown. */
const REAL: ReadonlySet<string> = new Set([API_ROUTES.leaveDemo.path, API_ROUTES.logout.path]);
const LOGIN: ReadonlySet<string> = new Set([...REAL, API_ROUTES.login.path, API_ROUTES.loginCode.path]);

/** Before every other hook of the real app: hands the requests of who looks at the demo over to it. */
export function routeToDemo(app: FastifyInstance, look: DemoLook): void {
  app.addHook('onRequest', async (request, reply) => {
    if (REAL.has(request.url.split('?')[0]!)) return;
    const demo = look.appFor(request.raw);
    if (!demo) return;
    request.raw.headers.cookie = `${COOKIE_NAME}=${demo.session}`;
    reply.hijack();
    demo.app.routing(request.raw, reply.raw);
  });
  // After the login was checked: the cookie of a demo that is over (two hours, a restart).
  app.addHook('preValidation', async (request, reply) => {
    if (!cookiesOf(request.raw).some((item) => item.startsWith(`${COOKIE}=`)) || LOGIN.has(request.url.split('?')[0]!)) return;
    if (request.url.startsWith('/api/')) return reply.code(409).send({ error: 'demo_over', message: 'The demo is over. Load the page again to go on with your own data.' });
    // A page that loads anew is the real one. Without Secure: a page over plain http could not take the cookie back.
    if (request.headers.accept?.includes('text/html')) reply.header('set-cookie', cookie('', 0, false));
  });
}

/** Null: this is the demo itself. */
export function demoRoutes(app: FastifyInstance, look: DemoLook | null): void {
  defineRoute(app, 'startDemo', async (request, reply) => {
    if (!look) return notFound(request, reply);
    reply.header('set-cookie', cookie(await look.open(), COOKIE_SECONDS, openedOver(request) === 'https'));
    return { ok: true as const };
  });
  defineRoute(app, 'leaveDemo', async (request, reply) => {
    reply.header('set-cookie', cookie('', 0, openedOver(request) === 'https'));
    return { ok: true as const };
  });
  // Who logs out is out everywhere.
  if (look) app.addHook('onResponse', async (request, reply) => {
    if (request.routeOptions.url === API_ROUTES.logout.path && reply.statusCode === 200) await look.close();
  });
}

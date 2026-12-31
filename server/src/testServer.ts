// Test helper: the full server on an in-memory database in demo mode (fake connectors, no network).
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Connector, Logger, RateLimitedHttp, SourceKind } from '@wealthview/shared';
import type { InjectOptions } from 'fastify';
import type { SetupCode } from './auth/setup';
import { sessionHeaders } from './auth/testSession';
import { loadConfig, type Config } from './config';
import { connectorRegistry } from './connectors/index';
import { openDatabase, runMigrations, type Db } from './db/db';
import { createHttp } from './http/index';
import { yahooSwitch } from './prices/yahoo';
import { createPriceService, type PriceService } from './prices/index';
import type { MasterKey } from './secrets/index';
import { buildServer } from './server';
import { createUpdateCheck } from './updates/index';
import { createSyncService, type SyncService } from './sync/index';

export const silentLog = { debug() {}, info() {}, warn() {}, error() {} };

/** Data folder of test configs: the run's own folder (see testDataDir.ts), never written by anything else. */
export const TEST_DATA_DIR = process.env.WV_TEST_DATA_DIR ?? join(tmpdir(), 'wealthview-test-unused');

/** Every part is optional; the defaults are a fresh in-memory database, demo config, demo connectors and prices. */
interface TestServerOptions {
  /** Folder with a web build to serve; default none. */
  webDir?: string;
  db?: Db;
  config?: Config;
  connectors?: Record<SourceKind, Connector>;
  prices?: PriceService;
  masterKey?: MasterKey | null;
  sync?: SyncService;
  /** Outgoing calls; default the real fetch behind the allowlist. */
  http?: RateLimitedHttp;
  setupCode?: SetupCode | null;
  log?: Logger;
  /** Options of buildServer, e.g. the request log; default none. */
  serverOptions?: Parameters<typeof buildServer>[1];
}

/** `inject` sends a request with a valid session (see auth/testSession.ts); `app.inject` sends one without. */
export async function createTestServer(options: TestServerOptions = {}) {
  const baseConfig = options.config ?? { ...loadConfig({ WV_DATA_DIR: TEST_DATA_DIR, WV_DEMO: '1' }), webDir: join(tmpdir(), 'wv-no-web') };
  const config = { ...baseConfig, webDir: options.webDir ?? baseConfig.webDir };
  const db = options.db ?? openDatabase(':memory:');
  if (!options.db) runMigrations(db);
  const http = options.http ?? createHttp({ allowedHosts: config.allowedHosts, plainHttpHosts: config.plainHttpHosts, switchedOff: yahooSwitch(db) });
  const connectors = options.connectors ?? connectorRegistry(true);
  const prices = options.prices ?? createPriceService({ db, http, config, log: silentLog });
  const masterKey = options.masterKey ?? null;
  const sync = options.sync ?? createSyncService({ db, config, connectors, prices, http, masterKey, log: silentLog });
  const app = await buildServer({ db, config, connectors, sync, masterKey, http, setupCode: options.setupCode ?? null, updates: createUpdateCheck({ db, config, http, log: silentLog }), log: options.log }, options.serverOptions);
  const session = await sessionHeaders(db, config);
  const inject = (request: InjectOptions) => app.inject({ ...request, headers: { ...session, ...request.headers } });
  return { app, db, config, inject };
}

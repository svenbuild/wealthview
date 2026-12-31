// Server entry point: `node server/dist/main.js`. WV_DEMO=1 starts on a freshly seeded demo.db.
import { existsSync } from 'node:fs';
import { DEMO_PASSWORD, hasPassword, setPassword } from './auth/cliPassword';
import { SetupCode, storedSetupCode } from './auth/setup';
import { openDatabaseForUpdate } from './backup/versionSnapshot';
import { loadConfig, type Config } from './config';
import { connectorRegistry } from './connectors/index';
import type { Db } from './db/db';
import { lockDatabase } from './db/lock';
import { fullDemoConnectors } from './demo/full';
import { DemoLook } from './demo/look';
import { prepareDemoDatabase } from './demo/seed';
import { createHttp } from './http/index';
import { yahooSwitch } from './prices/yahoo';
import { createLogoFetcher } from './logos/index';
import { createPriceService } from './prices/index';
import { nameStoredAssets } from './prices/names';
import { generatedMasterKeyPath, generateMasterKey, holdsEncryptedSecrets, loadMasterKey, loadOrCreateMasterKey, type MasterKey } from './secrets/index';
import { describeUnreadable, unreadableWith } from './secrets/unreadable';
import { buildServer, createConsoleLogger } from './server';
import { createUpdateCheck } from './updates/index';
import { createSyncService } from './sync/index';
import type { Logger } from '@wealthview/shared';
import { errorMessage } from './errorMessage';
import { assertDataWritable, StartError, startProblem } from './startError';

/** How long a shutdown waits for open requests and a running sync to finish (docker stops after 30 s, see compose). */
const SHUTDOWN_WAIT_MS = 20_000;

async function openAppDatabase(config: Config, log: Logger): Promise<{ db: Db; masterKey: MasterKey }> {
  // A new version writes a snapshot before its migrations change the database (versionSnapshot.ts).
  assertDataWritable(config.dataDir, config.dbPath);
  if (!config.demo) {
    // Held until this process ends.
    lockDatabase(config.dbPath, `Another WealthView is already running on the data folder ${config.dataDir}. Stop it first; "docker ps" shows it.`);
    const db = await openDatabaseForUpdate(config, log);
    nameStoredAssets(db);
    return { db, masterKey: masterKeyFor(config, db, log) };
  }
  // Its papers for the taxes are sealed with the key while it is made.
  const masterKey = generateMasterKey();
  const db = await prepareDemoDatabase(config.dbPath, masterKey);
  await setPassword(db, DEMO_PASSWORD, { demo: true });
  return { db, masterKey };
}

/**
 * The secret file WV_MASTER_KEY_FILE when given (docs/SETTINGS.md). Otherwise a key in the data folder, made on the first
 * start (back it up together with the database).
 */
function masterKeyFor(config: Config, db: Db, log: Logger): MasterKey {
  if (config.masterKeyFile) {
    if (!existsSync(config.masterKeyFile)) throw new StartError(`The master key file ${config.masterKeyFile} (WV_MASTER_KEY_FILE) does not exist.`);
    return loadMasterKey(config.masterKeyFile);
  }
  const path = generatedMasterKeyPath(config.dataDir);
  // A missing key is made only while nothing is encrypted yet; otherwise the start stops and says what is missing.
  const { key, created } = loadOrCreateMasterKey(path, () => !holdsEncryptedSecrets(db));
  if (created) log.warn(`Master key created: ${path}. Copy it to a safe place outside this server. The backups do not hold it, and without it the stored API keys and papers for the taxes cannot be opened`, { file: path });
  return key;
}

/** Waits for `step`, at most `ms`; true when it finished in time. */
async function within(step: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => (timer = setTimeout(() => resolve(false), ms)));
  try {
    return await Promise.race([step.then(() => true), timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function start(): Promise<void> {
  // The database, its helper files and the key are for the owner of the folder only.
  process.umask(0o077);
  const config = loadConfig();
  const log = createConsoleLogger();
  const { db, masterKey } = await openAppDatabase(config, log);
  const unreadable = config.demo ? [] : describeUnreadable(unreadableWith(db, masterKey, 'newest'));
  if (unreadable.length > 0) log.warn('The master key does not open everything in this database. Put the right one back, or enter these again', { unreadable });
  // A fresh instance: its owner sets the first password in the browser with the code printed here (auth/setup.ts).
  const setupCode = !config.demo && !hasPassword(db) ? new SetupCode(log, () => storedSetupCode(db)) : null;

  const http = createHttp({ allowedHosts: config.allowedHosts, plainHttpHosts: config.plainHttpHosts, switchedOff: yahooSwitch(db), log });
  const connectors = config.demo ? fullDemoConnectors : connectorRegistry(false);
  const prices = createPriceService({ db, http, config, log, masterKey });
  const logos = createLogoFetcher({ db, http, config, log, masterKey });
  const updates = createUpdateCheck({ db, config, http, log });
  const sync = createSyncService({ db, config, connectors, prices, http, masterKey, log, logos, updates });
  const demoLook = config.demo ? undefined : new DemoLook(config, buildServer, log);
  const app = await buildServer({ db, config, connectors, sync, masterKey, http, setupCode, updates, log }, { logger: { level: config.logLevel }, demoLook });

  await logos.scaleOriginals();
  await app.listen({ host: config.host, port: config.port });
  sync.start();
  log.info('WealthView started', { version: config.version, demo: config.demo, port: config.port });

  // Each step runs even when an earlier one fails, so the database is always closed cleanly.
  const shutdown = async () => {
    let code = 0;
    // No new requests from now on; open ones finish, and a running sync stops after its current page (each page is stored
    // in one transaction, so nothing is lost or doubled and the next start goes on from there). The wait is bounded, so
    // a hanging request or download never blocks an update; the database is closed in any case.
    const stopWork = async () => {
      const work = Promise.allSettled([app.close(), sync.stop(), demoLook?.close()]).then((results) => {
        const failed = results.find((result) => result.status === 'rejected');
        if (failed) throw failed.reason;
      });
      if (!(await within(work, SHUTDOWN_WAIT_MS))) log.warn('Shutdown did not wait any longer for open requests and background work');
    };
    for (const step of [stopWork, () => db.close()]) {
      try {
        await step();
      } catch (error) {
        log.error('Shutdown step failed', { error: errorMessage(error) });
        code = 1;
      }
    }
    process.exit(code);
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

start().catch((error: unknown) => {
  const problem = startProblem(error);
  // An error nobody foresaw keeps its stack.
  if (problem) createConsoleLogger().error(`WealthView cannot start: ${problem}`);
  else console.error(error);
  process.exit(1);
});

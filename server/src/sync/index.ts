// Sync service (DESIGN.md 2.6): scheduler, per-source locks, sync runs, price refresh and the serialized recompute.
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { API_ROUTES, BANK_KINDS, type ImportFile, type Logger, type RawAccount, type RecognizedWallet, type SourceKind, type SyncStartedResponse, type TestResult, type UpdateSourceRequest } from '@wealthview/shared';
import { runNightlyBackup } from '../backup/index';
import { assetInfo } from '../connectors/common';
import { deleteAccountsNotIn, listAccounts } from '../db/repo/accounts';
import { insertMissingAssets } from '../db/repo/assets';
import { setAccountCurrency } from '../db/repo/entries';
import { deleteSource, getSource, getSyncState, listSources, resetSyncState, updateSource, type SourceRow } from '../db/repo/sources';
import type { LogoFetcher } from '../logos/index';
import type { UpdateCheck } from '../updates/index';
import type { PriceService } from '../prices/index';
import { dayOf } from '../prices/util';
import { redact, sealSecrets } from '../secrets/index';
import { sourceError } from '../connectors/errors';
import { mailStateOf, withAssigned } from '../connectors/raiffeisen/index';
import { assignedOf, keyOf } from '../connectors/raiffeisen/mails';
import { duplicateAccount, markDuplicates } from './duplicates';
import { createKeyedLock, createLock } from './lock';
import { recomputeAll } from './recompute';
import { runSourceSync, sourceContext, sourceSecrets, storeImport, type Progress, type RunnerDeps } from './runner';
import { errorMessage } from '../errorMessage';

interface SyncDeps extends RunnerDeps {
  prices: PriceService;
  log: Logger;
  /** Fetches missing coin logos after the daily price refresh; none in tests. */
  logos?: LogoFetcher;
  /** Asks once a day for a newer version; none in tests. */
  updates?: Pick<UpdateCheck, 'refresh'>;
}

/** A request the server refuses; `statusCode` is the HTTP status the API answers with. */
export class RequestError extends Error {
  constructor(
    readonly statusCode: 400 | 401 | 404 | 409,
    message: string,
  ) {
    super(message);
    this.name = 'RequestError';
  }
}

export interface SyncService {
  /** Starts the scheduler: syncs per source interval, latest prices every 15 min (not in demo), daily top-up 00:45 UTC, nightly backup. */
  start(): void;
  /** Stops timers and waits for running syncs. */
  stop(): Promise<void>;
  /** Starts a sync of one source now (no overlap with a running one). */
  syncNow(sourceId: string): Promise<SyncStartedResponse>;
  /** Full engine recompute for both display currencies, serialized by one global lock. */
  recompute(): Promise<void>;
  /**
   * Daily price refresh (not in demo), then a recompute, as a background job. Resolves without waiting for the market
   * history, which no engine number reads (idle() and stop() wait for it), unless another source syncs. Errors are logged, never thrown.
   */
  refreshAndRecompute(): Promise<void>;
  /** Source ids with a running sync (for SourceDto.status). */
  running(): string[];
  /** Progress of the running sync of a source (SourceDto.progress). */
  progress(sourceId: string): Progress | null;
  /**
   * Before a new source is stored: refuses a key that may do more than read (the connector's checkSettings) and an
   * account another source already reads. Throws RequestError.
   */
  checkNewSource(kind: SourceKind, config: Record<string, unknown>, secrets: Record<string, string>): Promise<void>;
  /** Calls the connector's test() with the stored config and secrets (secrets redacted from its answer). */
  testSource(sourceId: string): Promise<TestResult>;
  /**
   * Changes a source; `secrets` holds only the fields to replace. A config or secret change stops a running sync, waits
   * for the source lock and is checked like a new source; a config change resets the sync state and deletes the accounts
   * listAccounts no longer returns, in one transaction. Name, enabled flag and interval change at once. Throws RequestError.
   */
  changeSource(sourceId: string, change: UpdateSourceRequest): Promise<void>;
  /** Reads a file the user picked (connector.importFile); returns the number of new entries. Throws RequestError. */
  importFile(sourceId: string, file: ImportFile): Promise<number>;
  /** What a pasted public key or address of a wallet is (Connector.recognizeWallet). Throws RequestError. */
  recognizeWallet(kind: SourceKind, text: string): Promise<RecognizedWallet[]>;
  /** Which account of the source the mails about `key` are of; the next sync books them. Throws RequestError. */
  assignMails(sourceId: string, key: string, iban: string): Promise<void>;
  /** Address of the bank's page where the user allows the access; the bank then calls back with `code` and `state`. */
  startConsent(sourceId: string): Promise<string>;
  /** The user allowed it: stores the access and starts a sync. Throws RequestError for an unknown or old `state`. */
  finishConsent(state: string, code: string): Promise<void>;
  /** Stops a running sync of the source and deletes it (cascade). */
  removeSource(sourceId: string): Promise<void>;
  /** One scheduler step; start() runs it every minute. */
  tick(): Promise<void>;
  /** Resolves when no sync and no background job runs (used by tests). */
  idle(): Promise<void>;
}

const TICK_MS = 60_000;
/** A source that failed is not asked again before this: Kraken locks the address of a server that goes on with a key that is gone. */
const AFTER_FAILURE_MIN = 15;
const LATEST_EVERY_MS = 15 * 60_000;
/**
 * Daily price top-up at 00:45 UTC (CoinGecko publishes the close of yesterday after 00:35), nightly backup at 02:00 UTC
 * (both caught up after a restart).
 */
const TOP_UP_MINUTE = 45;
const BACKUP_MINUTE = 120;
const CUT_OFF_WAIT_MS = 5 * 60_000;

/** The user has this long to allow the access on the bank's page. */
const CONSENT_MS = 60 * 60_000;

const minuteOfDay = (date: Date) => date.getUTCHours() * 60 + date.getUTCMinutes();

export function createSyncService(deps: SyncDeps): SyncService {
  const { db, config, log } = deps;
  const sourceLock = createKeyedLock();
  /** Serializes recomputes, so the derived tables are always written by one run at a time. Held only while computing. */
  const derivedLock = createLock();
  /** Serializes price refreshes (network calls). Never held together with another lock. */
  const priceLock = createLock();
  const runs = new Map<string, { controller: AbortController; done: Promise<void> }>();
  const progress = new Map<string, Progress>();
  /** Background jobs of the scheduler (prices with their market history, top-up, backup); idle() and stop() wait for them. */
  const jobs = new Set<Promise<void>>();
  /** Running consents by their `state`, a random text only the bank gets back to us. */
  const consents = new Map<string, { sourceId: string; until: number }>();
  let timer: NodeJS.Timeout | null = null;
  let stopped = false;
  let ticking = false;
  let lastLatestAt = 0;
  let lastTopUpDay = '';
  let lastBackupDay = '';

  // Accounts another (older) source reads too are marked first, so the engine leaves their entries out.
  const recompute = () =>
    derivedLock.run(() => {
      markDuplicates(db, deps.connectors);
      recomputeAll(db, dayOf(config.now()));
    });
  const recomputeLogged = () => recompute().catch((error: unknown) => log.error('Recompute failed', { error: errorMessage(error) }));

  async function refreshPrices(kind: 'daily' | 'latest', onNeeded?: () => void): Promise<void> {
    // Demo prices are fixed and the demo makes no network calls.
    if (config.demo) return;
    await priceLock
      .run(() => deps.prices.refresh(kind, onNeeded))
      .catch((error: unknown) => log.warn('Price refresh failed', { kind, error: errorMessage(error) }));
  }

  /** `ownId`: the source whose sync asks for it (still in `runs`); none for the top-up, a manual entry or Settings. */
  async function refreshAndRecompute(ownId?: string): Promise<void> {
    // Goes on once the needed days are stored; the same run loads the market history as a job of its own. `finally` for a
    // run that ends without getting there (an error, the demo). While another source syncs it waits for the whole run:
    // entries that arrived during it have no prices yet and would be published without them for longer.
    await new Promise<void>((needed) => {
      let publishedOn: string | null = null;
      const publish = () => {
        if (![...runs.keys()].every((id) => id === ownId)) return;
        publishedOn = dayOf(config.now());
        needed();
      };
      void background(async () => {
        await refreshPrices('daily', publish).finally(needed);
        // Midnight UTC passed while the history loaded: the day that closed is valued with its daily prices now.
        if (publishedOn !== null && publishedOn !== dayOf(config.now())) await recomputeLogged();
      });
    });
    await recomputeLogged();
    fetchLogos();
  }

  /**
   * Missing coin logos, in the background after the numbers are done: CoinGecko allows few calls without a key, so the
   * first run takes a few minutes. Not one of the jobs stop() waits for (a shutdown never waits for logos); one run at
   * a time, and never in the demo.
   */
  let fetchingLogos = false;
  function fetchLogos(): void {
    if (!deps.logos || fetchingLogos || stopped || config.demo) return;
    fetchingLogos = true;
    void deps.logos
      .refresh()
      .catch((error: unknown) => log.warn('Logo refresh failed', { error: errorMessage(error) }))
      .finally(() => (fetchingLogos = false));
  }

  /** Prices and numbers in the background; asked again meanwhile, it runs once more afterwards. */
  let refreshing = false;
  let refreshAgain = false;
  function refreshSoon(): void {
    refreshAgain = true;
    if (refreshing) return;
    refreshing = true;
    void background(async () => {
      while (refreshAgain && !stopped) {
        refreshAgain = false;
        await refreshAndRecompute();
      }
    }).finally(() => (refreshing = false));
  }

  function background(job: () => Promise<unknown>): Promise<void> {
    const running: Promise<void> = job()
      .then(() => {})
      .finally(() => jobs.delete(running));
    jobs.add(running);
    return running;
  }

  function source(sourceId: string): SourceRow {
    const row = getSource(db, sourceId);
    if (!row) throw new RequestError(404, 'Unknown source');
    return row;
  }

  /**
   * Stored secrets with `replacements` applied. When the stored ones cannot be read (e.g. after a new master key), a
   * request that sends every secret field it cannot do without replaces them all; anything else is refused.
   */
  function secretsFor(row: SourceRow, replacements: Record<string, string>, remove: string[] = []): Record<string, string> {
    try {
      const kept = Object.entries(sourceSecrets(row, deps.masterKey)).filter(([key]) => !remove.includes(key));
      return { ...Object.fromEntries(kept), ...replacements };
    } catch (error) {
      const fields = deps.connectors[row.kind].configFields.filter((field) => field.secret && !field.removableAs).map((field) => field.key);
      if (fields.every((key) => key in replacements)) return replacements;
      throw new RequestError(400, `The stored API keys can't be read (${errorMessage(error)}). Please enter all of them again`);
    }
  }

  const plainError = (error: unknown, kind: SourceKind, secrets: Record<string, string>) =>
    redact(errorMessage(sourceError(error, deps.connectors[kind].displayName, config.now())), Object.values(secrets));

  /**
   * The connector's network check of the settings, then its accounts, none of them read by another source already.
   * Returns the accounts; throws RequestError starting with `refusal` (secrets redacted).
   */
  async function checkSettings(
    source: { id: string | null; kind: SourceKind; config: Record<string, unknown> },
    secrets: Record<string, string>,
    refusal: string,
    stored?: Record<string, unknown>,
  ): Promise<RawAccount[]> {
    const connector = deps.connectors[source.kind];
    const ctx = sourceContext(deps, source, secrets, new AbortController().signal);
    try {
      const accounts = await connector.listAccounts(ctx);
      const problem = duplicateAccount(db, deps.connectors, source, accounts);
      if (problem) throw new Error(problem);
      await connector.checkSettings?.(ctx, stored);
      return accounts;
    } catch (error) {
      throw new RequestError(400, `${refusal}: ${plainError(error, source.kind, secrets)}`);
    }
  }

  /** The user corrected the currency of an account: what is stored of it moves along. */
  function setCurrencies(sourceId: string, accounts: RawAccount[]): number {
    const stored = new Map(listAccounts(db, sourceId).map((account) => [account.externalId, account.id]));
    return accounts.reduce((sum, { externalId, currency }) => {
      const id = stored.get(externalId);
      if (!id || !currency) return sum;
      insertMissingAssets(db, [assetInfo(currency)]);
      return sum + setAccountCurrency(db, id, currency);
    }, 0);
  }

  /** Adds secrets to those of a source (call under its lock). */
  function addSecrets(row: SourceRow, more: Record<string, string>): void {
    if (!deps.masterKey) throw new RequestError(400, 'WV_MASTER_KEY_FILE is not set: the access cannot be stored');
    updateSource(db, row.id, { secretEnc: sealSecrets(deps.masterKey, row.id, { ...sourceSecrets(row, deps.masterKey), ...more }) });
  }

  /** The answer of `work`, a plain RequestError (secrets redacted) when it fails. */
  async function refusing<T>(row: SourceRow, work: (secrets: Record<string, string>) => Promise<T>): Promise<T> {
    let secrets: Record<string, string> = {};
    try {
      secrets = sourceSecrets(row, deps.masterKey);
      return await work(secrets);
    } catch (error) {
      throw new RequestError(400, plainError(error, row.kind, secrets));
    }
  }

  /** New bookings of a bank: a source made of them would show a transfer as spending until its next sync. */
  function followBanks(kind: SourceKind): void {
    if (!BANK_KINDS.has(kind) || deps.connectors[kind].followsBanks) return;
    for (const row of listSources(db)) if (row.enabled && deps.connectors[row.kind].followsBanks) {
      // One that runs now may have read the bookings before.
      void background(async () => {
        await runs.get(row.id)?.done;
        await syncNow(row.id);
      });
    }
  }

  async function syncNow(sourceId: string): Promise<SyncStartedResponse> {
    const row = getSource(db, sourceId);
    if (!row) return { started: false, message: 'Unknown source' };
    if (!row.enabled) return { started: false, message: 'The source is disabled' };
    if (stopped) return { started: false, message: 'The server is shutting down' };
    if (runs.has(sourceId)) return { started: false, message: 'A sync of this source is already running' };
    const controller = new AbortController();
    const done = sourceLock(sourceId)
      .run(async () => {
        // Read again under the lock: a config change (or disabling) may have finished while this run waited.
        const current = getSource(db, sourceId);
        if (!current || !current.enabled || controller.signal.aborted) return null;
        // Start and end are logged, so the log says whether a sync runs.
        log.info('Sync started', { source: sourceId, kind: current.kind });
        const outcome = await runSourceSync(deps, current, controller.signal, (item) =>
          item ? progress.set(sourceId, item) : progress.delete(sourceId),
        );
        if (outcome.error) log.warn('Sync failed', { source: sourceId, error: outcome.error });
        else log.info(outcome.aborted ? 'Sync stopped' : 'Sync finished', { source: sourceId, added: outcome.added });
        return outcome;
      })
      // Prices and the recompute run after the source lock is released, so a config change never waits for providers.
      .then((outcome) => {
        if (!outcome) return;
        if (outcome.added > 0) followBanks(row.kind);
        if (!outcome.aborted) return refreshAndRecompute(sourceId);
        // A stopped run may have stored pages already: publish them (no price refresh, the stop has a reason).
        if (outcome.pages > 0 && !stopped) return recomputeLogged();
      })
      .catch((error: unknown) => log.error('Sync crashed', { source: sourceId, error: errorMessage(error) }))
      .finally(() => runs.delete(sourceId));
    runs.set(sourceId, { controller, done });
    return { started: true, message: null };
  }

  async function tick(): Promise<void> {
    if (ticking || stopped || config.demo) return;
    ticking = true;
    try {
      const now = config.now();
      for (const row of listSources(db)) {
        const state = getSyncState(db, row.id);
        const interval = Math.max(row.syncIntervalMin, deps.connectors[row.kind].minSyncIntervalMin ?? 1, state?.lastError ? AFTER_FAILURE_MIN : 0);
        // A run that neither ended well nor failed was cut off by a restart or an update: it goes on soon, not after a whole
        // interval (up to a day). Not at once, so a sync that takes the server down does not do it again and again.
        const cutOff = state?.lastRunAt && !state.lastError && (state.lastOkAt ?? '') < state.lastRunAt;
        const wait = cutOff ? Math.min(interval * 60_000, CUT_OFF_WAIT_MS) : interval * 60_000;
        const due = !state?.lastRunAt || now.getTime() - Date.parse(state.lastRunAt) >= wait;
        // A provider that refused asked for a pause: no automatic run before it ends ("Sync now" still works).
        const resting = state?.retryAt ? now.getTime() < Date.parse(state.retryAt) : false;
        if (row.enabled && due && !resting && !runs.has(row.id)) await syncNow(row.id);
      }
      // Price jobs and the backup run in the background, so a slow one never delays the next tick.
      if (now.getTime() - lastLatestAt >= LATEST_EVERY_MS) {
        lastLatestAt = now.getTime();
        background(() => refreshPrices('latest'));
      }
      if (deps.updates) background(() => deps.updates!.refresh());
      if (minuteOfDay(now) >= TOP_UP_MINUTE && lastTopUpDay !== dayOf(now)) {
        lastTopUpDay = dayOf(now);
        background(() => refreshAndRecompute());
      }
      if (minuteOfDay(now) >= BACKUP_MINUTE && lastBackupDay !== dayOf(now)) {
        lastBackupDay = dayOf(now);
        background(() => runNightlyBackup(db, config, now).catch((error: unknown) => log.error('Backup failed', { error: errorMessage(error) })));
      }
    } finally {
      ticking = false;
    }
  }

  async function idle(): Promise<void> {
    while (runs.size > 0 || jobs.size > 0) await Promise.all([...[...runs.values()].map((run) => run.done), ...jobs]);
  }

  return {
    start() {
      stopped = false;
      // The derived tables may be older than the code or the data (e.g. after an update): recompute once, then tick.
      void recompute()
        .catch((error: unknown) => log.warn('Initial recompute failed', { error: errorMessage(error) }))
        .then(() => tick());
      timer = setInterval(() => void tick(), TICK_MS);
    },
    async stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
      for (const run of runs.values()) run.controller.abort();
      await idle();
      await derivedLock.run(() => {});
    },
    syncNow,
    recompute,
    refreshAndRecompute: () => background(() => refreshAndRecompute()),
    running: () => [...runs.keys()],
    progress: (sourceId) => progress.get(sourceId) ?? null,
    async checkNewSource(kind, config, secrets) {
      await checkSettings({ id: null, kind, config }, secrets, 'The source was not saved');
    },
    async testSource(sourceId) {
      const row = source(sourceId);
      let secrets: Record<string, string> = {};
      const clean = (text: string) => redact(text, Object.values(secrets));
      try {
        secrets = sourceSecrets(row, deps.masterKey);
        const result = await deps.connectors[row.kind].test(sourceContext(deps, row, secrets, new AbortController().signal));
        return { ok: result.ok, message: clean(result.message), ...(result.warnings ? { warnings: result.warnings.map(clean) } : {}) };
      } catch (error) {
        return { ok: false, message: plainError(error, row.kind, secrets) };
      }
    },
    async changeSource(sourceId, change) {
      const row = source(sourceId);
      const replacements = Object.fromEntries(Object.entries(change.secrets ?? {}).filter(([, value]) => value !== ''));
      const remove = change.removeSecrets ?? [];
      const replacing = Object.keys(replacements).length + remove.length > 0;
      if (replacing && !deps.masterKey) throw new RequestError(400, 'WV_MASTER_KEY_FILE is not set: API keys cannot be stored');
      const plain = { name: change.name, enabled: change.enabled, syncIntervalMin: change.syncIntervalMin };
      if (!replacing && change.config === undefined) {
        // Name, enabled flag and interval do not touch the sync state: no need to wait for a running sync.
        updateSource(db, sourceId, plain);
        return;
      }
      // A running sync is stopped: a new config resets its work anyway, new keys apply from the next run.
      if (replacing || !isDeepStrictEqual(change.config, row.config)) runs.get(sourceId)?.controller.abort();
      const { removed, exchanged } = await sourceLock(sourceId).run(async () => {
        const current = source(sourceId);
        // Compared under the lock: an earlier change may have finished while this one waited.
        const configChanged = change.config !== undefined && !isDeepStrictEqual(change.config, current.config);
        if (!configChanged && !replacing) {
          updateSource(db, sourceId, plain);
          return { removed: 0, exchanged: 0 };
        }
        // Secrets are opened only here: to check the new settings and list their accounts, or to merge replaced fields.
        const secrets = secretsFor(current, replacements, remove);
        const accounts = await checkSettings({ ...current, config: configChanged ? change.config! : current.config }, secrets, 'The new settings were not saved', replacing ? undefined : current.config);
        const keep = configChanged ? accounts.map((account) => account.externalId) : null;
        return db.transaction(() => {
          updateSource(db, sourceId, {
            ...plain,
            config: configChanged ? change.config : undefined,
            secretEnc: replacing ? sealSecrets(deps.masterKey!, sourceId, secrets) : undefined,
          });
          if (!keep) return { removed: 0, exchanged: 0 };
          resetSyncState(db, sourceId);
          return { removed: deleteAccountsNotIn(db, sourceId, keep), exchanged: setCurrencies(sourceId, accounts) };
        })();
      });
      if (removed + exchanged > 0) await recomputeLogged();
      // Its rates may not be there yet.
      if (exchanged > 0) refreshSoon();
    },
    async importFile(sourceId, file) {
      const connector = deps.connectors[source(sourceId).kind];
      if (!connector.importFile) throw new RequestError(400, 'This source reads no files');
      const added = await sourceLock(sourceId).run(async () => {
        const row = source(sourceId);
        const accountIds = new Map(listAccounts(db, sourceId).map((account) => [account.externalId, account.id]));
        return refusing(row, async (secrets) => {
          const result = await connector.importFile!(sourceContext(deps, row, secrets, new AbortController().signal, accountIds), file);
          return db.transaction(() => {
            if (result.secrets) addSecrets(row, result.secrets);
            return storeImport(db, sourceId, result);
          })();
        });
      });
      // The numbers count it at once; the prices of a new fund follow.
      await recomputeLogged();
      // A file may correct bookings without a new one.
      followBanks(source(sourceId).kind);
      if (added > 0) refreshSoon();
      return added;
    },
    async recognizeWallet(kind, text) {
      const connector = deps.connectors[kind];
      if (!connector.recognizeWallet) throw new RequestError(400, 'This source has no wallets');
      try {
        return await connector.recognizeWallet(sourceContext(deps, { config: {} }, {}, new AbortController().signal), text);
      } catch (error) {
        throw new RequestError(400, errorMessage(error));
      }
    },
    async assignMails(sourceId, key, iban) {
      runs.get(sourceId)?.controller.abort();
      await sourceLock(sourceId).run(() => {
        const row = source(sourceId);
        const { checkpoint } = getSyncState(db, sourceId) ?? {};
        const state = mailStateOf(checkpoint);
        if (row.kind !== 'raiffeisen' || !state.mails.some((mail) => keyOf(mail) === key)) throw new RequestError(400, 'No email is waiting for this answer');
        if (!listAccounts(db, sourceId).some((account) => account.externalId === iban)) throw new RequestError(400, 'Unknown account');
        updateSource(db, sourceId, { config: withAssigned(row.config, { ...assignedOf(row.config), [key]: iban }, state) });
      });
      void background(async () => {
        await runs.get(sourceId)?.done;
        await syncNow(sourceId);
      });
    },
    async startConsent(sourceId) {
      const row = source(sourceId);
      const { consent } = deps.connectors[row.kind];
      if (!consent) throw new RequestError(400, 'This source doesn\'t need permission');
      // The one registered at the provider; without https of its own the user pastes the address the bank sent them to.
      const returnUrl = typeof row.config.returnUrl === 'string' ? row.config.returnUrl : config.publicUrl && `${config.publicUrl}${API_ROUTES.bankCallback.path}`;
      if (!returnUrl) throw new RequestError(400, 'WV_PUBLIC_URL is not set: the bank could not send you back to WealthView');
      const now = config.now().getTime();
      for (const [state, open] of consents) if (open.until < now) consents.delete(state);
      const state = randomBytes(24).toString('base64url');
      const url = await refusing(row, (secrets) => consent.start(sourceContext(deps, row, secrets, new AbortController().signal), returnUrl, state));
      consents.set(state, { sourceId, until: now + CONSENT_MS });
      return url;
    },
    async finishConsent(state, code) {
      const open = consents.get(state);
      consents.delete(state);
      if (!open || open.until < config.now().getTime()) throw new RequestError(400, 'This permission request is unknown or has expired. Start again in Sources.');
      await sourceLock(open.sourceId).run(async () => {
        const row = source(open.sourceId);
        addSecrets(row, await refusing(row, (secrets) => deps.connectors[row.kind].consent!.finish(sourceContext(deps, row, secrets, new AbortController().signal), code)));
        // From the start again: it may allow more accounts than before, and gives the longest history now.
        resetSyncState(db, open.sourceId);
      });
      // The last sync may still be fetching prices.
      void background(async () => {
        await runs.get(open.sourceId)?.done;
        await syncNow(open.sourceId);
      });
    },
    async removeSource(sourceId) {
      source(sourceId);
      runs.get(sourceId)?.controller.abort();
      await sourceLock(sourceId).run(() => deleteSource(db, sourceId));
      await recomputeLogged();
    },
    tick,
    idle,
  };
}

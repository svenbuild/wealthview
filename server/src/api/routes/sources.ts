// Sources and connectors (DESIGN.md 5, Sources screen). Secrets are encrypted on arrival and never sent back.
import type { FastifyPluginAsync } from 'fastify';
import { API_ROUTES, MAX_SOURCE_FILE_MB, newId, SOURCE_KINDS, TRANSIT_SOURCE_ID, type Connector, type CreateSourceRequest, type ImportFile, type SourceDto, type SourceKind } from '@wealthview/shared';
import { listAccounts, setAccountLabel } from '../../db/repo/accounts';
import { countEntriesBySource, knownEntryIds } from '../../db/repo/entries';
import { getSyncState, insertSource, listSources, type SourceRow } from '../../db/repo/sources';
import { sealSecrets } from '../../secrets/index';
import { consentEnd, storedSecretNames } from '../../sync/consent';
import { duplicateNotes } from '../../sync/duplicates';
import { RequestError } from '../../sync/index';
import { forgetPendingKey, pendingKey } from '../../sync/pendingKey';
import { sourceContext, sourceSecrets } from '../../sync/runner';
import { defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { sourceOr404, useErrorAnswers } from './errors';
import { errorMessage } from '../../errorMessage';

/** DESIGN.md 2.1: exchanges every 60 min, chains every 6 h; Revolut answers a few times a day, the bank's mails lie here. */
const DEFAULT_INTERVAL_MIN: Record<SourceKind, number> = { kraken: 60, revolutx: 60, onekey: 360, revolut: 480, raiffeisen: 15, finanzeninvest: 120 };
const MAX_INTERVAL_MIN = 7 * 24 * 60;
const MIN_SECRET_LENGTH = 8;
/** A key with what a wallet's app writes around it (Ledger's log of an account). */
const MAX_WALLET_TEXT = 20_000;
const MAX_NAME = 100;
/** The file comes as base64, a third longer. */
const MAX_IMPORT_BYTES = Math.ceil(MAX_SOURCE_FILE_MB * 1024 * 1024 * (4 / 3)) + 64 * 1024;

/** What a connector needs to say how its mailbox stands and what is missing. */
function storedContext(db: ApiDeps['db'], { bankMailDir, allowPrivateServers }: ApiDeps['config'], source: SourceRow) {
  const ids = new Map(listAccounts(db, source.id).map((account) => [account.externalId, account.id]));
  return { config: source.config, deployment: { esploraUrl: null, bankMailDir, allowPrivateServers }, knownIds: (account: string, prefix: string) => (ids.has(account) ? knownEntryIds(db, ids.get(account)!, prefix) : []) };
}

/** Funds the setup asks the savings plans of; none when the stored secrets cannot be read. */
function fundsWithoutPlan(deps: ApiDeps, source: SourceRow): Pick<SourceDto, 'fundsWithoutPlan'> {
  const connector = deps.connectors[source.kind];
  if (!connector.fundsWithoutPlan) return {};
  try {
    return { fundsWithoutPlan: connector.fundsWithoutPlan(sourceContext(deps, source, sourceSecrets(source, deps.masterKey), new AbortController().signal)) };
  } catch {
    return {};
  }
}

function sourceDto(deps: ApiDeps, source: SourceRow, counts = countEntriesBySource(deps.db)): SourceDto {
  const { db, sync, connectors, masterKey, config } = deps;
  const { consent, mailbox, notes } = connectors[source.kind];
  const stored = storedContext(db, config, source);
  const state = getSyncState(db, source.id);
  const running = sync.running().includes(source.id);
  const waiting = state?.lastError && state.retryAt ? state : null;
  const nextRun = state?.lastRunAt ? Date.parse(state.lastRunAt) + source.syncIntervalMin * 60_000 : 0;
  return {
    id: source.id,
    kind: source.kind,
    name: source.name,
    config: source.config,
    hasSecret: source.hasSecret,
    enabled: source.enabled,
    syncIntervalMin: source.syncIntervalMin,
    createdAt: source.createdAt,
    status: !source.enabled ? 'disabled' : running ? 'syncing' : waiting ? 'waiting' : state?.lastError ? 'error' : state?.lastOkAt ? 'ok' : 'never',
    lastRunAt: state?.lastRunAt ?? null,
    lastOkAt: state?.lastOkAt ?? null,
    lastError: state?.lastError ?? null,
    nextTryAt: waiting ? new Date(Math.max(Date.parse(waiting.retryAt!), nextRun)).toISOString() : null,
    progress: running ? sync.progress(source.id) : null,
    entriesCount: counts.get(source.id) ?? 0,
    accounts: listAccounts(db, source.id),
    storedSecrets: storedSecretNames(source, masterKey),
    ...(mailbox ? { mailbox: mailbox(stored, state?.checkpoint ?? null) } : {}),
    ...fundsWithoutPlan(deps, source),
    ...(consent?.isSetUp(source.config) ? { consent: { validUntil: consentEnd(consent, source, masterKey) } } : {}),
    notes: [...duplicateNotes(db, source.id), ...(notes?.(stored) ?? [])],
  };
}

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Secret fields only in `secrets`, everything else only in `config`, so no key is ever stored in plain text. */
function checkFields(connector: Connector, config: unknown, secrets: unknown): void {
  const secretKeys = new Set(connector.configFields.filter((field) => field.secret).map((field) => field.key));
  if (config !== undefined) {
    if (!isObject(config)) throw new RequestError(400, 'config must be an object');
    const leaked = Object.keys(config).find((key) => secretKeys.has(key));
    if (leaked) throw new RequestError(400, `"${leaked}" is a secret field; send it in secrets`);
  }
  if (secrets !== undefined) {
    if (!isObject(secrets)) throw new RequestError(400, 'secrets must be an object');
    for (const [key, value] of Object.entries(secrets)) {
      if (!secretKeys.has(key)) throw new RequestError(400, `"${key}" is not a secret field`);
      if (typeof value !== 'string') throw new RequestError(400, `"${key}" must be text`);
      // Short values could not be redacted reliably from logs and messages; real API keys are much longer.
      if (value !== '' && value.length < MIN_SECRET_LENGTH) throw new RequestError(400, `"${key}" is too short`);
    }
  }
}

function checkConfig(connector: Connector, config: Record<string, unknown>): void {
  try {
    connector.checkConfig?.(config);
  } catch (error) {
    throw new RequestError(400, `The source was not saved: ${errorMessage(error)}`);
  }
}

function checkName(name: unknown): string {
  if (typeof name !== 'string' || name.trim() === '') throw new RequestError(400, 'name must not be empty');
  if (name.trim().length > MAX_NAME) throw new RequestError(400, `A name has at most ${MAX_NAME} characters`);
  return name.trim();
}

/** The shortest sync interval a source of this connector may have. */
export const minSyncIntervalOf = (connector: Connector): number => connector.minSyncIntervalMin ?? 1;

function checkInterval(connector: Connector, value: unknown): number {
  const min = minSyncIntervalOf(connector);
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > MAX_INTERVAL_MIN) {
    throw new RequestError(400, `syncIntervalMin must be a whole number from ${min} to ${MAX_INTERVAL_MIN}`);
  }
  return value as number;
}

function fileOf(body: { name?: unknown; data?: unknown } | undefined) {
  const { name, data } = body ?? {};
  if (typeof name !== 'string' || typeof data !== 'string' || data === '') throw new RequestError(400, 'Choose a file');
  return { name, data: Buffer.from(data, 'base64') };
}

export const sourcesRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  useErrorAnswers(app);
  const { db, sync } = deps;

  defineRoute(app, 'connectors', async () => ({
    connectors: SOURCE_KINDS.map((kind) => ({
      kind,
      displayName: deps.connectors[kind].displayName,
      configFields: deps.connectors[kind].configFields,
      readsFiles: deps.connectors[kind].importFile !== undefined,
      makesKey: deps.connectors[kind].keyPair !== undefined,
    })),
    returnUrl: deps.config.publicUrl && `${deps.config.publicUrl}${API_ROUTES.bankCallback.path}`,
  }));

  defineRoute(app, 'sources', async () => {
    const counts = countEntriesBySource(db);
    return { sources: listSources(db).map((source) => sourceDto(deps, source, counts)) };
  });

  const kindOr404 = (kind: string): SourceKind => {
    if (!(SOURCE_KINDS as readonly string[]).includes(kind)) throw new RequestError(404, 'Unknown source kind');
    return kind as SourceKind;
  };

  /** The private part of the key made here for a source of this kind, under the name of its secret. */
  async function ownKey(kind: SourceKind, wanted: unknown): Promise<Record<string, string>> {
    const { keyPair } = deps.connectors[kind];
    if (wanted !== true) return {};
    if (!keyPair) throw new RequestError(400, 'WealthView can\'t create a key for this source');
    if (!deps.masterKey) throw new RequestError(400, 'WV_MASTER_KEY_FILE is not set: API keys cannot be stored');
    return { [keyPair.field]: (await pendingKey(db, deps.masterKey, kind, deps.connectors[kind])).privateKey };
  }

  defineRoute(app, 'publicKey', async (request) => {
    const kind = kindOr404(request.params.kind);
    if (!deps.connectors[kind].keyPair) throw new RequestError(400, 'WealthView can\'t create a key for this source');
    if (!deps.masterKey) throw new RequestError(400, 'WV_MASTER_KEY_FILE is not set: API keys cannot be stored');
    return { publicKey: (await pendingKey(db, deps.masterKey, kind, deps.connectors[kind])).publicKey };
  });

  defineRoute(app, 'recognizeWallet', async (request) => {
    const { text } = request.body ?? {};
    if (typeof text !== 'string' || text.trim() === '' || text.length > MAX_WALLET_TEXT) throw new RequestError(400, 'Paste a public key or an address');
    return { found: await sync.recognizeWallet(kindOr404(request.params.kind), text) };
  });

  async function create(body: Partial<CreateSourceRequest>, file?: ImportFile): Promise<SourceRow> {
    if (!(SOURCE_KINDS as readonly unknown[]).includes(body.kind)) throw new RequestError(400, 'Unknown source kind');
    const kind = body.kind as SourceKind;
    const name = checkName(body.name);
    checkFields(deps.connectors[kind], body.config ?? {}, body.secrets ?? {});
    checkConfig(deps.connectors[kind], body.config ?? {});
    const secrets = { ...Object.fromEntries(Object.entries(body.secrets ?? {}).filter(([, value]) => value !== '')), ...(await ownKey(kind, body.ownKey)) };
    if (Object.keys(secrets).length > 0 && !deps.masterKey) throw new RequestError(400, 'WV_MASTER_KEY_FILE is not set: API keys cannot be stored');
    const syncIntervalMin = body.syncIntervalMin === undefined ? DEFAULT_INTERVAL_MIN[kind] : checkInterval(deps.connectors[kind], body.syncIntervalMin);
    await sync.checkNewSource(kind, body.config ?? {}, secrets);
    const id = newId();
    insertSource(db, {
      id,
      kind,
      name,
      config: body.config ?? {},
      secretEnc: Object.keys(secrets).length > 0 ? sealSecrets(deps.masterKey!, id, secrets) : null,
      enabled: true,
      syncIntervalMin,
      createdAt: deps.config.now().toISOString(),
    });
    if (body.ownKey === true) forgetPendingKey(db, kind);
    if (file) {
      try {
        await sync.importFile(id, file);
      } catch (error) {
        await sync.removeSource(id);
        throw error;
      }
    }
    // Starts in the background; the scheduler would find it at its next minute only.
    await sync.syncNow(id);
    return sourceOr404(db, id);
  }

  defineRoute(app, 'createSource', async (request) => {
    const body = request.body ?? {};
    return { source: sourceDto(deps, await create(body, body.file ? fileOf(body.file) : undefined)) };
  }, { bodyLimit: MAX_IMPORT_BYTES });

  // One place for every file: the connectors know their own.
  defineRoute(app, 'importFile', async (request) => {
    const file = fileOf(request.body);
    const [found] = SOURCE_KINDS.flatMap((kind) => {
      const accounts = deps.connectors[kind].fileAccounts?.(file.data);
      return accounts ? [{ kind, accounts }] : [];
    });
    if (!found) throw new RequestError(400, 'WealthView doesn\'t recognize this file. It supports Raiffeisen account files (CSV), Revolut statements (Excel) and Finanzen Invest positions files, exactly as downloaded');
    const sources = listSources(db).filter((source) => source.kind === found.kind);
    const owner = sources.find((source) => listAccounts(db, source.id).some((account) => found.accounts.includes(account.externalId))) ?? sources[0];
    if (!owner) {
      const source = await create({ kind: found.kind, name: deps.connectors[found.kind].displayName, config: {}, secrets: {} }, file);
      return { source: sourceDto(deps, source), added: countEntriesBySource(db).get(source.id) ?? 0, created: true };
    }
    return { ...(await importInto(owner.id, file)), created: false };
  }, { bodyLimit: MAX_IMPORT_BYTES });

  async function importInto(id: string, file: ImportFile) {
    const added = await sync.importFile(id, file);
    // What was missing between the mails may be in it.
    if (sourceOr404(db, id).config.mailAddress) await sync.syncNow(id);
    return { source: sourceDto(deps, sourceOr404(db, id)), added };
  }

  defineRoute(app, 'assignMails', async (request) => {
    const { id } = sourceOr404(db, request.params.sourceId);
    const { key, iban } = request.body ?? {};
    if (typeof key !== 'string' || typeof iban !== 'string') throw new RequestError(400, 'Pick an account');
    await sync.assignMails(id, key, iban);
    return { source: sourceDto(deps, sourceOr404(db, id)) };
  });

  defineRoute(app, 'updateSource', async (request) => {
    const source = sourceOr404(db, request.params.sourceId);
    const body = request.body ?? {};
    checkFields(deps.connectors[source.kind], body.config, body.secrets);
    if (body.config) checkConfig(deps.connectors[source.kind], body.config);
    if (body.enabled !== undefined && typeof body.enabled !== 'boolean') throw new RequestError(400, 'enabled must be true or false');
    const removable = new Set(deps.connectors[source.kind].configFields.filter((field) => field.secret && field.removableAs).map((field) => field.key));
    if (body.removeSecrets !== undefined && !(Array.isArray(body.removeSecrets) && body.removeSecrets.every((key) => removable.has(key)))) throw new RequestError(400, 'Only optional keys can be removed');
    await sync.changeSource(source.id, {
      removeSecrets: body.removeSecrets,
      name: body.name === undefined ? undefined : checkName(body.name),
      config: body.config,
      secrets: body.ownKey === true ? { ...body.secrets, ...(await ownKey(source.kind, true)) } : body.secrets,
      enabled: body.enabled,
      syncIntervalMin: body.syncIntervalMin === undefined ? undefined : checkInterval(deps.connectors[source.kind], body.syncIntervalMin),
    });
    if (body.ownKey === true) forgetPendingKey(db, source.kind);
    return { source: sourceDto(deps, sourceOr404(db, source.id)) };
  });

  defineRoute(app, 'renameAccount', async (request) => {
    const account = listAccounts(db).find((item) => item.id === request.params.accountId);
    if (!account || account.sourceId === TRANSIT_SOURCE_ID) throw new RequestError(404, 'Unknown account');
    const source = sourceOr404(db, account.sourceId);
    const { label } = request.body ?? {};
    if (typeof label !== 'string') throw new RequestError(400, 'label must be a text');
    // The name of its source is no name of the user: a new one of the source shows then.
    const own = label.trim() === '' ? '' : checkName(label);
    setAccountLabel(db, account.id, own === '' || own === account.name ? null : own);
    return { source: sourceDto(deps, source) };
  });

  defineRoute(app, 'deleteSource', async (request) => {
    await sync.removeSource(sourceOr404(db, request.params.sourceId).id);
    return { ok: true as const };
  });

  defineRoute(app, 'testSource', async (request) => sync.testSource(sourceOr404(db, request.params.sourceId).id));

  defineRoute(app, 'syncSource', async (request) => sync.syncNow(sourceOr404(db, request.params.sourceId).id));

  defineRoute(
    app,
    'importSource',
    async (request) => importInto(sourceOr404(db, request.params.sourceId).id, fileOf(request.body)),
    { bodyLimit: MAX_IMPORT_BYTES },
  );

  defineRoute(app, 'startConsent', async (request) => ({ url: await sync.startConsent(sourceOr404(db, request.params.sourceId).id) }));

  defineRoute(app, 'finishConsent', async (request) => {
    const { address } = request.body ?? {};
    let query: URLSearchParams;
    try {
      query = new URL(String(address).trim()).searchParams;
    } catch {
      throw new RequestError(400, 'Copy the full address from the address bar, starting with https://');
    }
    const [state, code] = [query.get('state'), query.get('code')];
    if (!state || !code) throw new RequestError(400, query.has('error') ? 'Access was not granted' : 'This address contains no permission. Copy the one your browser shows after you leave the bank\'s page');
    await sync.finishConsent(state, code);
    return { ok: true as const };
  });

  const bankCallback: Parameters<typeof defineRoute<'bankCallback'>>[2] = async (request, reply) => {
    const { state, code } = request.query;
    let problem: string | null = 'Access was not granted';
    if (state && code) problem = await sync.finishConsent(state, code).then(() => null, errorMessage);
    // Back to the app; the page there says what came out of it.
    return reply.header('cache-control', 'no-store').redirect(`/sources?${new URLSearchParams(problem ? { bankError: problem } : { bank: 'allowed' }).toString()}`) as never;
  };
  // The address holds the bank's code: not for the request log.
  defineRoute(app, 'bankCallback', bankCallback, { logLevel: 'warn' });

  defineRoute(app, 'syncAll', async () => {
    const answers = await Promise.all(listSources(db).filter((source) => source.enabled).map((source) => sync.syncNow(source.id)));
    return { started: answers.filter((answer) => answer.started).length };
  });
};

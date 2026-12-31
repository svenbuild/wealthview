// Revolut (the bank account, not Revolut X), in two ways: the statements the user downloads in the app (statement.ts),
// and read-only through Enable Banking. That one the user allows on Revolut's page for at most 180 days; `session` holds
// what the bank gave for it, and from then on its bookings take the place of those from files.
import { generateKeyPair } from 'node:crypto';
import { promisify } from 'node:util';
import { addDays, DAY_MS, type Connector, type RawAccount, type SyncContext } from '@wealthview/shared';
import { perSync } from '../common';
import { passesByItself, testFailed } from '../errors';
import { ConsentNeededError, createClient, loadKey } from './client';
import { accountsOf, balancesOf, entriesOf, MAIN, type BankAccount, type BankBalances, type BankTransaction, type Pocket } from './convert';
import { FILE_IDS, isStatementFile, readStatement, replacedBy } from './statement';

/** Longest access Revolut gives. */
const CONSENT_DAYS = 180;
/** Read again with every sync: a card payment is booked days after its day. */
const OVERLAP_DAYS = 14;
const bankOf = (config: Record<string, unknown>) => ({ name: 'Revolut', country: String(config.country ?? '').trim() || 'DE' });

interface Session {
  session_id: string;
  accounts: BankAccount[];
  access: { valid_until: string };
}

function sessionOf(secrets: Record<string, string>): Session | null {
  return secrets.session ? (JSON.parse(secrets.session) as Session) : null;
}

const hasAccess = (config: Record<string, unknown>) => String(config.appId ?? '').trim() !== '';
/** Accounts the files are of. */
const fileAccounts = (config: Record<string, unknown>) => (Array.isArray(config.statements) ? (config.statements as RawAccount[]).map((account) => ({ ...account, fromFiles: true })) : []);
/** The last one of each account. */
const unique = (accounts: RawAccount[]) => [...new Map(accounts.map((account) => [account.externalId, account])).values()];

/** What Enable Banking knows of the application (GET /application). */
interface Application {
  environment?: string;
  redirect_urls?: string[];
}

const isSession = (value: Partial<Session>): value is Session => typeof value.session_id === 'string' && Array.isArray(value.accounts) && typeof value.access?.valid_until === 'string';
const isPocket = (value: Partial<Pocket>): value is Pocket => Array.isArray(value.transactions) && Array.isArray(value.balances?.balances) && typeof value.account?.identification_hash === 'string';

async function transactionsOf(ctx: SyncContext, uid: string, from: string | null): Promise<BankTransaction[]> {
  const client = createClient(ctx);
  const result: BankTransaction[] = [];
  let next: string | undefined;
  const seen = new Set<string>();
  do {
    const query = from ? { date_from: from } : { strategy: 'longest' };
    const page = await client.get<{ transactions: BankTransaction[]; continuation_key?: string | null }>(`/accounts/${uid}/transactions`, { ...query, continuation_key: next });
    result.push(...page.transactions);
    next = page.continuation_key ?? undefined;
    if (next && seen.has(next)) throw new Error('Revolut sent the same page again');
    if (next) seen.add(next);
  } while (next);
  return result;
}

/** Balances and bookings of one sync, read together so they fit each other. */
const readAll = perSync((ctx: SyncContext, from: string | null): Promise<Pocket[]> =>
  (async () => {
    const session = sessionOf(ctx.secrets);
    if (!session) return [];
    if (Date.parse(session.access.valid_until) <= ctx.now().getTime()) throw new ConsentNeededError();
    const pockets: Pocket[] = [];
    for (const account of session.accounts) {
      const balances = await createClient(ctx).get<BankBalances>(`/accounts/${account.uid}/balances`);
      pockets.push({ account, balances, transactions: await transactionsOf(ctx, account.uid, from) });
    }
    return pockets;
  })(),
);

/** Never from the future: the clock may have been ahead at the last sync. */
const fromOf = (ctx: SyncContext, checkpoint: unknown) => (checkpoint ? addDays([(checkpoint as { day: string }).day, ctx.now().toISOString().slice(0, 10)].sort()[0]!, -OVERLAP_DAYS) : null);

export const revolutConnector: Connector = {
  kind: 'revolut',
  displayName: 'Revolut',
  // The bank answers about four times a day without the user.
  minSyncIntervalMin: 360,
  configFields: [
    { key: 'appId', label: 'Enable Banking application ID', type: 'text', required: true, help: 'From enablebanking.com, API applications. The access is read-only.' },
    { key: 'returnUrl', label: 'Redirect URL', type: 'text', pattern: '^https://', help: 'The one entered at Enable Banking, if it is not the address of this WealthView.' },
    { key: 'country', label: 'Country of the Revolut company', type: 'text', placeholder: 'DE', pattern: '^[A-Z]{2}$', help: 'Two letters, for example GB for an account of the United Kingdom.' },
    { key: 'privateKey', label: 'Private key (PEM)', type: 'textarea', secret: true, required: true, placeholder: '-----BEGIN PRIVATE KEY-----', help: 'The .pem file of the application.' },
  ],

  keyPair: {
    field: 'privateKey',
    make: async () => promisify(generateKeyPair)('rsa', { modulusLength: 4096, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }),
  },

  async checkSettings(ctx) {
    if (!hasAccess(ctx.config) && !ctx.secrets.privateKey) return;
    loadKey(ctx.secrets.privateKey);
    let application: Application;
    try {
      application = await createClient(ctx).get<Application>('/application');
    } catch (error) {
      if (passesByItself(error, ctx.now())) return;
      throw error;
    }
    if (application.environment === 'SANDBOX') throw new Error('This application is one of the Sandbox, which has only test banks. Register one with Production');
    const returnUrl = ctx.config.returnUrl;
    if (typeof returnUrl === 'string' && application.redirect_urls && !application.redirect_urls.includes(returnUrl)) throw new Error(`The application has another redirect URL. Enter there: ${returnUrl}`);
  },

  async test(ctx) {
    try {
      const session = sessionOf(ctx.secrets);
      if (!session) return { ok: true, message: hasAccess(ctx.config) ? 'Revolut has not allowed the access yet' : 'Reads the statements you pick' };
      await createClient(ctx).get(`/sessions/${session.session_id}`);
      return { ok: true, message: `Connected until ${session.access.valid_until.slice(0, 10)}, ${session.accounts.length} accounts` };
    } catch (error) {
      return testFailed(ctx, 'Revolut', error);
    }
  },

  async listAccounts(ctx) {
    return unique([...fileAccounts(ctx.config), ...accountsOf(sessionOf(ctx.secrets)?.accounts ?? [])]);
  },

  async fetchBalances(ctx, start) {
    const time = ctx.now().toISOString();
    return balancesOf(await readAll(ctx, fromOf(ctx, start?.checkpoint)), time);
  },

  async *fetchEntries(ctx, start) {
    const from = fromOf(ctx, start.checkpoint);
    const entries = entriesOf(await readAll(ctx, from));
    const today = ctx.now().toISOString().slice(0, 10);
    // The first time: these are the same bookings as in the files.
    const replaced = start.checkpoint || entries.length === 0 ? [] : replacedBy(entries[0]!.time, ctx.knownIds(MAIN, FILE_IDS));
    yield { window: { from: from ?? today, to: today }, entries, cursor: null, windowDone: true, checkpoint: { day: today }, ...(replaced.length > 0 ? { removes: { accountExternalId: MAIN, externalIds: replaced } } : {}) };
  },

  fileAccounts: (data) => (isStatementFile(data) ? [MAIN] : null),

  /** A statement of the app; or what was read from Enable Banking before the source existed: an account with its bookings, or the allowed access. */
  async importFile(ctx, file) {
    if (isStatementFile(file.data)) {
      if (sessionOf(ctx.secrets)) throw new Error('This source reads its bookings from Revolut by itself. The file is not needed');
      const found = readStatement(ctx, file.data, fileAccounts(ctx.config));
      return { ...found, config: { ...ctx.config, statements: found.accounts.map(({ fromFiles: _known, ...account }) => account) } };
    }
    let value: Partial<Session> & Partial<Pocket>;
    try {
      value = JSON.parse(Buffer.from(file.data).toString('utf8')) as typeof value;
    } catch {
      throw new Error('This is no Revolut file (in the app: the account, More, Statement, Excel)');
    }
    if (isSession(value)) return { accounts: accountsOf(value.accounts), entries: [], secrets: { session: JSON.stringify(value) } };
    if (!isPocket(value)) throw new Error('This is no Revolut file');
    const entries = entriesOf([value]);
    return { accounts: accountsOf([value.account]), entries, balances: balancesOf([value], entries.at(-1)?.time ?? new Date(0).toISOString()) };
  },

  consent: {
    isSetUp: hasAccess,
    async start(ctx, redirectUrl, state) {
      const until = new Date(ctx.now().getTime() + CONSENT_DAYS * DAY_MS - 60_000).toISOString();
      const { url } = await createClient(ctx).post<{ url?: unknown }>('/auth', { access: { valid_until: until }, aspsp: bankOf(ctx.config), state, redirect_url: redirectUrl, psu_type: 'personal' });
      // The browser goes there.
      if (typeof url !== 'string' || !/^https:\/\//i.test(url)) throw new Error('Revolut sent an unexpected answer');
      return url;
    },
    async finish(ctx, code) {
      const session = await createClient(ctx).post<Session>('/sessions', { code });
      if (!isSession(session)) throw new Error('Revolut sent an unexpected answer');
      if (session.accounts.length === 0) throw new Error('Enable Banking gave no account. Open your application there, press "Link accounts", pick Revolut, then allow the access here again');
      return { session: JSON.stringify(session) };
    },
    validUntil: (secrets) => sessionOf(secrets)?.access.valid_until ?? null,
  },
};

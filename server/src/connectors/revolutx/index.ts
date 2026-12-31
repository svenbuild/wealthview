// Revolut X connector (DESIGN.md 3.2): signed read-only REST calls, one exchange account.
import { generateKeyPair } from 'node:crypto';
import { promisify } from 'node:util';
import type { Connector, RawBalance, SyncContext } from '@wealthview/shared';
import { createClient, DETAIL_BUCKET } from './client';
import { fetchEntryPages } from './entries';
import { assetInfo, decimalOf } from '../common';
import { passesByItself, testFailed } from '../errors';
import { ACCOUNT_ID, assetId } from './mapping';

interface Balance {
  currency: string;
  available?: string;
  staked?: string;
  reserved?: string;
  /** available + reserved + staked. */
  total: string | number;
}

export const revolutxConnector: Connector = {
  kind: 'revolutx',
  displayName: 'Revolut X',
  configFields: [
    {
      key: 'apiKey',
      label: 'API key',
      type: 'text',
      secret: true,
      required: true,
      help: 'Create the key as read-only in the Revolut X web app; Revolut X cannot report key permissions.',
    },
    {
      key: 'privateKey',
      label: 'Ed25519 private key (PEM)',
      type: 'textarea',
      secret: true,
      required: true,
      placeholder: '-----BEGIN PRIVATE KEY-----',
      help: 'Create it with "openssl genpkey -algorithm ed25519" and register its public key with the API key.',
    },
  ],

  keyPair: {
    field: 'privateKey',
    make: async () => promisify(generateKeyPair)('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } }),
  },

  async checkSettings(ctx) {
    createClient(ctx);
    try {
      await getBalances(ctx);
    } catch (error) {
      if (!passesByItself(error, ctx.now())) throw error;
    }
  },

  async test(ctx) {
    try {
      const balances = await getBalances(ctx);
      return {
        ok: true,
        message: `Connected, ${balances.length} balances`,
        warnings: ['Revolut X cannot report key permissions: make sure the API key is read-only.'],
      };
    } catch (error) {
      return testFailed(ctx, 'Revolut X', error);
    }
  },

  async listAccounts() {
    return [{ externalId: ACCOUNT_ID, name: 'Revolut X', type: 'exchange', chain: null, historyComplete: true }];
  },

  async fetchBalances(ctx) {
    const balances = await getBalances(ctx);
    const time = ctx.now().toISOString(); // after the read: a 429 wait must not date the balances too early
    return balances.map((balance): RawBalance => {
      const asset = assetId(balance.currency);
      return {
        accountExternalId: ACCOUNT_ID,
        asset,
        amount: decimalOf('Revolut X', balance.total, `balance for ${balance.currency}`).toFixed(),
        time,
        aligned: true,
        assetInfo: assetInfo(asset),
      };
    });
  },

  async *fetchEntries(ctx, start) {
    yield* fetchEntryPages(ctx, createClient(ctx), start);
  },
};

async function getBalances(ctx: SyncContext): Promise<Balance[]> {
  const balances = await createClient(ctx).get<Balance[]>('/1.0/balances', {}, DETAIL_BUCKET);
  if (!Array.isArray(balances)) throw new Error('Revolut X balances: unexpected response');
  return balances;
}

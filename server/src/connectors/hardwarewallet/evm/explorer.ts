// Thin clients for Etherscan-style explorer APIs (DESIGN.md 3.3). Etherscan V2 and the Blockscout universal API
// share the account module; they differ in base URL, chain parameter, key, tip and receipt calls.
import { DAY_MS, RetryLaterError, type SyncContext } from '@wealthview/shared';
import { HttpError } from '../../../http/index';
import type { Sleep } from '../chain';
import { SECRET_REJECTED, unsafeApiKey } from '../secrets';
import type { EvmChain, EvmProvider } from './chains';

export type ListAction = 'txlist' | 'txlistinternal' | 'tokentx';

/** Fields of txlist, txlistinternal and tokentx rows the connector reads (all strings, as the APIs send them). */
export interface ExplorerRow {
  blockNumber: string;
  timeStamp: string;
  hash: string;
  from: string;
  to: string | null;
  value: string;
  isError?: string;
  gasUsed?: string;
  gasPrice?: string;
  /** txlistinternal only. */
  traceId?: string;
  /** tokentx only. */
  contractAddress?: string;
  tokenName?: string;
  tokenSymbol?: string;
  tokenDecimal?: string;
  /** tokentx on Etherscan: token reputation, "2" = unsafe. */
  statusRep?: string;
}

export interface Explorer {
  tipHeight(): Promise<number>;
  /** Rows touching `address` from startBlock to endBlock (null: up to the newest block), oldest first. */
  list(action: ListAction, address: string, startBlock: number, endBlock: number | null, limit: number): Promise<ExplorerRow[]>;
  balance(address: string): Promise<bigint>;
  tokenBalance(address: string, contract: string): Promise<bigint>;
  /** L1 data fee of an OP-stack tx from its receipt; null when the receipt has no l1Fee. Throws without a receipt. */
  l1Fee(hash: string): Promise<bigint | null>;
}


interface ProviderSettings {
  host: string;
  /** Secret field of the API key. */
  keyField: string;
  keyLabel: string;
  /** Where a key is made. */
  keysAt: string;
  /** Requests per second (DESIGN.md 2.7). */
  rate: number;
  /** Calls, or credits where the host bills credits, per UTC day for every source of this server (see DAILY_BUDGET_NOTE). */
  dailyBudget: number;
  /** What one call costs against the budget: 1, or its credits. */
  callCost: number;
  base(chainId: number): string;
  tipParams: Record<string, string>;
}

/*
 * DAILY_BUDGET_NOTE: free quotas per day (official rate-limit docs, 2026-11-23): Etherscan 100,000 calls (blocked
 * once reached since 2026-11-03), Blockscout 100,000 credits at 20 credits per call (reset 00:00 UTC). Etherscan
 * does not say when the day resets, so each budget is 40 % of its quota: two budgets on either side of midnight stay
 * under it. Every attempt the HTTP layer sends counts, retries too.
 */
const PROVIDERS: Record<EvmProvider, ProviderSettings> = {
  etherscan: {
    host: 'api.etherscan.io',
    keyField: 'etherscanApiKey',
    keyLabel: 'Etherscan',
    keysAt: 'https://etherscan.io/apidashboard',
    rate: 2,
    dailyBudget: 40_000,
    callCost: 1,
    base: (chainId) => `https://api.etherscan.io/v2/api?chainid=${chainId}`,
    tipParams: { module: 'proxy', action: 'eth_blockNumber' },
  },
  blockscout: {
    host: 'api.blockscout.com',
    keyField: 'blockscoutApiKey',
    keyLabel: 'Blockscout',
    keysAt: 'https://dev.blockscout.com',
    rate: 3,
    // Credits: 20 per call (the default cost; the account module and JSON-RPC are not listed cheaper), so 2,000 calls.
    dailyBudget: 40_000,
    callCost: 20,
    base: (chainId) => `https://api.blockscout.com/v2/api?chain_id=${chainId}`,
    tipParams: { module: 'block', action: 'eth_block_number' },
  },
};

export const EXPLORER_KEY_FIELDS = (Object.entries(PROVIDERS) as [EvmProvider, ProviderSettings][]).map(([provider, { keyField, keyLabel }]) => ({ provider, key: keyField, label: keyLabel }));

/** Explorer answer: account module {status, message, result} or JSON-RPC {jsonrpc, result | error}. */
interface Envelope {
  status?: string;
  message?: string;
  result?: unknown;
  error?: { message?: string } | string;
}

const MAX_RATE_LIMIT_RETRIES = 5;

/** Calls (or credits) used per explorer host on the current UTC day, by every source of this server (exported for tests). */
export const explorerUsageToday = new Map<string, { day: string; used: number }>();

const usedToday = (provider: ProviderSettings, day: string) => {
  const usage = explorerUsageToday.get(provider.host);
  return usage?.day === day ? usage.used : 0;
};

/** Before a call: when the host's budget for today is used up, the run stops calmly until the next UTC day. */
function checkBudget(provider: ProviderSettings, now: Date): void {
  const day = now.toISOString().slice(0, 10);
  if (usedToday(provider, day) + provider.callCost > provider.dailyBudget) {
    throw new RetryLaterError(
      `Today's share of the free ${provider.keyLabel} quota is used up; the sync goes on tomorrow.`,
      new Date(Date.parse(day) + DAY_MS),
    );
  }
}

/** Counts one attempt the HTTP layer sends (first try and every retry). */
function countAttempt(provider: ProviderSettings, now: Date): void {
  const day = now.toISOString().slice(0, 10);
  explorerUsageToday.set(provider.host, { day, used: usedToday(provider, day) + provider.callCost });
}

/** Error text of an answer, or null when it carries a result. */
function errorOf(answer: Envelope): string | null {
  if (answer.error) return typeof answer.error === 'string' ? answer.error : (answer.error.message ?? 'JSON-RPC error');
  if ('jsonrpc' in answer) return typeof answer.result === 'string' && !answer.result.startsWith('0x') ? answer.result : null;
  if (answer.status === '1') return null;
  // "No records" is status "0" with an empty list and a "No ... found" message; any other status "0" is an error.
  if (Array.isArray(answer.result) && answer.result.length === 0 && /^no .*found/i.test(answer.message ?? '')) return null;
  return typeof answer.result === 'string' && answer.result ? answer.result : (answer.message ?? 'unknown error');
}

/** The key's own calls of a day, or the free ones of everybody on a chain. */
const DAY_USED_UP = /daily|per day|day\b.*limit|free api limit reached/i;

/** What the explorer's own error means and what to do (docs.etherscan.io, "Common Error Messages", 2026-12-31). */
function refusal(provider: ProviderSettings, chain: EvmChain, message: string, now: Date): Error {
  const { keyLabel } = provider;
  if (DAY_USED_UP.test(message)) {
    const named = Date.parse(`${/resets (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d)/i.exec(message)?.[1]?.replace(' ', 'T')}Z`);
    return new RetryLaterError(`The free ${keyLabel} calls of today are used up.`, new Date(named > now.getTime() ? named : Date.parse(now.toISOString().slice(0, 10)) + DAY_MS));
  }
  if (/rate limit|timeout|too many|try again/i.test(message)) return new RetryLaterError(`${keyLabel} was asked too often for now (${message}).`, new Date(now.getTime() + 5 * 60_000));
  if (/invalid api key|missing.*api key/i.test(message)) return new Error(`${keyLabel} does not know this API key. Copy it again from ${keyLabel}; a new one works after some minutes, one of another explorer never does (${message})`);
  if (/free api access is not supported|free tier|upgrade.*plan/i.test(message)) return new Error(`${chain.name} needs a paid ${keyLabel} plan, and this API key has none. Use a paid key, or remove ${chain.name} from this source.`);
  return new Error(`${keyLabel} (${chain.name}): ${message}`);
}

type RawRow = Omit<ExplorerRow, 'hash'> & { hash?: string; transactionHash?: string; index?: string };

/**
 * Older Blockscout versions name the internal tx fields transactionHash and index. A row without a tx hash, or an
 * internal row without a trace id, has no stable entry id and fails the sync instead of overwriting another entry.
 */
function normalizeRow(action: ListAction, { transactionHash, index, ...row }: RawRow, source: string): ExplorerRow {
  const hash = row.hash ?? transactionHash;
  const traceId = action === 'txlistinternal' ? (row.traceId ?? index) : row.traceId;
  if (!hash || (action === 'txlistinternal' && !traceId)) throw new Error(`${source}: ${action} row without a stable id`);
  // Paging and checkpoints rely on the block number: a row without one fails the sync instead of being skipped.
  if (!/^\d+$/.test(row.blockNumber ?? '') || !/^\d+$/.test(row.timeStamp ?? '')) throw new Error(`${source}: ${action} row ${hash} without block or time`);
  return { ...row, hash, traceId };
}

function hexToNumber(value: unknown, what: string): bigint {
  if (typeof value !== 'string' || !/^0x[0-9a-f]+$/i.test(value)) throw new Error(`Unexpected ${what}: ${String(value)}`);
  return BigInt(value);
}

function decimal(value: unknown, what: string): bigint {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error(`Unexpected ${what}: ${String(value)}`);
  return BigInt(value);
}

export function createExplorer(ctx: SyncContext, chain: EvmChain, sleep: Sleep): Explorer {
  const provider = PROVIDERS[chain.provider];
  const key = ctx.secrets[provider.keyField];
  if (!key) throw new Error(`${chain.name} needs the ${provider.keyLabel} API key: free, at ${provider.keysAt}`);
  // Never send a seed phrase pasted into the key field to a server.
  if (unsafeApiKey(key)) throw new Error(SECRET_REJECTED);
  ctx.http.configure(provider.host, { capacity: Math.max(1, provider.rate), refillPerSec: provider.rate });

  /**
   * One call. These APIs answer errors with HTTP 200 and status "0"; a rate limit answer is retried here with
   * backoff, any other error message fails the sync.
   */
  async function call(params: Record<string, string>, init: { method?: string; body?: string; url?: string } = {}): Promise<unknown> {
    const base = init.url ?? provider.base(chain.id);
    const url = `${base}${base.includes('?') ? '&' : '?'}${new URLSearchParams({ ...params, apikey: key })}`;
    for (let attempt = 0; ; attempt++) {
      checkBudget(provider, ctx.now());
      const answer = await ctx.http.json<Envelope>(url, {
        // Runs before every attempt the HTTP layer sends, so its own retries (429, 5xx, no answer) count too.
        prepare: () => {
          countAttempt(provider, ctx.now());
          return {};
        },
        signal: ctx.signal,
        method: init.method,
        body: init.body,
        headers: init.body ? { 'content-type': 'application/json' } : undefined,
      }).catch((error: unknown) => {
        // Blockscout's answer to a key whose plan does not cover the chain.
        if (!(error instanceof HttpError && error.status === 402)) throw error;
        throw new Error(`${chain.name} needs a paid ${provider.keyLabel} plan, and this API key has none. Use a paid key, or remove ${chain.name} from this source.`);
      });
      const message = errorOf(answer);
      if (message === null) return answer.result;
      if (/rate limit/i.test(message) && !DAY_USED_UP.test(message) && attempt < MAX_RATE_LIMIT_RETRIES) {
        await sleep(1000 * 2 ** attempt, ctx.signal);
        continue;
      }
      throw refusal(provider, chain, message, ctx.now());
    }
  }

  return {
    async tipHeight() {
      return Number(hexToNumber(await call(provider.tipParams), 'block number'));
    },
    async list(action, address, startBlock, endBlock, limit) {
      const result = await call({
        module: 'account',
        action,
        address,
        startblock: String(startBlock),
        ...(endBlock === null ? {} : { endblock: String(endBlock) }),
        page: '1',
        offset: String(limit),
        sort: 'asc',
      });
      if (!Array.isArray(result)) throw new Error(`${provider.keyLabel} (${chain.name}): ${action} returned no list`);
      return (result as RawRow[]).map((row) => normalizeRow(action, row, `${provider.keyLabel} (${chain.name})`));
    },
    async balance(address) {
      return decimal(await call({ module: 'account', action: 'balance', address, tag: 'latest' }), 'balance');
    },
    async tokenBalance(address, contract) {
      return decimal(await call({ module: 'account', action: 'tokenbalance', address, contractaddress: contract, tag: 'latest' }), 'token balance');
    },
    async l1Fee(hash) {
      // OP-stack chains are served by Blockscout, which has receipts only on its JSON-RPC endpoint.
      const receipt = (await call(
        {},
        {
          url: `https://api.blockscout.com/${chain.id}/json-rpc`,
          method: 'POST',
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getTransactionReceipt', params: [hash] }),
        },
      )) as { l1Fee?: unknown } | null;
      // No receipt yet: fail this sync instead of booking the fee without its L1 part; the next sync retries.
      if (!receipt) throw new Error(`${provider.keyLabel} (${chain.name}): no receipt for ${hash}`);
      return receipt.l1Fee === undefined || receipt.l1Fee === null ? null : hexToNumber(receipt.l1Fee, 'l1Fee');
    },
  };
}

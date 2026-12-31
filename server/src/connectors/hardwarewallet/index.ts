// Hardware wallet connector (DESIGN.md 3.3), one per brand (OneKey: brands.ts). Public data only: xpubs and
// addresses, never seeds. Each chain is a module (chain.ts, modules.ts): Bitcoin from Esplora, EVM chains from
// Etherscan V2 or Blockscout. Checkpoint: the last final block height per account, plus the state a module keeps
// (Bitcoin: the tx count per used address).
import type { Connector, EntryPage, FetchStart, RawBalance, SyncContext } from '@wealthview/shared';
import { realClock } from '../../http/index';
import { wholeNumbers } from '../common';
import { passesByItself, testFailed } from '../errors';
import { ONEKEY, type WalletBrand } from './brands';
import type { ChainRun, RunStart, Sleep, WalletAccount } from './chain';
import { accountsOf, parseConfig, rawAccounts } from './config';
import { accountsOfModule, MODULES, type WalletConfig } from './modules';
import { checkAddressType, recognizeWallet } from './recognize';
import { SECRET_REJECTED, unsafeApiKey } from './secrets';

/** Block height up to which all entries of an account are emitted (-1: none yet). */
type Heights = Record<string, number>;

/** Per account: the numbers its module keeps (Bitcoin: tx count per used address; missing in checkpoints of 1.0.8 and older). */
type ModuleState = Record<string, Record<string, number>>;

/** Stored when a window is done: `heights`, and per module that keeps state its accounts' state (`btc`). */
export interface WalletCheckpoint {
  /** End of the last finished window (ISO UTC). */
  time: string;
  heights: Heights;
  btc: ModuleState;
}

export interface WalletCursor {
  heights: Heights;
  /** Last block read per account in this window; a resume continues right after it (also inside an EVM re-read). */
  scanned: Heights;
  /** State of the accounts whose entries of this window are all stored. */
  btc: ModuleState;
}

interface WalletOptions {
  /** Rows per explorer call (EVM). Default 1000. */
  pageSize?: number;
  /** Bitcoin entries per page (whole blocks, so a page can be a bit larger). Default 500. */
  btcChunkSize?: number;
  /** Wait before retrying an explorer rate-limit answer. */
  sleep?: Sleep;
}

/** Start of the first window: the Bitcoin genesis block. */
const GENESIS = '2009-01-03T18:15:05.000Z';

const PRIVACY_WARNING =
  'Addresses are queried on public servers (mempool.space, blockstream.info, Etherscan, Blockscout), which can link them to each other.';

const field = (value: unknown, key: string): unknown => (value as Record<string, unknown> | null)?.[key];

/** Module state of every account in a stored object (checkpoint or cursor), from the keys of the modules that keep state. */
function stateOf(value: unknown): ModuleState {
  return Object.fromEntries(
    MODULES.filter((module) => module.keepsState).flatMap((module) => {
      const saved = field(value, module.key);
      return saved && typeof saved === 'object' ? Object.entries(saved).map(([accountId, numbers]) => [accountId, wholeNumbers(numbers)]) : [];
    }),
  );
}

/** The stored state a run starts from: the cursor of an interrupted window holds what it reached, the checkpoint the rest. */
function savedState(start: FetchStart): RunStart {
  return {
    heights: { ...wholeNumbers(field(start.checkpoint, 'heights')), ...(start.window ? wholeNumbers(field(start.cursor, 'heights')) : {}) },
    state: { ...stateOf(start.checkpoint), ...(start.window ? stateOf(start.cursor) : {}) },
  };
}

/**
 * The state of the given accounts, under the key of each module that keeps state (`{ btc: {...} }`). `btc` is always
 * there (the format of 1.0.9); a newer module's key only when the config has accounts of it, so a checkpoint without
 * them keeps its shape.
 */
function stateByModule(config: WalletConfig, state: ModuleState): Record<string, ModuleState> {
  return Object.fromEntries(
    MODULES.filter((module) => module.keepsState && (module.key === 'btc' || accountsOfModule(config, module).length > 0)).map((module) => [
      module.key,
      Object.fromEntries(accountsOfModule(config, module).filter((account) => account.id in state).map((account) => [account.id, state[account.id]!])),
    ]),
  );
}

const NO_STATE: FetchStart = { checkpoint: null, window: null, cursor: null };

/** Shortest sync interval: the free explorers have a daily quota (see evm/explorer.ts), and chains change slowly. */
const MIN_SYNC_INTERVAL_MIN = 60;

export function createHardwareWalletConnector(brand: WalletBrand, options: WalletOptions = {}): Connector {
  const runOptions = { pageSize: options.pageSize ?? 1000, chunkSize: options.btcChunkSize ?? 500, sleep: options.sleep ?? realClock.sleep };

  /** One run per module, with its accounts. */
  function runs(ctx: SyncContext, config: WalletConfig, saved: RunStart): { account: WalletAccount; run: ChainRun<WalletAccount> }[] {
    return MODULES.flatMap((module) => {
      const accounts = accountsOfModule(config, module);
      if (accounts.length === 0) return [];
      const run = module.createRun(ctx, accounts, saved, runOptions);
      return accounts.map((account) => ({ account, run }));
    });
  }

  async function* fetchEntries(ctx: SyncContext, start: FetchStart): AsyncIterable<EntryPage> {
    const config = parseConfig(ctx.config);
    const saved = savedState(start);
    const accounts = runs(ctx, config, saved);
    const checkpoint = start.checkpoint as WalletCheckpoint | null;
    const window = start.window ?? { from: checkpoint?.time ?? GENESIS, to: ctx.now().toISOString() };
    // Only accounts still in the config; each one advances on its own.
    const heights: Heights = Object.fromEntries(
      accounts.filter(({ account }) => account.id in saved.heights).map(({ account }) => [account.id, saved.heights[account.id]!]),
    );
    const scanned: Heights = start.window ? wholeNumbers(field(start.cursor, 'scanned')) : {};
    const state: ModuleState = { ...saved.state };
    const cursor = (): WalletCursor => ({ heights: { ...heights }, scanned: { ...scanned }, ...stateByModule(config, state) }) as WalletCursor;

    for (const [index, { account, run }] of accounts.entries()) {
      const resumeFrom = account.id in scanned ? scanned[account.id]! + 1 : undefined;
      for await (const chunk of run.chunks(account, heights[account.id] ?? -1, resumeFrom)) {
        ctx.signal.throwIfAborted();
        heights[account.id] = chunk.height;
        scanned[account.id] = chunk.scanned;
        if (chunk.state) state[account.id] = chunk.state;
        yield {
          window,
          entries: chunk.entries,
          cursor: cursor(),
          windowDone: false,
          progress: { done: index, total: accounts.length, label: account.name },
          assets: chunk.assets,
        };
      }
    }
    ctx.signal.throwIfAborted();
    yield {
      window,
      entries: [],
      cursor: cursor(),
      windowDone: true,
      checkpoint: { time: window.to, heights: { ...heights }, ...stateByModule(config, state) } as WalletCheckpoint,
      progress: { done: accounts.length, total: accounts.length, label: 'accounts' },
    };
  }

  return {
    kind: brand.kind,
    displayName: brand.displayName,
    configFields: [...MODULES.map((module) => module.field(brand)), ...MODULES.flatMap((module) => module.keyFields())],

    async test(ctx) {
      try {
        const config = parseConfig(ctx.config);
        // Also the key fields of providers no chosen chain uses: a seed phrase must never be kept.
        if (Object.values(ctx.secrets).some(unsafeApiKey)) return { ok: false, message: SECRET_REJECTED };
        const count = accountsOf(config).length;
        if (count === 0) return { ok: false, message: 'Add at least one wallet or address' };
        for (const module of MODULES) await module.test(ctx, accountsOfModule(config, module), runOptions.sleep);
        return { ok: true, message: `${count} accounts found`, warnings: [PRIVACY_WARNING] };
      } catch (error) {
        return testFailed(ctx, brand.displayName, error);
      }
    },

    checkConfig(config) {
      parseConfig(config);
    },

    recognizeWallet,

    /** A key that is missing or wrong is said when it is entered, not by the first sync; so is a wrong address type. */
    async checkSettings(ctx, stored) {
      const config = parseConfig(ctx.config);
      if (Object.values(ctx.secrets).some(unsafeApiKey)) throw new Error(SECRET_REJECTED);
      const known = new Set(accountsOf(parseConfig(stored ?? {})).map((account) => account.id));
      for (const wallet of config.btc) if (!known.has(wallet.id)) await checkAddressType(ctx, wallet.xpub, wallet.scriptType);
      for (const module of MODULES.filter((item) => item.keyFields().length > 0)) {
        try {
          await module.test(ctx, accountsOfModule(config, module), runOptions.sleep);
        } catch (error) {
          // A service that is away says nothing about the key.
          if (!passesByItself(error, ctx.now())) throw error;
        }
      }
    },

    accountIdentity(externalId) {
      const module = MODULES.find((item) => externalId.startsWith(`${item.key}:`));
      try {
        return module?.identity?.(externalId) ?? externalId;
      } catch {
        // An id that no longer parses (never expected) is compared as it is.
        return externalId;
      }
    },

    minSyncIntervalMin: MIN_SYNC_INTERVAL_MIN,

    async listAccounts(ctx) {
      return rawAccounts(parseConfig(ctx.config));
    },

    async fetchBalances(ctx, start = NO_STATE) {
      const config = parseConfig(ctx.config);
      const result: RawBalance[] = [];
      for (const { account, run } of runs(ctx, config, savedState(start))) result.push(...(await run.balances(account)));
      return result;
    },

    fetchEntries,
  };
}

export const onekeyConnector: Connector = createHardwareWalletConnector(ONEKEY);

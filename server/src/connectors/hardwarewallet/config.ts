// Reads and checks a hardware wallet source config (OneKey): one list per chain module. Public data only: a
// seed phrase or private key anywhere in it is rejected.
import type { RawAccount } from '@wealthview/shared';
import type { WalletAccount } from './chain';
import { accountsOfModule, MODULES, type WalletConfig } from './modules';
import { looksSecret, SECRET_REJECTED } from './secrets';

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap(strings);
  if (value && typeof value === 'object') return Object.values(value).flatMap(strings);
  return [];
}

function list(config: Record<string, unknown>, key: string): Record<string, unknown>[] {
  const value = config[key] ?? [];
  if (!Array.isArray(value) || !value.every((item) => item && typeof item === 'object')) throw new Error(`${key} must be a list`);
  return value as Record<string, unknown>[];
}

export function parseConfig(config: Record<string, unknown>): WalletConfig {
  if (strings(config).some(looksSecret)) throw new Error(SECRET_REJECTED);
  const parsed = Object.fromEntries(MODULES.map((module) => [module.key, module.parse(list(config, module.configKey))])) as WalletConfig;
  const ids = accountsOf(parsed).map((account) => account.id);
  if (new Set(ids).size !== ids.length) throw new Error('The same wallet or address is entered twice');
  return parsed;
}

/** Every account of the config, module by module. */
export function accountsOf(config: WalletConfig): WalletAccount[] {
  return MODULES.flatMap((module) => accountsOfModule(config, module));
}

export function rawAccounts(config: WalletConfig): RawAccount[] {
  return MODULES.flatMap((module) =>
    accountsOfModule(config, module).map(
      (account): RawAccount => ({ externalId: account.id, name: account.name, type: 'wallet', chain: module.chainOf(account), historyComplete: true }),
    ),
  );
}

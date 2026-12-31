// Every chain module of the hardware wallet connector, in form order. A new chain = a module folder plus one line
// here (README "Adding a chain").
import type { ChainModule, WalletAccount } from './chain';
import { btcModule } from './btc/module';
import { evmModule } from './evm/module';

export const CHAIN_MODULES = { btc: btcModule, evm: evmModule };

/** The parsed config: the accounts of each module, under its key. */
export type WalletConfig = { [K in keyof typeof CHAIN_MODULES]: ReturnType<(typeof CHAIN_MODULES)[K]['parse']> };

/** The same modules as a list, for code that treats every chain alike. */
export const MODULES: ChainModule<WalletAccount>[] = Object.values(CHAIN_MODULES);

/** The accounts of one module in a parsed config. */
export function accountsOfModule(config: WalletConfig, module: ChainModule<WalletAccount>): WalletAccount[] {
  return (config as Record<string, WalletAccount[]>)[module.key] ?? [];
}

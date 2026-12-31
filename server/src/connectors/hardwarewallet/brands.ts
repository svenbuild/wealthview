// The hardware wallets this connector serves. They differ only in name and in where their app shows the public keys;
// the data read is the same public blockchain data. The kind ids are stored with each source and never change.
import type { SourceKind } from '@wealthview/shared';

export interface WalletBrand {
  kind: Extract<SourceKind, 'onekey'>;
  displayName: string;
  /** Per chain module key (btc, evm, ...): where the wallet's app shows what to paste, in plain words. */
  help: Partial<Record<string, string>>;
}

const NEVER_SEED = 'Never enter a seed phrase or private key.';

export const ONEKEY: WalletBrand = {
  kind: 'onekey',
  displayName: 'Hardware wallet',
  help: {
    btc: `Extended public keys only. ${NEVER_SEED}`,
  },
};

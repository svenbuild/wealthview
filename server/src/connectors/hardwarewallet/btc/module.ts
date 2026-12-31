// Bitcoin as a chain module: one account per extended public key and address type, read from Esplora.
import type { ConfigField } from '@wealthview/shared';
import { text, type ChainModule } from '../chain';
import { parseExtendedKey, SCRIPT_TYPES, type ScriptType } from './derive';
import { esploraFor } from './esplora';
import { createBtcSync, type BtcWallet } from './wallet';

const XPUB_FIELD: ConfigField = {
  key: 'xpub',
  label: 'Extended public key',
  type: 'text',
  required: true,
  pattern: '^[xyz]pub[1-9A-HJ-NP-Za-km-z]{100,112}$',
};

const SCRIPT_FIELD: ConfigField = {
  key: 'scriptType',
  label: 'Address type',
  type: 'select',
  required: true,
  options: [
    { value: 'p2wpkh', label: 'Native SegWit (BIP84)' },
    { value: 'p2tr', label: 'Taproot (BIP86)' },
    { value: 'p2sh-p2wpkh', label: 'Nested SegWit (BIP49)' },
    { value: 'p2pkh', label: 'Legacy (BIP44)' },
  ],
};

/** The decoded key with its address type: the same for one wallet entered as xpub, ypub or zpub. Throws for a bad key. */
function walletKey(xpub: string, scriptType: ScriptType): string {
  const hdkey = parseExtendedKey(xpub, scriptType);
  return `${scriptType}:${Buffer.from(hdkey.publicKey!).toString('hex')}:${Buffer.from(hdkey.chainCode!).toString('hex')}`;
}

export const btcModule: ChainModule<BtcWallet> = {
  key: 'btc',
  configKey: 'btcWallets',
  keepsState: true,

  field(brand) {
    return {
      key: 'btcWallets',
      label: 'Bitcoin wallets',
      type: 'list',
      help: brand.help.btc,
      itemFields: [{ key: 'label', label: 'Name', type: 'text' }, XPUB_FIELD, SCRIPT_FIELD],
    };
  },

  keyFields: () => [],

  parse(items) {
    // The same key as xpub and as zpub is one wallet: compare the decoded key, not the text.
    const keys = new Set<string>();
    return items.map((item, index): BtcWallet => {
      const xpub = text(item, 'xpub');
      const scriptType = text(item, 'scriptType') as ScriptType;
      if (!SCRIPT_TYPES.includes(scriptType)) throw new Error(`Bitcoin wallet ${index + 1}: unknown address type`);
      let key: string;
      try {
        key = walletKey(xpub, scriptType);
      } catch (error) {
        throw new Error(`Bitcoin wallet ${index + 1}: ${(error as Error).message}`, { cause: error });
      }
      if (keys.has(key)) throw new Error('The same wallet or address is entered twice');
      keys.add(key);
      return { id: `btc:${scriptType}:${xpub}`, name: text(item, 'label') || `Bitcoin ${index + 1}`, xpub, scriptType };
    });
  },

  chainOf: () => 'btc',

  identity(accountId) {
    const [, scriptType, xpub] = accountId.split(':');
    return `btc:${walletKey(xpub!, scriptType as ScriptType)}`;
  },

  async test(ctx, accounts, sleep) {
    if (accounts.length > 0) await esploraFor(ctx, sleep).tipHeight();
  },

  createRun(ctx, accounts, start, options) {
    const sync = createBtcSync(ctx, accounts, start, options.chunkSize, options.sleep);
    return { balances: async (wallet) => [await sync.balance(wallet)], chunks: (wallet, after) => sync.chunks(wallet, after) };
  },
};

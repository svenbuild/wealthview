// What somebody pasted (or scanned) from a wallet's app: which chain and address type it is, so nobody has to know. An
// xpub does not say its address type (Ledger shows one for every type): the type whose first address was paid is it.
import type { RecognizedWallet, SyncContext } from '@wealthview/shared';
import { deriveAddress, parseExtendedKey, type ScriptType } from './btc/derive';
import { esploraFor } from './btc/esplora';
import { EVM_CHAINS } from './evm/chains';
import { looksSecret, SECRET_REJECTED } from './secrets';

/** Bitcoin's data service is asked slowly; after this long the user picks the type. */
const LOOK_MS = 45_000;

const TYPES: Record<ScriptType, string> = {
  p2wpkh: 'Native SegWit (addresses start with bc1q)',
  p2tr: 'Taproot (addresses start with bc1p)',
  'p2sh-p2wpkh': 'Nested SegWit (addresses start with 3)',
  p2pkh: 'Legacy (addresses start with 1)',
};
const ALL_TYPES = Object.keys(TYPES) as ScriptType[];
/** Trezor and others write the type around the key: "tr([d34db33f/86'/0'/0']xpub...)". */
const DESCRIPTORS: [RegExp, ScriptType][] = [
  [/\bsh\(wpkh\(|\b49['h]/, 'p2sh-p2wpkh'],
  [/\bwpkh\(|\b84['h]/, 'p2wpkh'],
  [/\btr\(|\b86['h]/, 'p2tr'],
  [/\bpkh\(|\b44['h]/, 'p2pkh'],
];
const PREFIXES: Record<string, ScriptType> = { zpub: 'p2wpkh', ypub: 'p2sh-p2wpkh' };

const KEY = /[xyz]pub[1-9A-HJ-NP-Za-km-z]{100,112}/;
const EVM = /0x[0-9a-fA-F]{40}(?![0-9a-fA-F])/;
const BITCOIN_ADDRESS = /^(bitcoin:)?(bc1[02-9ac-hj-np-z]{20,}|[13][1-9A-HJ-NP-Za-km-z]{25,34})\b/i;

const bitcoin = (xpub: string, scriptType: ScriptType): RecognizedWallet => ({ label: `Bitcoin, ${TYPES[scriptType]}`, config: { btcWallets: [{ xpub, scriptType }] }, needs: [] });

const chainsOf = (provider: string) => EVM_CHAINS.filter((chain) => chain.provider === provider && !chain.paidPlan);
const named = (chains: typeof EVM_CHAINS) => new Intl.ListFormat('en', { type: 'conjunction' }).format(chains.map((chain) => chain.name));

function ethereum(address: string): RecognizedWallet {
  const [first, more] = [chainsOf('etherscan'), chainsOf('blockscout')];
  const config = (chains: typeof EVM_CHAINS) => ({ evmAddresses: [{ address, chains: chains.map((chain) => String(chain.id)) }] });
  return {
    label: `Address on ${named(first)}`,
    config: config(first),
    needs: ['etherscanApiKey'],
    more: { label: named(more), config: config([...first, ...more]), needs: ['etherscanApiKey', 'blockscoutApiKey'] },
  };
}

/** A data service that wants a pause: the user is not made to wait for it. */
const noPause = () => Promise.reject(new Error('The Bitcoin data service is busy'));

/** The first of `types` whose first address was ever paid; null: none, or the data service is away or slow. */
async function paidType(ctx: SyncContext, xpub: string, types: ScriptType[]): Promise<ScriptType | null> {
  // A run of its own, so it can end sooner.
  const looking: SyncContext = { ...ctx, signal: AbortSignal.any([ctx.signal, AbortSignal.timeout(LOOK_MS)]) };
  try {
    for (const scriptType of types) {
      const first = deriveAddress(parseExtendedKey(xpub, scriptType), scriptType, 0, 0);
      const { chain_stats: settled, mempool_stats: open } = await esploraFor(looking, noPause).address(first);
      if (settled.tx_count + open.tx_count > 0) return scriptType;
    }
  } catch {
    // The user knows it too.
  }
  return null;
}

export async function recognizeWallet(ctx: SyncContext, text: string): Promise<RecognizedWallet[]> {
  if (looksSecret(text)) throw new Error(SECRET_REJECTED);
  const xpub = KEY.exec(text)?.[0];
  const address = EVM.exec(text)?.[0];
  if (xpub === undefined) {
    if (address !== undefined) return [ethereum(address.toLowerCase())];
    if (BITCOIN_ADDRESS.test(text.trim())) throw new Error('This is a single address. Bitcoin wallets use a new address for every payment, so WealthView needs the public key, which starts with xpub, ypub or zpub');
    throw new Error('This is neither a public key (xpub, ypub, zpub) nor an address that starts with 0x');
  }
  const type = PREFIXES[xpub.slice(0, 4)] ?? DESCRIPTORS.find(([pattern]) => pattern.test(text))?.[1];
  // Throws for a key that was cut off.
  parseExtendedKey(xpub, type ?? 'p2wpkh');
  if (type) return [bitcoin(xpub, type)];
  const paid = await paidType(ctx, xpub, ALL_TYPES);
  return (paid ? [paid] : ALL_TYPES).map((scriptType) => bitcoin(xpub, scriptType));
}

/** Throws when the key was paid under another address type than the chosen one: the wallet would show 0 without a word. */
export async function checkAddressType(ctx: SyncContext, xpub: string, chosen: ScriptType): Promise<void> {
  // The others name their type themselves.
  if (!xpub.startsWith('xpub')) return;
  const paid = await paidType(ctx, xpub, [chosen, ...ALL_TYPES.filter((type) => type !== chosen)]);
  if (paid && paid !== chosen) throw new Error(`This Bitcoin key is used with ${TYPES[paid]}, not ${TYPES[chosen]}. Choose that address type`);
}

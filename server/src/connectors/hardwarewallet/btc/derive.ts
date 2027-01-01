// Local address derivation from an extended public key (DESIGN.md 3.3): BIP44, BIP49, BIP84, BIP86.
import { HDKey } from '@scure/bip32';
import { p2pkh, p2sh, p2tr, p2wpkh } from '@scure/btc-signer';

export const SCRIPT_TYPES = ['p2wpkh', 'p2tr', 'p2sh-p2wpkh', 'p2pkh'] as const;
export type ScriptType = (typeof SCRIPT_TYPES)[number];

/** Version bytes of the public key prefixes (SLIP-132). */
const PUBLIC_VERSIONS: Record<string, number> = {
  xpub: 0x0488b21e,
  ypub: 0x049d7cb2,
  zpub: 0x04b24746,
};

/** ypub and zpub name their address type; xpub is used by BIP44 and BIP86 (and by some wallets for every type). */
const PREFIX_TYPES: Record<string, ScriptType[]> = {
  xpub: [...SCRIPT_TYPES],
  ypub: ['p2sh-p2wpkh'],
  zpub: ['p2wpkh'],
};

/** Parses an extended public key. Throws a readable error for anything else, including private keys. */
export function parseExtendedKey(key: string, scriptType: ScriptType): HDKey {
  const prefix = key.slice(0, 4);
  const version = PUBLIC_VERSIONS[prefix];
  if (version === undefined) throw new Error('Only xpub, ypub or zpub keys are accepted');
  if (!PREFIX_TYPES[prefix]!.includes(scriptType)) throw new Error(`A ${prefix} key doesn't match the address type ${scriptType}`);
  let hdkey: HDKey;
  try {
    // The private version is never used; it only has to differ from the public one.
    hdkey = HDKey.fromExtendedKey(key, { public: version, private: version + 1 });
  } catch {
    throw new Error('Invalid extended public key');
  }
  if (hdkey.privateKey) throw new Error('Private keys are never accepted');
  return hdkey;
}

/** Address of one derived key: chain 0 = receive, 1 = change. */
export function deriveAddress(account: HDKey, scriptType: ScriptType, chain: 0 | 1, index: number): string {
  const publicKey = account.deriveChild(chain).deriveChild(index).publicKey;
  if (!publicKey) throw new Error('Derivation failed');
  const address = {
    p2pkh: () => p2pkh(publicKey).address,
    'p2sh-p2wpkh': () => p2sh(p2wpkh(publicKey)).address,
    p2wpkh: () => p2wpkh(publicKey).address,
    // BIP86: key path only, x-only internal key, no script tree.
    p2tr: () => p2tr(publicKey.slice(1)).address,
  }[scriptType]();
  if (!address) throw new Error('Address encoding failed');
  return address;
}

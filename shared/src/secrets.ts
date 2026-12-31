// Seed phrases and private keys are never accepted, stored or sent anywhere (DESIGN.md 3.3, 4). The web form checks a text
// before it leaves the device, the server checks it again.

/** Shortest BIP39 phrase. */
const SEED_MIN_WORDS = 12;

/**
 * A single token that is a private key: extended (xprv, ...), raw hex, WIF, a Solana secret key (64 bytes in base58),
 * an XRP Ledger secret (family seed s...) or a Cardano signing key (bech32 ..._sk1 / ..._xsk1 / xprv1).
 */
function isPrivateKey(token: string): boolean {
  return (
    /^[xyzt]prv[1-9A-HJ-NP-Za-km-z]{100,}$/.test(token) ||
    /^(0x)?[0-9a-f]{64}$/i.test(token) ||
    /^[5KLc][1-9A-HJ-NP-Za-km-z]{50,51}$/.test(token) ||
    /^[1-9A-HJ-NP-Za-km-z]{85,90}$/.test(token) ||
    /^s[1-9A-HJ-NP-Za-km-z]{27,30}$/.test(token) ||
    /^([a-z0-9_]*_x?sk|xprv)1[02-9ac-hj-np-z]{50,}$/i.test(token)
  );
}

/** A Solana keypair file as text: 64 numbers in brackets. */
const KEYPAIR_ARRAY = /\[\s*(\d{1,3}\s*,\s*){63}\d{1,3}\s*\]/;

/**
 * True for a private key, also inside a longer text such as 'Private key: "..."' or 'PRIVATE_KEY=0x...': every run of
 * letters and digits is checked.
 */
export function hasPrivateKey(value: string): boolean {
  const text = value.normalize('NFKD');
  // "_" and "-" stay inside a token, so an API key such as "proapi_<hex>" is not mistaken for a private key.
  return KEYPAIR_ARRAY.test(text) || text.split(/[^\p{L}\p{N}_-]+/u).some(isPrivateKey);
}

/**
 * True for a seed phrase, also inside a longer text: 12 or more words of letters (any BIP39 language, incl. combining
 * marks) in a row, separated by any space (Japanese uses U+3000; \s misses U+0085) or commas. Numbering and punctuation
 * around a word ("1.", "(2)", "3:word", quotes, a final period) are ignored, and a heading such as "Recovery phrase:"
 * does not hide it.
 */
export function hasSeedPhrase(value: string): boolean {
  let run = 0;
  for (const part of value.normalize('NFKD').split(/[\s\u0085,:=]+/u)) {
    const word = part.toLowerCase().replace(/^[^\p{L}\p{M}]+|[^\p{L}\p{M}]+$/gu, '');
    if (!word) continue;
    run = /^[\p{L}\p{M}]+$/u.test(word) ? run + 1 : 0;
    if (run >= SEED_MIN_WORDS) return true;
  }
  return false;
}

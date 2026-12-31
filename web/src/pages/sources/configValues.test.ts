import { describe, expect, it } from 'vitest';
import { mockResponse } from '../../api/mock/index';
import { configChanged, dangerousText, initialValues, PRIVATE_KEY_ERROR, SEED_PHRASE_ERROR, splitValues, validateValues } from './configValues';

const fields = (kind: string) => mockResponse('connectors').connectors.find((item) => item.kind === kind)!.configFields;
const kraken = fields('kraken');
const onekey = fields('onekey');

/** Official BIP84 test vector (DESIGN.md WP4). */
const ZPUB = 'zpub6rFR7y4Q2AijBEqTUquhVz398htDFrtymD9xYYfG1m4wAcvPhXNfE3EfH1r1ADqtfSdVCToUG868RvUUkgDKf31mGDtKsAYz2oz2AGutZYs';
const ADDRESS = '0x8ba1f109551bd432803012645ac136ddd64dba72';
const SEED = 'abandon ability able about above absent absorb abstract absurd abuse access accident';

const wallet = (xpub: string) => ({ btcWallets: [{ label: '', xpub, scriptType: 'p2wpkh' }], evmAddresses: [] });

describe('source form values', () => {
  it('never prefills secret fields, even when the config holds a value of that name', () => {
    expect(initialValues(kraken, { apiKey: 'leaked', apiSecret: 'leaked' })).toEqual({ apiKey: '', apiSecret: '', futuresKey: '', futuresSecret: '' });
  });

  it('prefills config lists and preselects required selects for new items', () => {
    const values = initialValues(onekey, mockResponse('sources').sources.find((source) => source.kind === 'onekey')!.config);
    expect(values.btcWallets).toEqual([{ label: 'Savings', xpub: ZPUB, scriptType: 'p2wpkh' }]);
    expect(initialValues(onekey[0]!.itemFields!)).toEqual({ label: '', xpub: '', scriptType: 'p2wpkh' });
  });

  it('requires secrets on create and keeps stored ones when left empty', () => {
    expect(validateValues(kraken, { apiKey: '', apiSecret: '' }, false)).toEqual({ apiKey: 'Required.', apiSecret: 'Required.' });
    expect(validateValues(kraken, { apiKey: '', apiSecret: '' }, true)).toEqual({});
  });

  it('accepts a valid zpub and EVM address and rejects wrong formats', () => {
    expect(validateValues(onekey, { ...wallet(ZPUB), evmAddresses: [{ label: '', address: ADDRESS, chains: ['1'] }] }, false)).toEqual({});
    expect(validateValues(onekey, wallet('zpub123'), false)).toEqual({ 'btcWallets.0.xpub': 'Not a valid extended public key.' });
    expect(validateValues(onekey, { btcWallets: [], evmAddresses: [{ label: '', address: '0x123', chains: [] }] }, false)).toEqual({
      'evmAddresses.0.address': 'Not a valid address.',
      'evmAddresses.0.chains': 'Pick at least one.',
    });
  });

  it('rejects recovery phrases everywhere, also in secret fields and names', () => {
    expect(validateValues(onekey, wallet(SEED), false)['btcWallets.0.xpub']).toBe(SEED_PHRASE_ERROR);
    expect(validateValues(onekey, wallet(`  ${SEED.toUpperCase()}\n`), false)['btcWallets.0.xpub']).toBe(SEED_PHRASE_ERROR);
    expect(validateValues(onekey, { btcWallets: [{ label: SEED, xpub: ZPUB, scriptType: 'p2wpkh' }] }, false)['btcWallets.0.label']).toBe(SEED_PHRASE_ERROR);
    expect(validateValues(kraken, { apiKey: SEED, apiSecret: 'x' }, false).apiKey).toBe(SEED_PHRASE_ERROR);
    // 24 words too.
    const long = `${SEED} ${SEED}`;
    expect(validateValues(onekey, wallet(long), false)['btcWallets.0.xpub']).toBe(SEED_PHRASE_ERROR);
  });

  it('catches recovery phrases in other languages, with commas or numbering', () => {
    const name = (text: string) => dangerousText(text, false);
    const spanish = 'ábaco abdomen abeja abierto abogado abono aborto abrazo abrir abuelo abuso acabar';
    const japanese = Array.from({ length: 12 }, () => '\u3042\u3044\u3053\u304f').join(' ');
    expect(name(spanish)).toBe(SEED_PHRASE_ERROR);
    expect(name(japanese)).toBe(SEED_PHRASE_ERROR);
    expect(name(SEED.split(' ').join(', '))).toBe(SEED_PHRASE_ERROR);
    expect(name(SEED.split(' ').map((word, index) => `${index + 1}. ${word}`).join(' '))).toBe(SEED_PHRASE_ERROR);
    expect(name(SEED.split(' ').map((word, index) => `${index + 1}) ${word}`).join('\n'))).toBe(SEED_PHRASE_ERROR);
    // Decomposed letters (a + combining accent) are caught too.
    expect(name(spanish.normalize('NFD'))).toBe(SEED_PHRASE_ERROR);
    // Ordinary names stay allowed.
    expect(name('Savings wallet 2')).toBeNull();
    expect(name('OneKey Classic 1S')).toBeNull();
  });

  it('rejects private keys in public fields', () => {
    const xprv = `xprv${ZPUB.slice(4)}`;
    expect(validateValues(onekey, wallet(xprv), false)['btcWallets.0.xpub']).toBe(PRIVATE_KEY_ERROR);
    const hexKey = `0x${'ab'.repeat(32)}`;
    expect(validateValues(onekey, { btcWallets: [], evmAddresses: [{ label: '', address: hexKey, chains: ['1'] }] }, false)['evmAddresses.0.address']).toBe(PRIVATE_KEY_ERROR);
    // Secret fields hold keys by design.
    expect(validateValues(kraken, { apiKey: 'a'.repeat(64), apiSecret: 'b' }, false)).toEqual({});
  });

  // Made up: right length and alphabet, no real key or account behind them.
  const base58 = (length: number) => '3vQB7B6MrGQZaxCuFg4oh'.repeat(5).slice(0, length);
  const bech32 = (prefix: string, length: number) => `${prefix}1${'qpzry9x8gf2tvdw0s3jn54khce6mua7l'.repeat(4).slice(0, length)}`;

  it('stops the private keys of every chain before they are sent, also inside a text', () => {
    const keys = {
      'Solana secret key': base58(88),
      'Solana keypair file': `[${Array.from({ length: 64 }, (_, index) => (index * 7) % 256).join(', ')}]`,
      'XRP family seed': `s${base58(28)}`,
      'Cardano signing key': bech32('addr_xsk', 160),
      'Cardano root key': bech32('xprv', 160),
    };
    for (const [name, key] of Object.entries(keys)) {
      expect(dangerousText(key, false), name).toBe(PRIVATE_KEY_ERROR);
      expect(dangerousText(`Private key: "${key}"`, false), name).toBe(PRIVATE_KEY_ERROR);
      // Cardano's keys may be written in capitals (bech32).
      if (name.startsWith('Cardano')) expect(dangerousText(key.toUpperCase(), false), name).toBe(PRIVATE_KEY_ERROR);
      // Secret fields (exchange keys) hold keys by design.
      expect(dangerousText(key, true), name).toBeNull();
    }
    const errors = validateValues(onekey, { btcWallets: [], evmAddresses: [{ label: '', address: keys['Solana secret key'], chains: ['1'] }] }, false);
    expect(errors['evmAddresses.0.address']).toBe(PRIVATE_KEY_ERROR);
  });

  it('stops a private key in the key field of a block explorer, but takes its API keys', () => {
    const keyField = onekey.find((field) => field.secret)!.key;
    const check = (value: string) => validateValues(onekey, { btcWallets: [], evmAddresses: [], [keyField]: value }, false)[keyField];
    expect(check('ab'.repeat(32))).toBe(PRIVATE_KEY_ERROR);
    expect(check(`0x${'ab'.repeat(32)}`)).toBe(PRIVATE_KEY_ERROR);
    expect(check('MADEUP7KEY2WITH9THIRTYFOUR4LETTERS')).toBeUndefined();
    expect(check(`proapi_${'ab'.repeat(32)}`)).toBeUndefined();
  });

  it('does not take public addresses for private keys', () => {
    // The third starts like an extended private key by chance.
    for (const address of [base58(44), `s${base58(31)}`, `Aprv${base58(40)}`, `r${base58(33)}`, bech32('addr', 98), bech32('stake', 53), `1${base58(47)}`]) {
      expect(dangerousText(address, false), address).toBeNull();
    }
  });

  it('splits config and secrets, trims, and leaves empty secrets out', () => {
    expect(splitValues(kraken, { apiKey: ' key ', apiSecret: '' })).toEqual({ config: {}, secrets: { apiKey: 'key' } });
    expect(splitValues(onekey, { btcWallets: [{ label: ' ', xpub: ` ${ZPUB} `, scriptType: 'p2wpkh' }], evmAddresses: [] })).toEqual({
      config: { btcWallets: [{ xpub: ZPUB, scriptType: 'p2wpkh' }], evmAddresses: [] },
      secrets: {},
    });
  });

  it('notices config changes but not untouched forms', () => {
    const stored = mockResponse('sources').sources.find((source) => source.kind === 'onekey')!.config;
    const values = initialValues(onekey, stored);
    expect(configChanged(onekey, values, stored)).toBe(false);
    expect(configChanged(onekey, { ...values, evmAddresses: [] }, stored)).toBe(true);
  });
});

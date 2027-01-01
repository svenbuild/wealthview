import type { EntryPage } from '@wealthview/shared';
import { describe, expect, it } from 'vitest';
import { asXpub, fakeContext, FakeEsplora, FakeExplorer, ME, txRow, ZPUB } from './__fixtures__/fakes';
import { connectors } from '../index';
import { collect } from '../testing';
import { ONEKEY } from './brands';
import { deriveAddress, parseExtendedKey, type ScriptType } from './btc/derive';
import { parseConfig } from './config';
import { createHardwareWalletConnector, onekeyConnector, type WalletCheckpoint } from './index';
import { looksSecret } from './secrets';

const JAPANESE_SEED = 'あいこくしん　あいさつ　あいだ　あおぞら　あかちゃん　あきる　あけがた　あける　あこがれる　あさい　あさひ　あしあと';
const SEED = 'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';
const BTC_ID = `btc:p2wpkh:${ZPUB}`;
const ETH_ID = `evm:1:${ME}`;
/** First receive address of ZPUB; it gets one tx in setup(). */
const BTC_ADDRESS = 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu';

const btcWallet = { label: 'Savings', xpub: ZPUB, scriptType: 'p2wpkh' };
const evmAddress = { label: 'Main', address: ME, chains: ['1'] };

describe('OneKey config', () => {
  it('rejects seed phrases and private keys anywhere in the config', () => {
    expect(looksSecret(SEED)).toBe(true);
    expect(looksSecret(`  ${SEED.toUpperCase().replaceAll(' ', '\n')} `)).toBe(true);
    expect(looksSecret('xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi')).toBe(true);
    expect(looksSecret('0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318')).toBe(true);
    expect(looksSecret('5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ')).toBe(true);
    expect(looksSecret(ZPUB)).toBe(false);
    expect(looksSecret(ME)).toBe(false);
    expect(looksSecret('My savings wallet')).toBe(false);
    expect(looksSecret('Wallet 2, cold storage')).toBe(false);
    // Other BIP39 languages, e.g. Japanese with ideographic spaces.
    expect(looksSecret(JAPANESE_SEED)).toBe(true);
    expect(looksSecret(SEED.replaceAll(' ', '\u0085'))).toBe(true);
    expect(looksSecret(`\u0085${SEED}\u0085`)).toBe(true);

    for (const config of [
      { btcWallets: [{ ...btcWallet, xpub: SEED }] },
      { btcWallets: [{ ...btcWallet, label: SEED }] },
      { evmAddresses: [{ ...evmAddress, address: '0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318' }] },
      { notes: SEED },
      { btcWallets: [{ ...btcWallet, label: SEED.split(' ').map((word, index) => `${index + 1}. ${word}`).join(' ') }] },
      { evmAddresses: [{ ...evmAddress, label: SEED.replaceAll(' ', ', ') }] },
      { btcWallets: [{ ...btcWallet, label: `Recovery phrase: ${SEED.split(' ').map((word, index) => `${index + 1}.${word}`).join(' ')}` }] },
      { btcWallets: [{ ...btcWallet, label: SEED.split(' ').map((word, index) => `(${index + 1}) ${word}`).join(' ') }] },
      { btcWallets: [{ ...btcWallet, label: SEED.split(' ').map((word, index) => `${index + 1}:${word}`).join(' ') }] },
      { evmAddresses: [{ ...evmAddress, label: `"${SEED}."` }] },
      { btcWallets: [{ ...btcWallet, label: 'Private key: "0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318"' }] },
      { evmAddresses: [{ ...evmAddress, label: 'old wallet (WIF 5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ)' }] },
      { evmAddresses: [{ ...evmAddress, label: 'pk:0x4c0883a69102937d6231471b5dbb6204fe5129617082792ae468d01a3f362318' }] },
      { evmAddresses: [{ ...evmAddress, label: 'wif=5HueCGU8rMjxEXxiPuD5BDku4MkFqeZyd4dZ1jvhTVqvbTLvyTJ' }] },
      { btcWallets: [{ ...btcWallet, label: `Recovery phrase:${SEED}` }] },
      { btcWallets: [{ ...btcWallet, label: '\u0085xprv9s21ZrQH143K3QTDL4LXw2F7HEK3wJUD2nW2nRk4stbPy6cq3jPPqjiChkVvvNKmPGJxWUtg6LnF5kejMRNNU3TGtRBeJgk33yuGBxrMPHi' }] },
    ]) {
      expect(() => parseConfig(config)).toThrow('seed phrase or private key');
    }
  });

  it('rejects invalid wallets, unknown chains and duplicates', () => {
    expect(() => parseConfig({ btcWallets: [{ ...btcWallet, scriptType: 'p2pkh' }] })).toThrow('Bitcoin wallet 1: A zpub key doesn\'t match');
    expect(() => parseConfig({ btcWallets: [{ ...btcWallet, scriptType: 'p2wsh' }] })).toThrow('unknown address type');
    expect(() => parseConfig({ btcWallets: [{ ...btcWallet, xpub: `${ZPUB.slice(0, -1)}t` }] })).toThrow('Invalid extended public key');
    expect(() => parseConfig({ evmAddresses: [{ ...evmAddress, address: '0x1234' }] })).toThrow('not a valid address');
    expect(() => parseConfig({ evmAddresses: [{ ...evmAddress, chains: [] }] })).toThrow('at least one chain');
    expect(() => parseConfig({ evmAddresses: [{ ...evmAddress, chains: ['56'] }] })).toThrow('Chain 56 is not supported');
    expect(() => parseConfig({ btcWallets: [btcWallet, { ...btcWallet, label: 'Again' }] })).toThrow('entered twice');
    expect(() => parseConfig({ btcWallets: 'zpub' })).toThrow('btcWallets must be a list');
    // The same key written as xpub is the same wallet.
    const xpub = asXpub(ZPUB, 0x04b24746);
    expect(xpub.startsWith('xpub')).toBe(true);
    expect(() => parseConfig({ btcWallets: [btcWallet, { label: 'Same', xpub, scriptType: 'p2wpkh' }] })).toThrow('entered twice');
    expect(parseConfig({ btcWallets: [btcWallet, { label: 'Taproot', xpub, scriptType: 'p2tr' }] }).btc).toHaveLength(2);
    // The same address in two entries with different chains is fine; the same chain twice in one entry counts once.
    expect(parseConfig({ evmAddresses: [{ ...evmAddress, chains: ['1', '1', '42161'] }] }).evm.map((account) => account.id)).toEqual([
      ETH_ID,
      `evm:42161:${ME}`,
    ]);
  });

  it('describes its form: lists for wallets and addresses, write-only API keys', () => {
    const fields = onekeyConnector.configFields;
    expect(fields.map((field) => [field.key, field.type, field.secret ?? false])).toEqual([
      ['btcWallets', 'list', false],
      ['evmAddresses', 'list', false],
      ['etherscanApiKey', 'text', true],
      ['blockscoutApiKey', 'text', true],
    ]);
    const chains = fields[1]!.itemFields!.find((field) => field.key === 'chains')!;
    expect(chains.options!.map((option) => option.value)).toEqual(['1', '42161', '137', '59144', '10', '8453', '100']);
    // Only Base is not in the free plan of its explorer.
    expect(chains.options!.filter((option) => option.label.includes('paid')).map((option) => option.label)).toEqual(['Base (paid key)']);
    expect(fields.at(-1)!.help).toBe('Free key, needed for the chains served by Blockscout: OP, Gnosis. Base needs a key from a paid Blockscout plan.');
    const xpub = new RegExp(fields[0]!.itemFields!.find((field) => field.key === 'xpub')!.pattern!);
    expect(xpub.test(ZPUB)).toBe(true);
    expect(xpub.test(SEED)).toBe(false);
  });
});

describe('OneKey connector', () => {
  function setup(config: Record<string, unknown>) {
    const esplora = new FakeEsplora(1000, [
      { txid: 'b1', height: 900, fee: 100, inputs: [{ address: 'bc1qexternal', value: 1000 }], outputs: [{ address: BTC_ADDRESS, value: 900 }] },
    ]);
    const explorer = new FakeExplorer();
    explorer.chain(1, { txlist: [txRow({ block: 100, hash: `0x${'01'.repeat(32)}`, from: `0x${'11'.repeat(20)}`, to: ME, value: '1000000000000000000' })] });
    return { explorer, ...fakeContext([esplora.handler, explorer.handler], config), connector: createHardwareWalletConnector(ONEKEY) };
  }

  it('test() checks the servers and warns about privacy', async () => {
    const { ctx, connector, calls } = setup({ btcWallets: [btcWallet], evmAddresses: [evmAddress] });
    const result = await connector.test(ctx);
    expect(result).toMatchObject({ ok: true, message: '2 accounts found' });
    expect(result.warnings?.[0]).toContain('public servers');
    expect(calls.map((url) => `${url.host}${url.pathname}:${url.searchParams.get('action') ?? ''}`)).toEqual([
      'mempool.space/api/blocks/tip/height:',
      'api.etherscan.io/v2/api:balance',
    ]);
  });

  it('test() reports a seed phrase, an empty config and a bad key without throwing', async () => {
    const seed = setup({ btcWallets: [{ ...btcWallet, xpub: SEED }] });
    expect(await seed.connector.test(seed.ctx)).toMatchObject({ ok: false, message: expect.stringContaining('seed phrase') });
    const empty = setup({});
    expect(await empty.connector.test(empty.ctx)).toEqual({ ok: false, message: 'Add at least one wallet or address' });
    const keyless = setup({ evmAddresses: [evmAddress] });
    keyless.ctx.secrets = { etherscanApiKey: '' };
    expect(await keyless.connector.test(keyless.ctx)).toEqual({ ok: false, message: 'Ethereum needs the Etherscan API key: free, at https://etherscan.io/apidashboard' });
    // A seed phrase pasted into an API key field never leaves the server.
    const pasted = setup({ evmAddresses: [evmAddress] });
    pasted.ctx.secrets = { etherscanApiKey: SEED };
    expect(await pasted.connector.test(pasted.ctx)).toMatchObject({ ok: false, message: expect.stringContaining('seed phrase') });
    expect(pasted.calls).toEqual([]);
    // Also in the key field of a provider no chosen chain uses (it would be stored).
    const unused = setup({ btcWallets: [btcWallet] });
    unused.ctx.secrets = { etherscanApiKey: JAPANESE_SEED };
    expect(await unused.connector.test(unused.ctx)).toMatchObject({ ok: false, message: expect.stringContaining('seed phrase') });
    expect(unused.calls).toEqual([]);
    // A key glued to its name, as in an env file, is caught before any request.
    const envLine = setup({ evmAddresses: [evmAddress] });
    envLine.ctx.secrets = { etherscanApiKey: 'PRIVATE_KEY=0X4C0883A69102937D6231471B5DBB6204FE5129617082792AE468D01A3F362318' };
    expect(await envLine.connector.test(envLine.ctx)).toMatchObject({ ok: false, message: expect.stringContaining('private key') });
    await expect(collect(envLine.connector, envLine.ctx)).rejects.toThrow('private key');
    expect(envLine.calls).toEqual([]);
    // A key with a provider prefix is a normal key, not a private key.
    expect(looksSecret(`proapi_${'ab'.repeat(32)}`)).toBe(false);
    // Numbered or comma-separated seeds: an API key never has spaces or commas.
    for (const pastedKey of [SEED.split(' ').map((word, index) => `${index + 1}. ${word}`).join(' '), SEED.replaceAll(' ', ', ')]) {
      const numbered = setup({ evmAddresses: [evmAddress] });
      numbered.ctx.secrets = { etherscanApiKey: pastedKey };
      expect(await numbered.connector.test(numbered.ctx)).toMatchObject({ ok: false, message: expect.stringContaining('seed phrase') });
      await expect(collect(numbered.connector, numbered.ctx)).rejects.toThrow('seed phrase');
      expect(numbered.calls).toEqual([]);
    }
  });

  it('test() checks every chosen chain, so a chain the plan does not cover fails early', async () => {
    const { ctx, connector, calls } = setup({ evmAddresses: [{ ...evmAddress, chains: ['1', '42161'] }] });
    expect(await connector.test(ctx)).toEqual({ ok: false, message: 'Arbitrum needs a paid Etherscan plan, and this API key has none. Use a paid key, or remove Arbitrum from this source.' });
    expect(calls.map((url) => url.searchParams.get('chainid'))).toEqual(['1', '42161']);
  });

  it('says before it is saved that a key is missing or wrong, but not when the service is away', async () => {
    const check = async (secrets: Record<string, string>, answer?: unknown) => {
      const { ctx, connector, explorer } = setup({ evmAddresses: [evmAddress], btcWallets: [btcWallet] });
      ctx.secrets = secrets;
      explorer.answerOverride = answer ?? null;
      return connector.checkSettings!(ctx).then(() => 'saved', (error: Error) => error.message);
    };
    const failed = (result: string) => ({ status: '0', message: 'NOTOK', result });
    expect(await check({})).toBe('Ethereum needs the Etherscan API key: free, at https://etherscan.io/apidashboard');
    expect(await check({ etherscanApiKey: 'INVENTED' }, failed('Invalid API Key (#err2)'))).toMatch(/^Etherscan doesn't recognize this API key/);
    expect(await check({ etherscanApiKey: 'INVENTED' })).toBe('saved');
    expect(await check({ etherscanApiKey: 'INVENTED' }, failed('Unexpected err, timeout occurred or server too busy. Please try again later'))).toBe('saved');
    // Of a service no chosen chain asks.
    expect(await check({ etherscanApiKey: 'INVENTED', blockscoutApiKey: SEED })).toMatch(/seed phrase/);
  });

  it('listAccounts refuses a seed phrase', async () => {
    const { ctx, connector } = setup({ evmAddresses: [{ ...evmAddress, label: SEED }] });
    await expect(connector.listAccounts(ctx)).rejects.toThrow('seed phrase');
  });

  it('syncs Bitcoin and EVM accounts in one window and drops removed accounts from the checkpoint', async () => {
    const both = setup({ btcWallets: [btcWallet], evmAddresses: [evmAddress] });
    const pages = await collect(both.connector, both.ctx);
    expect(pages.flatMap((page) => page.entries.map((entry) => [entry.accountExternalId, entry.kind, entry.amount]))).toEqual([
      [BTC_ID, 'deposit', '0.000009'],
      [ETH_ID, 'deposit', '1'],
    ]);
    expect(pages.map((page) => page.windowDone)).toEqual([false, false, true]);
    expect(new Set(pages.map((page) => page.window))).toEqual(new Set([{ from: '2009-01-03T18:15:05.000Z', to: '2026-11-21T06:00:00.000Z' }]));
    const checkpoint = pages.at(-1)!.checkpoint as WalletCheckpoint;
    expect(checkpoint).toEqual({ time: '2026-11-21T06:00:00.000Z', heights: { [BTC_ID]: 995, [ETH_ID]: 937 }, btc: { [BTC_ID]: { [BTC_ADDRESS]: 1 } } });
    expect(pages.at(-1)!.progress).toEqual({ done: 2, total: 2, label: 'accounts' });

    const evmOnly = setup({ evmAddresses: [evmAddress] });
    const next = await collect(evmOnly.connector, evmOnly.ctx, { checkpoint, window: null, cursor: null });
    expect(next.at(-1)!.checkpoint).toEqual({ time: '2026-11-21T06:00:00.000Z', heights: { [ETH_ID]: 937 }, btc: {} });
  });

  it('a malformed checkpoint means a full backfill', async () => {
    const { ctx, connector } = setup({ evmAddresses: [evmAddress] });
    const pages = await collect(connector, ctx, { checkpoint: { heights: { [ETH_ID]: 'x' } }, window: null, cursor: null });
    expect(pages.flatMap((page) => page.entries)).toHaveLength(1);
  });

  it('keeps the checkpoint heights of accounts the interrupted window has not reached', async () => {
    const { ctx, connector } = setup({ btcWallets: [btcWallet], evmAddresses: [evmAddress] });
    const window = { from: '2026-11-20T00:00:00.000Z', to: '2026-11-21T00:00:00.000Z' };
    const btc = { [BTC_ID]: { [BTC_ADDRESS]: 1 } };
    const pages = await collect(connector, ctx, { checkpoint: { time: window.from, heights: { [BTC_ID]: 995, [ETH_ID]: 937 }, btc }, window, cursor: null });
    // Bitcoin: the address's tx count is unchanged, nothing to read; EVM only re-reads its last day (the same entry again).
    expect(pages.flatMap((page) => page.entries.map((entry) => entry.accountExternalId))).toEqual([ETH_ID]);
    expect(pages.at(-1)!.checkpoint).toEqual({ time: window.to, heights: { [BTC_ID]: 995, [ETH_ID]: 937 }, btc });

    // Resuming after the EVM account's last page: it continues after the last block read, nothing is read twice.
    const again = setup({ btcWallets: [btcWallet], evmAddresses: [evmAddress] });
    const resumed = await collect(again.connector, again.ctx, { checkpoint: null, window, cursor: pages.at(-2)!.cursor });
    expect(resumed.flatMap((page) => page.entries)).toEqual([]);
    expect(resumed.at(-1)!.cursor).toEqual({ heights: { [BTC_ID]: 995, [ETH_ID]: 937 }, scanned: { [BTC_ID]: 995, [ETH_ID]: 937 }, btc });
  });

  it('stops with an abort error and never sends windowDone after an abort', async () => {
    for (const config of [{ btcWallets: [btcWallet], evmAddresses: [evmAddress] }, { btcWallets: [btcWallet] }]) {
      const controller = new AbortController();
      const { ctx, connector } = setup(config);
      ctx.signal = controller.signal;
      const seen: EntryPage[] = [];
      await expect(async () => {
        for await (const page of connector.fetchEntries!(ctx, { checkpoint: null, window: null, cursor: null })) {
          seen.push(page);
          controller.abort();
        }
      }).rejects.toThrow(/abort/i);
      expect(seen).toHaveLength(1);
      expect(seen[0]!.windowDone).toBe(false);
    }
  });
});

describe('OneKey keys', () => {
  it('reads every Bitcoin account type: the key written as xpub gives the official test vector addresses', () => {
    // Mnemonic "abandon ... about", account 0: BIP84 and BIP86 vectors from their BIP documents; BIP49 and BIP44 the
    // common mainnet vectors of the same mnemonic (BIP49 itself has only a testnet vector, BIP44 none).
    const vectors: [string, number, ScriptType, string][] = [
      [ZPUB, 0x04b24746, 'p2wpkh', 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu'],
      [
        'xpub6BgBgsespWvERF3LHQu6CnqdvfEvtMcQjYrcRzx53QJjSxarj2afYWcLteoGVky7D3UKDP9QyrLprQ3VCECoY49yfdDEHGCtMMj92pReUsQ',
        0x0488b21e,
        'p2tr',
        'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr',
      ],
      ['ypub6Ww3ibxVfGzLrAH1PNcjyAWenMTbbAosGNB6VvmSEgytSER9azLDWCxoJwW7Ke7icmizBMXrzBx9979FfaHxHcrArf3zbeJJJUZPf663zsP', 0x049d7cb2, 'p2sh-p2wpkh', '37VucYSaXLCAsxYyAPfbSi9eh4iEcbShgf'],
      ['xpub6BosfCnifzxcFwrSzQiqu2DBVTshkCXacvNsWGYJVVhhawA7d4R5WSWGFNbi8Aw6ZRc1brxMyWMzG3DSSSSoekkudhUd9yLb6qx39T9nMdj', 0x0488b21e, 'p2pkh', '1LqBGSKuX5yYUonjxT5qGfpUsXKYYWeabA'],
    ];
    for (const [key, version, scriptType, receive] of vectors) {
      const xpub = asXpub(key, version);
      expect(xpub.startsWith('xpub')).toBe(true);
      const [wallet] = parseConfig({ btcWallets: [{ label: 'Savings', xpub, scriptType }] }).btc;
      expect(deriveAddress(parseExtendedKey(wallet!.xpub, scriptType), scriptType, 0, 0)).toBe(receive);
    }
  });

  it('refuses a private key before a source is saved', () => {
    expect(() => onekeyConnector.checkConfig!({ evmAddresses: [{ ...evmAddress, address: `0x${'ab'.repeat(32)}` }] })).toThrow('seed phrase or private key');
  });
});

describe('OneKey compatibility with 1.0.9', () => {
  it('keeps its kind, form and account ids, and goes on from a checkpoint stored by 1.0.9 without sending anything again', async () => {
    expect([onekeyConnector.kind, onekeyConnector.displayName, connectors.onekey]).toEqual(['onekey', 'Hardware wallet', onekeyConnector]);
    expect(onekeyConnector.configFields[0]!.help).toBe('Extended public keys only. Never enter a seed phrase or private key.');
    expect(onekeyConnector.configFields[1]!.help).toBeUndefined();
    const config = { btcWallets: [btcWallet], evmAddresses: [evmAddress] };
    const esplora = new FakeEsplora(1000, [
      { txid: 'b1', height: 900, fee: 100, inputs: [{ address: 'bc1qexternal', value: 1000 }], outputs: [{ address: BTC_ADDRESS, value: 900 }] },
    ]);
    const explorer = new FakeExplorer();
    explorer.chain(1, { tip: 1000 });
    const { ctx } = fakeContext([esplora.handler, explorer.handler], config);
    expect((await onekeyConnector.listAccounts(ctx)).map((account) => [account.externalId, account.chain])).toEqual([
      [BTC_ID, 'btc'],
      [ETH_ID, 'evm:1'],
    ]);
    // Exactly the shape 1.0.9 stored.
    const stored = { time: '2026-11-20T06:00:00.000Z', heights: { [BTC_ID]: 990, [ETH_ID]: 930 }, btc: { [BTC_ID]: { [BTC_ADDRESS]: 1 } } };
    const pages = await collect(onekeyConnector, ctx, { checkpoint: stored, window: null, cursor: null });
    expect(pages.flatMap((page) => page.entries)).toEqual([]);
    expect(pages.at(-1)!.checkpoint).toEqual({ time: '2026-11-21T06:00:00.000Z', heights: { [BTC_ID]: 995, [ETH_ID]: 937 }, btc: stored.btc });
  });
});

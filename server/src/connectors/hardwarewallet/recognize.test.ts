import { describe, expect, it } from 'vitest';
import { asXpub, fakeContext, ME, ZPUB } from './__fixtures__/fakes';
import { deriveAddress, parseExtendedKey, type ScriptType } from './btc/derive';
import { onekeyConnector } from './index';

const XPUB = asXpub(ZPUB, 0x04b24746);
const stats = (count: number) => ({ chain_stats: { tx_count: count, funded_txo_sum: 0, spent_txo_sum: 0 }, mempool_stats: { tx_count: 0, funded_txo_sum: 0, spent_txo_sum: 0 } });

/** `paid`: the address type whose first address has a payment; null: the data service is away. */
async function found(text: string, paid?: ScriptType | null) {
  const used = paid && deriveAddress(parseExtendedKey(XPUB, paid), paid, 0, 0);
  const { ctx, calls } = fakeContext([(url) => (paid === null ? new Response('', { status: 503 }) : Response.json(stats(url.pathname.endsWith(`/${used}`) ? 3 : 0)))], {});
  return { result: await onekeyConnector.recognizeWallet!(ctx, text), calls };
}
const typesOf = (result: { config: Record<string, unknown> }[]) => result.map((item) => (item.config.btcWallets as { scriptType: string }[])[0]!.scriptType);

describe('what was pasted from a wallet', () => {
  it('is known by the key itself or by what the wallet writes around it, without asking anybody', async () => {
    for (const [text, type] of [[ZPUB, 'p2wpkh'], [`  ${ZPUB}\n`, 'p2wpkh'], [`tr([d34db33f/86'/0'/0']${XPUB}/<0;1>/*)`, 'p2tr'], [`{"xpub":"${XPUB}","path":"49'/0'/0'"}`, 'p2sh-p2wpkh']] as const) {
      const { result, calls } = await found(text);
      expect(typesOf(result)).toEqual([type]);
      expect(calls).toEqual([]);
    }
  });

  it('is the address type that was paid when the key does not say it', async () => {
    expect(typesOf((await found(XPUB, 'p2wpkh')).result)).toEqual(['p2wpkh']);
    expect(typesOf((await found(XPUB, 'p2pkh')).result)).toEqual(['p2pkh']);
  });

  it('is asked back when nothing was paid yet or the data service is away', async () => {
    expect((await found(XPUB)).result).toHaveLength(4);
    expect((await found(XPUB, null)).result).toHaveLength(4);
  });

  it('is refused under another address type than the paid one: it would show 0', async () => {
    const save = (paid: ScriptType | null, scriptType: ScriptType, stored?: Record<string, unknown>) => {
      const used = paid && deriveAddress(parseExtendedKey(XPUB, paid), paid, 0, 0);
      const { ctx, calls } = fakeContext([(url) => Response.json(stats(url.pathname.endsWith(`/${used}`) ? 1 : 0))], { btcWallets: [{ xpub: XPUB, scriptType }] }, { secrets: {} });
      return { saved: onekeyConnector.checkSettings!(ctx, stored), calls };
    };
    await expect(save('p2tr', 'p2wpkh').saved).rejects.toThrow('was paid as Taproot (addresses start with bc1p), not as Native SegWit');
    await expect(save('p2tr', 'p2tr').saved).resolves.toBeUndefined();
    // Nothing paid yet: nobody can say.
    await expect(save(null, 'p2wpkh').saved).resolves.toBeUndefined();
    // One that is stored already is not looked at again.
    const again = save('p2tr', 'p2wpkh', { btcWallets: [{ xpub: XPUB, scriptType: 'p2wpkh' }] });
    await expect(again.saved).resolves.toBeUndefined();
    expect(again.calls).toEqual([]);
  });

  it('is an address on several networks, with the keys they take', async () => {
    const [result] = (await found(`ethereum:${ME}@1`)).result;
    expect(result).toMatchObject({ needs: ['etherscanApiKey'], config: { evmAddresses: [{ address: ME, chains: ['1', '42161', '137', '59144'] }] }, more: { needs: ['etherscanApiKey', 'blockscoutApiKey'] } });
  });

  it('is refused with a reason: a secret, one single address, a key cut off', async () => {
    await expect(found('abandon ability able about above absent absorb abstract absurd abuse access accident')).rejects.toThrow(/seed phrase/);
    await expect(found('bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu')).rejects.toThrow(/one single address/);
    await expect(found(XPUB.slice(0, -3))).rejects.toThrow();
    await expect(found('hello')).rejects.toThrow(/neither/);
  });
});

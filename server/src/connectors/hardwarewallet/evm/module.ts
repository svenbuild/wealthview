// EVM chains as a chain module: one account per address and chain, read from Etherscan-style explorers.
import { text, type ChainModule } from '../chain';
import { createEvmSync, type EvmAccount } from './account';
import { chainById, EVM_CHAINS } from './chains';
import { createExplorer, EXPLORER_KEY_FIELDS } from './explorer';

export const evmModule: ChainModule<EvmAccount> = {
  key: 'evm',
  configKey: 'evmAddresses',
  keepsState: false,

  field(brand) {
    return {
      key: 'evmAddresses',
      label: 'EVM addresses',
      type: 'list',
      ...(brand.help.evm ? { help: brand.help.evm } : {}),
      itemFields: [
        { key: 'label', label: 'Name', type: 'text' },
        { key: 'address', label: 'Address', type: 'text', required: true, pattern: '^0x[0-9a-fA-F]{40}$' },
        {
          key: 'chains',
          label: 'Chains',
          type: 'multiselect',
          required: true,
          options: EVM_CHAINS.map((chain) => ({ value: String(chain.id), label: chain.paidPlan ? `${chain.name} (paid key)` : chain.name })),
        },
      ],
    };
  },

  keyFields() {
    return EXPLORER_KEY_FIELDS.map(({ provider, key, label }) => {
      const names = (paid: boolean) => EVM_CHAINS.filter((chain) => chain.provider === provider && !!chain.paidPlan === paid).map((chain) => chain.name).join(', ');
      return {
        key,
        label: `${label} API key`,
        type: 'text' as const,
        secret: true,
        noPrivateKey: true,
        help: `Free key, needed for the chains served by ${label}: ${names(false)}.${names(true) ? ` ${names(true)} needs a key from a paid ${label} plan.` : ''}`,
      };
    });
  },

  parse(items) {
    return items.flatMap((item, index): EvmAccount[] => {
      const address = text(item, 'address').toLowerCase();
      if (!/^0x[0-9a-f]{40}$/.test(address)) throw new Error(`EVM address ${index + 1}: not a valid address`);
      const chains = item.chains;
      if (!Array.isArray(chains) || chains.length === 0) throw new Error(`EVM address ${index + 1}: pick at least one chain`);
      const label = text(item, 'label') || `EVM ${index + 1}`;
      return [...new Set(chains.map(String))].map((chainId) => {
        const chain = chainById(Number(chainId));
        return { id: `evm:${chain.id}:${address}`, name: `${label} ${chain.name}`, address, chain };
      });
    });
  },

  chainOf: (account) => `evm:${account.chain.id}`,

  async test(ctx, accounts, sleep) {
    // One harmless read per chain checks the key and that the plan covers the chain (Base needs a paid one).
    const chains = new Set<number>();
    for (const account of accounts) {
      if (chains.has(account.chain.id)) continue;
      chains.add(account.chain.id);
      await createExplorer(ctx, account.chain, sleep).balance(account.address);
    }
  },

  createRun(ctx, _accounts, _start, options) {
    return createEvmSync(ctx, options.pageSize, options.sleep);
  },
};

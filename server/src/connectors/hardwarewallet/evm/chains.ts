// EVM chains the hardware wallet connector supports, with their explorer API and native coin (DESIGN.md 3.3).
import type { RawAsset } from '@wealthview/shared';

export type EvmProvider = 'etherscan' | 'blockscout';

export interface EvmChain {
  id: number;
  name: string;
  provider: EvmProvider;
  native: RawAsset;
  /** OP-stack chains charge an extra L1 data fee (receipt field l1Fee). */
  opStack: boolean;
  /** The provider's free plan does not cover this chain. */
  paidPlan?: boolean;
  /**
   * Confirmations before a block is final: at least 64 (DESIGN.md 2.6) and about 15 minutes, so the explorer has indexed
   * every row of the block before the checkpoint moves past it (64 blocks are only 16 s on Arbitrum).
   */
  minConfirmations: number;
  /** The wrapped native coin (WETH9-style: deposit mints, withdraw burns, no Transfer event); 18 decimals. */
  wrapped: WrappedNative;
}

interface WrappedNative {
  /** Lowercase contract address. */
  contract: string;
  symbol: string;
  name: string;
}

const wrappedEth = (contract: string): WrappedNative => ({ contract, symbol: 'WETH', name: 'Wrapped Ether' });
/** OP-stack predeploy of WETH, the same address on OP and Base. */
const OP_STACK_WETH = wrappedEth('0x4200000000000000000000000000000000000006');

/**
 * Blocks below the checkpoint that every sync reads again (about one day: 96 x 15 minutes). An explorer that indexed
 * a row late (e.g. an internal call) still delivers it; ids are stable, so the runner's upsert keeps one row each.
 */
export function rereadBlocks(chain: EvmChain): number {
  return chain.minConfirmations * 96;
}

const ETH: RawAsset = { id: 'ETH', symbol: 'ETH', name: 'Ethereum', kind: 'crypto', decimals: 18 };
const POL: RawAsset = { id: 'POL', symbol: 'POL', name: 'Polygon', kind: 'crypto', decimals: 18 };
const XDAI: RawAsset = { id: 'XDAI', symbol: 'xDAI', name: 'xDAI', kind: 'crypto', decimals: 18 };

// Etherscan V2 free plan covers Ethereum, Arbitrum, Polygon and Linea. OP and Gnosis go to the Blockscout
// universal API. Base needs a paid plan on both and Blockscout's own Base explorer blocks apps (checked
// 2026-12-25); it is offered via Blockscout for users with a paid key.
// BNB Chain has no free provider and is not offered.
export const EVM_CHAINS: EvmChain[] = [
  // Block times: Ethereum 12 s, Arbitrum 0.25 s, Polygon, Linea, OP and Base 2 s, Gnosis 5 s.
  { id: 1, name: 'Ethereum', provider: 'etherscan', native: ETH, opStack: false, minConfirmations: 64, wrapped: wrappedEth('0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2') },
  { id: 42161, name: 'Arbitrum', provider: 'etherscan', native: ETH, opStack: false, minConfirmations: 3600, wrapped: wrappedEth('0x82af49447d8a07e3bd95bd0d56f35241523fbab1') },
  {
    id: 137,
    name: 'Polygon',
    provider: 'etherscan',
    native: POL,
    opStack: false,
    minConfirmations: 450,
    wrapped: { contract: '0x0d500b1d8e8ef31e21c99d1db9a6444d3adf1270', symbol: 'WPOL', name: 'Wrapped POL' },
  },
  { id: 59144, name: 'Linea', provider: 'etherscan', native: ETH, opStack: false, minConfirmations: 450, wrapped: wrappedEth('0xe5d7c2a44ffddf6b295a15c148167daaaf5cf34f') },
  { id: 10, name: 'OP', provider: 'blockscout', native: ETH, opStack: true, minConfirmations: 450, wrapped: OP_STACK_WETH },
  { id: 8453, name: 'Base', provider: 'blockscout', native: ETH, opStack: true, paidPlan: true, minConfirmations: 450, wrapped: OP_STACK_WETH },
  {
    id: 100,
    name: 'Gnosis',
    provider: 'blockscout',
    native: XDAI,
    opStack: false,
    minConfirmations: 180,
    wrapped: { contract: '0xe91d153e0b41518a2ce8dd3d7944fa863463a97d', symbol: 'WXDAI', name: 'Wrapped XDAI' },
  },
];

export function chainById(id: number): EvmChain {
  const chain = EVM_CHAINS.find((item) => item.id === id);
  if (!chain) throw new Error(`Chain ${id} is not supported`);
  return chain;
}

interface KnownToken {
  id: string;
  name: string;
  decimals: number;
}

const USDC: KnownToken = { id: 'USDC', name: 'USD Coin', decimals: 6 };
const USDT: KnownToken = { id: 'USDT', name: 'Tether USD', decimals: 6 };
const DAI: KnownToken = { id: 'DAI', name: 'Dai', decimals: 18 };

/**
 * Known token contracts mapped to one shared asset id, with their fixed decimals (keys: chainId:lowercase contract).
 * Every other token gets the id EVM:<chainId>:<contract>.
 */
const KNOWN_TOKENS: Record<string, KnownToken> = {
  '1:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48': USDC,
  '42161:0xaf88d065e77c8cc2239327c5edb3a432268e5831': USDC,
  '137:0x3c499c542cef5e3811e1192ce70d8cc03d5c3359': USDC,
  '10:0x0b2c639c533813f4aa9d7837caf62653d097ff85': USDC,
  '8453:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913': USDC,
  '1:0xdac17f958d2ee523a2206206994597c13d831ec7': USDT,
  '42161:0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9': USDT,
  '1:0x6b175474e89094c44da98b954eedeac495271d0f': DAI,
};

export function knownToken(chainId: number, contract: string): KnownToken | undefined {
  return KNOWN_TOKENS[`${chainId}:${contract.toLowerCase()}`];
}

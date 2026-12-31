// Fetches the official logos of the listed coins from CoinGecko (the image each project publishes there) and writes
// them, scaled like the logos the server caches (server/src/logos: 64 and 128 px WebP), to
// assets/coins/official/<symbol>.<size>.webp. Run it by hand when a coin is added to OFFICIAL below
// (`npx tsx scripts/coin-logos.mjs`, or `npx tsx scripts/coin-logos.mjs SUI` for one), look at the result, then commit
// the files. Uses the public CoinGecko API without a key: one call every 15 seconds stays inside its limit.
// Run with tsx (it imports the server's TypeScript).
import { mkdirSync, writeFileSync } from 'node:fs';
import { LOGO_IMAGE_HOST, scaledLogos } from '../server/src/logos/index.ts';

/**
 * Symbol (file name) to CoinGecko id: well-known coins, and the native coins of the chains a wallet
 * can be on (their logo is the chain's mark). Keep in step with the table in assets/coins/README.md.
 */
const OFFICIAL = {
  AAVE: 'aave',
  ADA: 'cardano',
  ALGO: 'algorand',
  APT: 'aptos',
  ARB: 'arbitrum',
  ATOM: 'cosmos',
  AVAX: 'avalanche-2',
  BABY: 'babylon',
  BCH: 'bitcoin-cash',
  BNB: 'binancecoin',
  BTC: 'bitcoin',
  CRO: 'crypto-com-chain',
  DOGE: 'dogecoin',
  DOT: 'polkadot',
  ETC: 'ethereum-classic',
  ETH: 'ethereum',
  FET: 'fetch-ai',
  FIL: 'filecoin',
  GRT: 'the-graph',
  HBAR: 'hedera-hashgraph',
  ICP: 'internet-computer',
  INJ: 'injective-protocol',
  KAS: 'kaspa',
  LDO: 'lido-dao',
  LINK: 'chainlink',
  LTC: 'litecoin',
  NEAR: 'near',
  OP: 'optimism',
  PEPE: 'pepe',
  POL: 'polygon-ecosystem-token',
  RENDER: 'render-token',
  SHIB: 'shiba-inu',
  SOL: 'solana',
  SUI: 'sui',
  TAO: 'bittensor',
  TON: 'the-open-network',
  TRX: 'tron',
  UNI: 'uniswap',
  USDC: 'usd-coin',
  USDT: 'tether',
  VET: 'vechain',
  WOO: 'woo-network',
  XLM: 'stellar',
  XMR: 'monero',
  XRP: 'ripple',
  XTZ: 'tezos',
};

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_BYTES = 512 * 1024;
const outDir = new URL('../assets/coins/official/', import.meta.url);

const wanted = process.argv.slice(2).map((symbol) => symbol.toUpperCase());
const symbols = Object.keys(OFFICIAL).filter((symbol) => wanted.length === 0 || wanted.includes(symbol));
mkdirSync(outDir, { recursive: true });

for (const [index, symbol] of symbols.entries()) {
  if (index > 0) await new Promise((resolve) => setTimeout(resolve, 15_000));
  const id = OFFICIAL[symbol];
  const info = await fetch(`https://api.coingecko.com/api/v3/coins/${id}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false&sparkline=false`);
  if (!info.ok) {
    console.log(`${symbol}: CoinGecko answered ${info.status}, skipped`);
    continue;
  }
  const source = new URL((await info.json()).image.large);
  if (source.protocol !== 'https:' || source.hostname !== LOGO_IMAGE_HOST) throw new Error(`${symbol}: unexpected image address ${source}`);
  // No redirect: the image must come from the checked host.
  const image = await fetch(source, { redirect: 'error' });
  if (Number(image.headers.get('content-length') ?? 0) > MAX_BYTES) throw new Error(`${symbol}: image larger than ${MAX_BYTES} bytes`);
  const type = image.headers.get('content-type')?.split(';')[0];
  const bytes = Buffer.from(await image.arrayBuffer());
  if (!image.ok || !IMAGE_TYPES.has(type) || bytes.length > MAX_BYTES) throw new Error(`${symbol}: ${image.status} ${type} ${bytes.length} bytes`);
  for (const { size, webp } of await scaledLogos(bytes)) writeFileSync(new URL(`${symbol.toLowerCase()}.${size}.webp`, outDir), webp);
  console.log(`${symbol}: ${source.origin}${source.pathname}`);
}

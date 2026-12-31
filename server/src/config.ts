import type { askJson } from './ai/request';
import { isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import rootPackage from '../../package.json';
import { isIP } from 'node:net';
import { StartError } from './startError';

const SOURCE_URL = 'https://github.com/svenbuild/wealthview';

export interface Config {
  /** Version of the whole app (root package.json). */
  version: string;
  /** WV_DEMO=1: separate demo database, fake connectors, no latest-price refresh, fixed clock. */
  demo: boolean;
  /** This demo is shown inside a real WealthView (demo/look.ts). */
  demoLook?: boolean;
  host: string;
  port: number;
  /** Folder of the database, backups and releases (/data in the container). */
  dataDir: string;
  /** wealthview.db, or demo.db in demo mode. Never configurable on its own. */
  dbPath: string;
  /** Built web app (web/dist). */
  webDir: string;
  /** Docker secret file with the 32-byte master key (hex or base64). */
  masterKeyFile: string | null;
  /**
   * Docker secret file with the CoinGecko Demo API key (WV_COINGECKO_KEY_FILE), read by the price service.
   * null: no key (demo mode needs none; without a key it skips CoinGecko and reports the affected assets).
   */
  coingeckoKeyFile: string | null;
  /** Addresses or networks of the reverse proxy whose X-Forwarded-For is trusted, or false. */
  trustProxy: string | false;
  /** Optional self-hosted Esplora/mempool API, e.g. http://nas.local:3002/api. */
  esploraUrl: string | null;
  /** Folder with the bank's booking mails (WV_BANK_MAIL_DIR), written by another program. */
  bankMailDir: string | null;
  /** A mail server or an AI the user names may be on the own network (WV_ALLOW_PRIVATE_SERVERS). */
  allowPrivateServers: boolean;
  /** Tests only (SyncContext.deployment). */
  mailTest?: { timeoutMs?: number; ca?: string; resolveTxt?: (name: string) => Promise<string[][]> };
  /** Address of the app in the browser, e.g. https://wealth.example.com (WV_PUBLIC_URL): a bank sends the user back there. */
  publicUrl: string | null;
  /** The bookings of the account with this name (WV_FEED_ACCOUNT), for a service that has the key in WV_FEED_KEY_FILE. */
  feed: { account: string; keyFile: string } | null;
  /** File with the key of the plan feed (WV_PLAN_FEED_KEY_FILE): salary, fixed costs, taxes and goals for another service. */
  planFeedKeyFile: string | null;
  /** Where the source code of this app is (WV_SOURCE_URL): who changes the app gives the address of the changed one. */
  sourceUrl: string;
  /** Socket of an AI on this server that sorts shops by what the user writes (WV_AI_SOCKET); null: the one of the settings, if any. */
  aiSocket: string | null;
  /** Tests only: answers in place of an AI. */
  aiRequest?: typeof askJson;
  /** Hosts RateLimitedHttp may talk to over https. */
  allowedHosts: string[];
  /** Self-hosted hosts (WV_ESPLORA_URL, WV_EXTRA_HOSTS) that may also use plain http. */
  plainHttpHosts: string[];
  logLevel: string;
  /**
   * Crypto prices (and the USD rate they are converted with) are fetched from this day on, not only from the first
   * entry, so the price chart of an asset shows its market history before it was bought (PRICE_HISTORY_FROM). null:
   * from the first entry only (the price tests that pin the first-entry rules).
   */
  priceHistoryFrom: string | null;
  /** Current time. Fixed to the demo end in demo mode so demo numbers never drift. */
  now(): Date;
}

/** The demo clock stands still here: early on the day after the last complete demo day (2026-11-20). */
export const DEMO_NOW = '2026-11-21T06:00:00.000Z';

/**
 * No price source goes further back: Binance opened in July 2017; Kraken serves its 720 newest days, Revolut X began in
 * 2024, the CoinGecko Demo has 365 days. Fetched once (price coverage), later refreshes ask for the new days only.
 */
const PRICE_HISTORY_FROM = '2017-07-01';

/** External APIs named in DESIGN.md (sections 2.4, 3). Self-hosted explorers are added from the environment. */
export const DEFAULT_ALLOWED_HOSTS = [
  'api.kraken.com',
  'futures.kraken.com',
  'revx.revolut.com',
  'mempool.space',
  // Fallback Esplora host when mempool.space refuses (same API).
  'blockstream.info',
  'api.etherscan.io',
  'api.blockscout.com',
  'api.coingecko.com',
  // Coin logos (server/src/logos): the images CoinGecko serves.
  'coin-images.coingecko.com',
  'api.binance.com',
  'api.frankfurter.dev',
  // Bank accounts (Open Banking) and the daily prices of funds.
  'api.enablebanking.com',
  'query1.finance.yahoo.com',
  // ESTV Kursliste of a tax year (server/src/tax), fetched when the user asks for it.
  'www.ictax.admin.ch',
  // Newer versions of WealthView and the Android app (server/src/updates); can be switched off in the settings.
  'api.github.com',
  'github.com',
];

const defaultWebDir = fileURLToPath(new URL('../../web/dist', import.meta.url));

export function loadConfig(env: Record<string, string | undefined> = process.env): Config {
  const demo = env.WV_DEMO === '1';
  const dataDir = resolve(env.WV_DATA_DIR ?? '/data');
  const esploraUrl = env.WV_ESPLORA_URL || null;
  const extraHosts = (env.WV_EXTRA_HOSTS ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
  if (esploraUrl) extraHosts.push(address('WV_ESPLORA_URL', esploraUrl).host);
  const fixedNow = new Date(DEMO_NOW);
  return {
    version: rootPackage.version,
    demo,
    host: env.WV_HOST ?? '0.0.0.0',
    port: parsePort(env.WV_PORT),
    dataDir,
    dbPath: databasePath(dataDir, demo),
    webDir: env.WV_WEB_DIR ? resolveFrom(env.WV_WEB_DIR) : defaultWebDir,
    masterKeyFile: env.WV_MASTER_KEY_FILE || null,
    coingeckoKeyFile: env.WV_COINGECKO_KEY_FILE || null,
    trustProxy: trustedProxies(env.WV_TRUST_PROXY),
    esploraUrl,
    bankMailDir: env.WV_BANK_MAIL_DIR || null,
    allowPrivateServers: env.WV_ALLOW_PRIVATE_SERVERS === '1',
    publicUrl: env.WV_PUBLIC_URL ? address('WV_PUBLIC_URL', env.WV_PUBLIC_URL).origin : null,
    feed: env.WV_FEED_ACCOUNT && env.WV_FEED_KEY_FILE ? { account: env.WV_FEED_ACCOUNT, keyFile: env.WV_FEED_KEY_FILE } : null,
    planFeedKeyFile: env.WV_PLAN_FEED_KEY_FILE || null,
    sourceUrl: env.WV_SOURCE_URL ? address('WV_SOURCE_URL', env.WV_SOURCE_URL).href : SOURCE_URL,
    aiSocket: env.WV_AI_SOCKET || null,
    allowedHosts: [...DEFAULT_ALLOWED_HOSTS, ...extraHosts],
    plainHttpHosts: extraHosts,
    priceHistoryFrom: PRICE_HISTORY_FROM,
    logLevel: env.WV_LOG_LEVEL ?? 'info',
    now: demo ? () => new Date(fixedNow) : () => new Date(),
  };
}

function parsePort(value: string | undefined): number {
  if (value === undefined || value === '') return 8080;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new StartError(`WV_PORT must be a port number from 1 to 65535, got "${value}"`);
  return port;
}

/** A web address from the environment; without http(s):// it is not one. */
function address(name: string, value: string): URL {
  const url = URL.parse(value);
  if (!url || !/^https?:$/.test(url.protocol)) throw new StartError(`${name} is "${value}", but must be a full address with https:// or http:// in front`);
  return url;
}

/** Names proxy-addr knows for the addresses of this machine and of private networks. */
const PROXY_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal']);

/** Addresses, networks (172.18.0.0/16) or range names, separated by commas; checked here because Fastify's own error names no setting. */
function trustedProxies(value: string | undefined): string | false {
  const parts = (value ?? '').split(',').map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return false;
  for (const part of parts) {
    const [ip = '', bits, ...more] = part.split('/');
    const longest = isIP(ip) === 6 ? 128 : 32;
    const network = isIP(ip) !== 0 && more.length === 0 && (bits === undefined || (/^\d+$/.test(bits) && Number(bits) >= 1 && Number(bits) <= longest));
    if (!network && !PROXY_RANGES.has(part)) {
      throw new StartError(`WV_TRUST_PROXY must be the IP address or network of your reverse proxy (e.g. 172.18.0.5 or 172.18.0.0/16), got "${part}"`);
    }
  }
  return parts.join(',');
}

export function databasePath(dataDir: string, demo: boolean): string {
  return join(dataDir, demo ? 'demo.db' : 'wealthview.db');
}

function resolveFrom(path: string): string {
  return isAbsolute(path) ? path : resolve(path);
}

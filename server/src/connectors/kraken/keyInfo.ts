// Checks of the API key from `GetApiKeyInfo` (DESIGN.md 3.1, 4: read-only enforcement).

/** Raw `GetApiKeyInfo` result. The docs show snake_case in the schema and camelCase in the example, so both are read. */
export type ApiKeyInfo = Record<string, unknown>;

/** Permissions a read-only key may have. Anything else (trading, deposit, withdraw, earn, export) rejects the key. */
const ALLOWED_PERMISSIONS = new Set(['query-funds', 'query-ledger', 'query-closed-trades', 'query-open-trades']);
/** Required by DESIGN.md 3.1: balances, ledger entries, closed trades. */
const REQUIRED_PERMISSIONS = ['query-funds', 'query-ledger', 'query-closed-trades'];

/** The rights as Kraken names them where a key is made (docs.kraken.com, GetApiKeyInfo, 2026-12-31). */
const NAMES: Record<string, string> = {
  'query-funds': 'Funds "Query"',
  'add-funds': 'Funds "Deposit"',
  'withdraw-funds': 'Funds "Withdraw"',
  'earn-funds': 'Funds "Earn"',
  'query-open-trades': 'Orders and trades "Query open orders & trades"',
  'query-closed-trades': 'Orders and trades "Query closed orders & trades"',
  'modify-trades': 'Orders and trades "Create & modify orders"',
  'close-trades': 'Orders and trades "Cancel & close orders"',
  'query-ledger': 'Data "Query ledger entries"',
  'export-data': 'Data "Export data"',
  'create-ws-token': 'WebSocket interface',
  'add-withdraw-address': '"Add withdrawal addresses"',
  'update-withdraw-address': '"Update withdrawal addresses"',
};
const namesOf = (permissions: string[]) => permissions.map((permission) => NAMES[permission] ?? permission).join(', ');

export interface KeyCheck {
  /** Reasons to refuse the key; empty = usable. */
  problems: string[];
  warnings: string[];
  /** True when query_from or query_to cut off history (accounts keep backfill_complete = 0). */
  restricted: boolean;
  /** Earliest time the key may query (ISO), null if not set. */
  queryFrom: string | null;
  /** Latest time the key may query (ISO), null if not set. */
  queryTo: string | null;
}

function field(info: ApiKeyInfo, snake: string, camel: string): unknown {
  return info[snake] ?? info[camel];
}

/** Unix seconds of a timestamp field; 0 or missing = not set. */
function seconds(info: ApiKeyInfo, snake: string, camel: string): number {
  const value = Number(field(info, snake, camel) ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function day(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 10);
}

export function checkKeyInfo(info: ApiKeyInfo, now: Date): KeyCheck {
  const problems: string[] = [];
  const warnings: string[] = [];
  const permissions = Array.isArray(info.permissions) ? info.permissions.map(String) : [];

  const forbidden = permissions.filter((permission) => !ALLOWED_PERMISSIONS.has(permission));
  if (forbidden.length > 0) problems.push(`it is not read-only. Remove these permissions in Kraken: ${namesOf(forbidden)}`);
  const missing = REQUIRED_PERMISSIONS.filter((permission) => !permissions.includes(permission));
  if (missing.length > 0) problems.push(`a permission is missing. Add it in Kraken: ${namesOf(missing)}`);

  const validUntil = seconds(info, 'valid_until', 'validUntil');
  if (validUntil > 0 && validUntil * 1000 <= now.getTime()) problems.push(`it expired on ${day(validUntil)}. Create a new one`);
  else if (validUntil > 0) warnings.push(`Key expires on ${day(validUntil)}`);

  const queryFrom = seconds(info, 'query_from', 'queryFrom');
  const queryTo = seconds(info, 'query_to', 'queryTo');
  if (queryFrom > 0) warnings.push(`Key only sees history from ${day(queryFrom)}; older entries are missing`);
  if (queryTo > 0) warnings.push(`Key only sees history until ${day(queryTo)}; newer entries are missing`);

  const allowlist = field(info, 'ip_allowlist', 'ipAllowlist');
  if (!Array.isArray(allowlist) || allowlist.length === 0) warnings.push('Key has no IP allowlist; restricting it to the server IP is recommended');

  return {
    problems,
    warnings,
    restricted: queryFrom > 0 || queryTo > 0,
    queryFrom: queryFrom > 0 ? new Date(queryFrom * 1000).toISOString() : null,
    queryTo: queryTo > 0 ? new Date(queryTo * 1000).toISOString() : null,
  };
}

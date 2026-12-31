const REDACTED = '[redacted]';

/** Query parameters that carry keys (Etherscan, Blockscout, CoinGecko). */
const SECRET_QUERY_KEYS = /^(apikey|api_key|key|token|x_cg_demo_api_key)$/i;

/** Replaces secret query values in a URL so it can be logged. */
export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of [...parsed.searchParams.keys()]) {
      if (SECRET_QUERY_KEYS.test(key)) parsed.searchParams.set(key, REDACTED);
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

/** Replaces every known secret value and every secret URL query value in a text. */
export function redact(text: string, secrets: Iterable<string> = []): string {
  let result = text;
  for (const secret of secrets) {
    if (secret.length >= 4) result = result.split(secret).join(REDACTED);
  }
  return result.replace(/https?:\/\/[^\s"'<>]+/g, (url) => redactUrl(url));
}

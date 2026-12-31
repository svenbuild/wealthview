// What a wallet source refuses (the patterns are in shared/src/secrets.ts, the web form checks the same).
import { hasPrivateKey, hasSeedPhrase } from '@wealthview/shared';

export const SECRET_REJECTED =
  'A field (labels included) looks like a seed phrase or private key. Never enter these; only xpubs and addresses are needed.';

/** True for anything that looks like a seed phrase or a private key (never accepted, never stored). */
export const looksSecret = (value: string): boolean => hasPrivateKey(value) || hasSeedPhrase(value);

/** API keys are single tokens: a value with spaces or commas (e.g. a numbered seed phrase) is refused, like any secret. */
export function unsafeApiKey(key: string): boolean {
  return looksSecret(key) || /[\s\u0085,]/u.test(key.trim());
}

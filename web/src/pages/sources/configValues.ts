// Values of a source form generated from a connector's configFields: start values, checks, and the split into
// config (stored as plain JSON) and secrets (encrypted by the server, never sent back).
import { hasPrivateKey, hasSeedPhrase, type ConfigField } from '@wealthview/shared';

export type FormValues = Record<string, unknown>;
/** Error text per field path ("btcWallets.0.xpub"). */
export type FieldErrors = Record<string, string>;

/**
 * 12 to 24 words of letters in any language: a BIP39 recovery phrase. Separators may be spaces, commas or line breaks,
 * and a pasted list may be numbered ("1. abandon 2. ability ...").
 */
const SEED_PHRASE = /^([\p{L}\p{M}]+[\s,]+){11,23}[\p{L}\p{M}]+$/u;
const NUMBERING = /(^|[\s,])\d{1,2}[.):]?(?=\s)/g;
/**
 * Extended private keys of any kind (xprv, uprv, ...), also cut off ones, but longer than any address (at most 48
 * characters); the complete ones and all others: hasPrivateKey.
 */
const EXTENDED_KEY = /^[a-z]prv[1-9A-HJ-NP-Za-km-z]{45,}$/i;

export const SEED_PHRASE_ERROR = 'This looks like a recovery phrase. Never enter it anywhere. WealthView only needs public keys and addresses.';
export const PRIVATE_KEY_ERROR = 'This looks like a private key. Enter the public key (xpub, ypub, zpub) or the address instead.';

/** Rejects recovery phrases in every text field and private keys in every field that cannot hold one by design. */
export function dangerousText(text: string, secret: boolean): string | null {
  // NFC joins decomposed letters (e.g. a + combining accent) into one, so every spelling is caught.
  const value = text.normalize('NFC').trim();
  if (SEED_PHRASE.test(value) || SEED_PHRASE.test(value.replace(NUMBERING, ' ').trim())) return SEED_PHRASE_ERROR;
  if (secret) return null;
  if (EXTENDED_KEY.test(value) || hasPrivateKey(value)) return PRIVATE_KEY_ERROR;
  return hasSeedPhrase(value) ? SEED_PHRASE_ERROR : null;
}

const asText = (value: unknown) => (typeof value === 'string' || typeof value === 'number' ? String(value) : '');
const asList = (value: unknown): FormValues[] => (Array.isArray(value) ? value.filter((item): item is FormValues => typeof item === 'object' && item !== null) : []);
const asChoices = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : []);

/** Form values from a stored config. Secret fields always start empty (never prefilled). */
export function initialValues(fields: ConfigField[], config: Record<string, unknown> = {}): FormValues {
  const values: FormValues = {};
  for (const field of fields) {
    const stored = field.secret ? undefined : config[field.key];
    if (field.type === 'list') values[field.key] = asList(stored).map((item) => initialValues(field.itemFields ?? [], item));
    else if (field.type === 'multiselect') values[field.key] = asChoices(stored);
    else if (field.type === 'checkbox') values[field.key] = stored === true;
    else if (field.type === 'select') values[field.key] = asText(stored) || (field.required ? (field.options?.[0]?.value ?? '') : '');
    else values[field.key] = asText(stored);
  }
  return values;
}

/**
 * Checks every field. `keepSecrets`: a secret is already stored, so an empty secret field keeps it.
 * Returns an empty object when everything is fine.
 */
export function validateValues(fields: ConfigField[], values: FormValues, keepSecrets: boolean, prefix = ''): FieldErrors {
  const errors: FieldErrors = {};
  for (const field of fields) {
    const path = prefix + field.key;
    const value = values[field.key];
    if (field.type === 'list') {
      const items = asList(value);
      if (field.required && items.length === 0) errors[path] = 'Add at least one.';
      items.forEach((item, index) => Object.assign(errors, validateValues(field.itemFields ?? [], item, keepSecrets, `${path}.${index}.`)));
      continue;
    }
    if (field.type === 'checkbox') continue;
    if (field.type === 'multiselect') {
      if (field.required && asChoices(value).length === 0) errors[path] = 'Pick at least one.';
      continue;
    }
    const text = asText(value).trim();
    if (text === '') {
      if (field.required && !(field.secret && keepSecrets)) errors[path] = 'Required.';
      continue;
    }
    const danger = field.type === 'text' || field.type === 'textarea' ? dangerousText(text, field.secret === true && !field.noPrivateKey) : null;
    if (danger) errors[path] = danger;
    else if (field.type === 'number' && !Number.isFinite(Number(text))) errors[path] = 'Enter a number.';
    else if (field.pattern && !new RegExp(field.pattern).test(text)) errors[path] = `Not a valid ${field.label.toLowerCase()}.`;
  }
  return errors;
}

/** Config without empty optional values, list items cleaned the same way. */
function cleanConfig(fields: ConfigField[], values: FormValues): Record<string, unknown> {
  const config: Record<string, unknown> = {};
  for (const field of fields) {
    if (field.secret) continue;
    const value = values[field.key];
    if (field.type === 'list') config[field.key] = asList(value).map((item) => cleanConfig(field.itemFields ?? [], item));
    else if (field.type === 'multiselect') config[field.key] = asChoices(value);
    else if (field.type === 'checkbox') config[field.key] = value === true;
    else {
      const text = asText(value).trim();
      if (text !== '') config[field.key] = field.type === 'number' ? Number(text) : text;
    }
  }
  return config;
}

/** Splits checked form values into the request parts. Empty secret fields are left out (they keep the stored value). */
export function splitValues(fields: ConfigField[], values: FormValues): { config: Record<string, unknown>; secrets: Record<string, string> } {
  const secrets: Record<string, string> = {};
  for (const field of fields) {
    const text = field.secret ? asText(values[field.key]).trim() : '';
    if (text !== '') secrets[field.key] = text;
  }
  return { config: cleanConfig(fields, values), secrets };
}

/** True when the form changes the stored config (a change restarts the full history sync of the source). */
export function configChanged(fields: ConfigField[], values: FormValues, stored: Record<string, unknown>): boolean {
  return JSON.stringify(cleanConfig(fields, values)) !== JSON.stringify(cleanConfig(fields, initialValues(fields, stored)));
}

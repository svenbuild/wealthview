// Revolut X request signing (DESIGN.md 3.2): Ed25519 over timestamp + METHOD + path + query (without its "?"), base64.
import { createPrivateKey, sign, type KeyObject } from 'node:crypto';

/** Header names of a signed request. */
export const API_KEY_HEADER = 'X-Revx-API-Key';
export const TIMESTAMP_HEADER = 'X-Revx-Timestamp';
export const SIGNATURE_HEADER = 'X-Revx-Signature';

interface SignInput {
  /** Unix milliseconds. */
  timestamp: number;
  method: string;
  /** Path from "/api" on, e.g. "/api/1.0/transactions". */
  path: string;
  /** URL-encoded query without "?", empty when there is none. */
  query: string;
}

/** The exact message that is signed. */
export function signingMessage(input: SignInput): string {
  return `${input.timestamp}${input.method.toUpperCase()}${input.path}${input.query}`;
}

/** Parses the PEM private key once. Throws a readable error for anything that is not an Ed25519 key. */
export function loadPrivateKey(pem: string): KeyObject {
  let key: KeyObject;
  try {
    key = createPrivateKey(pem.trim());
  } catch {
    throw new Error('Revolut X private key is not a valid PEM key');
  }
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('Revolut X private key must be an Ed25519 key');
  return key;
}

/** Base64 Ed25519 signature of the signing message. */
export function signRequest(key: KeyObject, input: SignInput): string {
  return sign(null, Buffer.from(signingMessage(input)), key).toString('base64');
}

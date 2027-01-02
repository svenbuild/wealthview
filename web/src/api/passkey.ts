// Passkeys in the browser (DESIGN.md 4): the device checks the fingerprint, the face or its code and signs for the server.
import { isHomeHost } from '@wealthview/shared';
import { apiRequest } from './client';

interface Json {
  id: string;
  response: Record<string, string>;
}

/** This browser can, at this address: https or localhost, and a name, not a number. Not the Android app. */
export function canUsePasskeys(): boolean {
  return typeof PublicKeyCredential === 'function' && 'parseCreationOptionsFromJSON' in PublicKeyCredential && !/^[\d.]+$|:/.test(window.location.hostname);
}

/** Why not, in a word for Settings. */
export const passkeyProblem = (): string =>
  window.isSecureContext && !/^[\d.]+$|:/.test(window.location.hostname)
    ? 'This browser can\'t use passkeys.'
    : isHomeHost(window.location.hostname)
      ? 'Passkeys need an https address with a name, such as https://wealth.example.com.'
      : 'Passkeys need https.';

/** The user closed the question of the browser, or it ran out: nothing to report. */
export const wasCancelled = (error: unknown) => error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError');

const answerOf = (credential: Credential | null): Json => (credential as PublicKeyCredential).toJSON() as unknown as Json;

/** Asks for the password's proof, then the device. False: cancelled. */
export async function addPasskey(password: string): Promise<boolean> {
  const { options } = await apiRequest('startPasskey', { body: { password } });
  let made: Json;
  try {
    made = answerOf(await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) }));
  } catch (error) {
    if (wasCancelled(error)) return false;
    if (error instanceof DOMException && error.name === 'InvalidStateError') throw new Error('This device already has a passkey for WealthView.', { cause: error });
    throw new Error('This device could not create a passkey.', { cause: error });
  }
  const { clientDataJSON, authenticatorData, publicKey } = made.response as { clientDataJSON: string; authenticatorData: string; publicKey: string };
  await apiRequest('addPasskey', { body: { id: made.id, clientDataJSON, authenticatorData, publicKey } });
  return true;
}

/** False: cancelled. */
export async function logInWithPasskey(): Promise<boolean> {
  const { options } = await apiRequest('passkeyLoginStart', { body: {} });
  let signed: Json;
  try {
    signed = answerOf(await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) }));
  } catch (error) {
    if (wasCancelled(error)) return false;
    throw error;
  }
  const { clientDataJSON, authenticatorData, signature } = signed.response as { clientDataJSON: string; authenticatorData: string; signature: string };
  await apiRequest('passkeyLogin', { body: { id: signed.id, clientDataJSON, authenticatorData, signature } });
  return true;
}

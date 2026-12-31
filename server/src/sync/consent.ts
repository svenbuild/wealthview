// Banks the user has to allow for a limited time (Connector.consent).
import type { ConsentFlow } from '@wealthview/shared';
import type { SourceRow } from '../db/repo/sources';
import type { MasterKey } from '../secrets/index';
import { sourceSecrets } from './runner';

/** Names of the stored secrets; none when they cannot be read. */
export function storedSecretNames(source: SourceRow, masterKey: MasterKey | null): string[] {
  try {
    return Object.entries(sourceSecrets(source, masterKey)).filter(([, value]) => value !== '').map(([name]) => name);
  } catch {
    return [];
  }
}

/** Until when the user allowed the access; null: not allowed, or the stored secrets cannot be read. */
export function consentEnd(consent: ConsentFlow, source: SourceRow, masterKey: MasterKey | null): string | null {
  try {
    return consent.validUntil(sourceSecrets(source, masterKey));
  } catch {
    return null;
  }
}

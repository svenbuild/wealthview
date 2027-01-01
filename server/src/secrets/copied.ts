// The master key WealthView made on its first start lies beside the database and in no backup. The app reminds the user of
// a copy until told that there is one.
import type { Warning } from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { getSetting } from '../db/repo/settings';
import { holdsEncryptedSecrets } from './index';

export const KEY_COPIED_SETTING = 'master_key_copied';

/** null: there is no key of WealthView's own to copy. */
export function ownMasterKey(db: Db, { masterKeyFile, demo }: Config): { copied: boolean } | null {
  return masterKeyFile || demo ? null : { copied: getSetting(db, KEY_COPIED_SETTING) !== null };
}

/** Only once something is encrypted: before that the key opens nothing. */
export function masterKeyWarning(db: Db, config: Config): Warning[] {
  if (ownMasterKey(db, config)?.copied !== false || !holdsEncryptedSecrets(db)) return [];
  return [{ kind: 'master_key', message: 'Your stored keys can only be decrypted with this server\'s master key, and backups don\'t include it. Save a copy.', ref: null }];
}

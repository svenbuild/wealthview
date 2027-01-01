// `wv new-master-key`: the way back to a working app when the master key is lost for good.
import { existsSync, renameSync } from 'node:fs';
import { disableTwoFactorFromCli } from '../auth/twoFactor';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { StartError } from '../startError';
import { deleteSetting } from '../db/repo/settings';
import { KEY_COPIED_SETTING } from './copied';
import { generatedMasterKeyPath, generateMasterKey, loadMasterKey, loadOrCreateMasterKey } from './index';
import { describeUnreadable, unreadableWith } from './unreadable';

/**
 * Makes a new key next to the database, unless the one there works. Nothing encrypted is deleted, so the old key opens
 * it again should it turn up; only two-factor login is switched off, since no code of the app could be checked any more.
 * Returns what to tell the user.
 */
export function replaceMasterKey(db: Db, config: Config): string {
  if (config.masterKeyFile) {
    throw new StartError(`The master key comes from ${config.masterKeyFile} (WV_MASTER_KEY_FILE). Put a new one into that file yourself: wv generate-master-key prints one.`);
  }
  const path = generatedMasterKeyPath(config.dataDir);
  let kept = '';
  if (existsSync(path)) {
    if (opensEverything(db, path)) throw new StartError(`The master key ${path} exists and decrypts everything. Nothing was changed.`);
    const old = `${path}.old-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    renameSync(path, old);
    kept = `The key that didn't match was kept as ${old}.\n`;
  }
  const lost = describeUnreadable(unreadableWith(db, generateMasterKey(), 'all'));
  loadOrCreateMasterKey(path, () => true);
  deleteSetting(db, KEY_COPIED_SETTING);
  const twoFactorOff = disableTwoFactorFromCli(db);
  return `${kept}New master key: ${path}. Copy it to a safe place now, then start WealthView again.
All transactions and numbers are still there.${lost.length > 0 ? `\nCan no longer be decrypted, please enter or add again:\n${lost.map((line) => `  ${line}`).join('\n')}` : ''}${twoFactorOff ? '\nTwo-factor login was turned off. Set it up again in Settings.' : ''}`;
}

function opensEverything(db: Db, path: string): boolean {
  try {
    return describeUnreadable(unreadableWith(db, loadMasterKey(path), 'all')).length === 0;
  } catch {
    return false;
  }
}

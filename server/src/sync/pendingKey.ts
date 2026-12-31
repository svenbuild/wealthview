// Key pairs the server makes for a source that does not exist yet (Connector.keyPair): the user registers the public part
// at the provider, which can take a day. It stays the same until a source uses it; the private part is stored sealed.
import type { Connector, KeyPair, SourceKind } from '@wealthview/shared';
import type { Db } from '../db/db';
import { deleteSetting, getSetting, setSetting } from '../db/repo/settings';
import { openSecrets, sealSecrets, type MasterKey } from '../secrets/index';

const nameOf = (kind: SourceKind) => `pending_key:${kind}`;
const making = new Map<string, Promise<KeyPair>>();

function stored(db: Db, masterKey: MasterKey, kind: SourceKind): KeyPair | null {
  const sealed = getSetting(db, nameOf(kind));
  if (sealed === null) return null;
  try {
    return openSecrets(masterKey, nameOf(kind), Buffer.from(sealed, 'utf8')) as unknown as KeyPair;
  } catch {
    // Sealed with another master key: a new pair takes its place.
    return null;
  }
}

/** The pair waiting for a source of this kind, made at the first question. */
export async function pendingKey(db: Db, masterKey: MasterKey, kind: SourceKind, connector: Connector): Promise<KeyPair> {
  const known = stored(db, masterKey, kind);
  if (known) return known;
  // Two questions at once get the same one.
  const running = making.get(kind);
  if (running) return running;
  const made = connector.keyPair!.make().then((pair) => {
    setSetting(db, nameOf(kind), sealSecrets(masterKey, nameOf(kind), { ...pair }).toString('utf8'));
    return pair;
  });
  making.set(kind, made);
  return made.finally(() => making.delete(kind));
}

/** A source has it now. */
export const forgetPendingKey = (db: Db, kind: SourceKind): void => deleteSetting(db, nameOf(kind));

// Restore entry point, bundled as server/dist/restore.js (server/build.mjs); the same as `wv restore`. The server must be stopped:
//   docker compose run --rm --no-deps wealthview node server/dist/restore.js /data/backups/<file>
import { loadConfig } from '../config';
import { failCommand } from '../startError';
import { restoreCommand } from './commands';

process.umask(0o077);
try {
  await restoreCommand(loadConfig(), process.argv[2]);
} catch (error) {
  failCommand(error);
}

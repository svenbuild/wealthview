// Backup entry point, bundled as server/dist/backup.js (server/build.mjs); the same as `wv backup`:
//   docker compose exec -T wealthview node server/dist/backup.js
import { loadConfig } from '../config';
import { failCommand } from '../startError';
import { backupCommand } from './commands';

process.umask(0o077);
try {
  backupCommand(loadConfig());
} catch (error) {
  failCommand(error);
}

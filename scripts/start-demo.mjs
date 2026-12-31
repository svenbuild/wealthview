// `npm run demo`: starts the built server in demo mode on ./data/demo.db at http://localhost:8080 (password "demo").
import { fileURLToPath } from 'node:url';

process.env.WV_DEMO = '1';
process.env.WV_DATA_DIR ??= fileURLToPath(new URL('../data', import.meta.url));
process.env.WV_HOST ??= '127.0.0.1';
await import('../server/dist/main.js');

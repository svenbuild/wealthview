// Bundles the server into dist/: main.js, cli.js and the backup tools backup.js and restore.js. npm
// dependencies stay external; those that are only devDependencies (mail) are bundled, so only what is used of them ships; the shared workspace is bundled. Migrations are copied next to the bundle (db.ts finds
// them via import.meta.url). `node build.mjs <folder>` builds into another folder, which must be new or empty (a test).
import { build } from 'esbuild';
import { cpSync, existsSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const outdir = resolve(process.argv[2] ?? resolve(here, 'dist'));
const pkg = JSON.parse(readFileSync(resolve(here, 'package.json'), 'utf8'));
const external = Object.keys(pkg.dependencies).filter((name) => !name.startsWith('@wealthview/'));

// Only the server's own dist folder is ever deleted; another folder is never emptied.
if (!process.argv[2]) rmSync(outdir, { recursive: true, force: true });
else if (existsSync(outdir) && readdirSync(outdir).length > 0) throw new Error(`${outdir} is not empty`);
await build({
  absWorkingDir: here,
  entryPoints: { main: 'src/main.ts', cli: 'src/cli.ts', backup: 'src/backup/backupCli.ts', restore: 'src/backup/restoreCli.ts' },
  outdir,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  sourcemap: true,
  // Bundled packages in the older module form ask for Node's own modules with require.
  banner: { js: "import { createRequire as __createRequire } from 'node:module';const require = __createRequire(import.meta.url);" },
  external,
  logLevel: 'warning',
});
cpSync(resolve(here, 'src/db/migrations'), resolve(outdir, 'migrations'), { recursive: true });
console.log(`server built to ${outdir}`);

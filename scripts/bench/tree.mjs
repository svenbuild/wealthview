// Bundles a script of this folder with the server code of one source tree, so the same benchmark runs on two versions.
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import { cpSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../..', import.meta.url));
export const outDir = join(ROOT, 'artifacts', 'bench');

/** Writes `<outFile>` from `<script>` with "@tree/..." and the shared package taken from `tree`. Built like the release. */
export async function bundle(script, tree, outFile) {
  const { dependencies } = JSON.parse(readFileSync(join(tree, 'server/package.json'), 'utf8'));
  const external = Object.keys(dependencies).filter((name) => !name.startsWith('@wealthview/'));
  await build({
    entryPoints: [script],
    outfile: outFile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external,
    // As in server/build.mjs.
    banner: { js: "import { createRequire as __createRequire } from 'node:module';const require = __createRequire(import.meta.url);" },
    alias: { '@tree': resolve(tree), '@wealthview/shared': join(resolve(tree), 'shared/src/index.ts') },
    logLevel: 'warning',
  });
  cpSync(join(tree, 'server/src/db/migrations'), join(outFile, '../migrations'), { recursive: true });
}

/** Runs a bundled script in its own process and gives the JSON of its last line. */
export function run(script, params) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, ['--expose-gc', script, ...params], { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true });
    let text = '';
    child.stdout.on('data', (chunk) => (text += chunk));
    child.once('close', (code) => (code === 0 ? done(JSON.parse(text.trim().split('\n').pop())) : fail(new Error(`${script} ended with code ${code}`))));
  });
}

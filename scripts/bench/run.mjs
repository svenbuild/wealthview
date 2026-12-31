// `npm run bench -- [before=<folder>] [depot=small] [scenario ...]`: how long the server needs with a large (or a small)
// made-up portfolio (depot.mjs), measured through its real routes, without network. With `before=` the same benchmark
// also runs on the source tree of an older version (e.g. `git archive v1.0.24 | tar -x -C ../old`), turn by turn with
// this one, so other work on the PC hits both. Prints the median and p95 of every sample; the raw samples go to
// artifacts/bench/.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { bundle, outDir, ROOT, run } from './tree.mjs';

const SCENARIOS = ['pages', 'visit', 'others', 'cold', 'edit', 'hide', 'recompute', 'sync', 'yearOfSyncs', 'backup', 'remove', 'kursliste', 'start'];
/** Child processes per version and scenario, and the rounds each measures after its warm-up rounds. */
const TURNS = Number(process.env.BENCH_TURNS ?? 4);
const REPEATS = Number(process.env.BENCH_REPEATS ?? 4);
const WARMUPS = Number(process.env.BENCH_WARMUPS ?? 2);

const args = process.argv.slice(2);
const option = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const before = option('before');
/** Which made-up portfolio (depot.mjs): large or small. */
const size = option('depot') ?? 'large';
const chosen = args.filter((arg) => !arg.includes('='));
const trees = { ...(before ? { before: resolve(before) } : {}), after: ROOT };

const workDir = mkdtempSync(join(tmpdir(), 'wealthview-bench-'));

const quantile = (values, share) => [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.ceil(values.length * share) - 1)];
const median = (values) => {
  const sorted = [...values].sort((a, b) => a - b);
  const half = sorted.length >> 1;
  return sorted.length % 2 ? sorted[half] : (sorted[half - 1] + sorted[half]) / 2;
};

try {
  const scripts = {};
  for (const [name, tree] of Object.entries(trees)) {
    scripts[name] = join(outDir, name, 'worker.mjs');
    await bundle(join(ROOT, 'scripts/bench/worker.mjs'), tree, scripts[name]);
  }
  const databases = {};
  for (const name of Object.keys(trees)) {
    databases[name] = join(workDir, `${name}.db`);
    const { facts } = await run(scripts[name], ['prepare', databases[name], join(workDir, 'work.db'), '0', '0', size]);
    console.log(name, facts);
  }
  const results = {};
  for (const scenario of chosen.length > 0 ? chosen : SCENARIOS) {
    // A start is one sample per process.
    for (let turn = 0; turn < (scenario === 'start' ? TURNS * REPEATS : TURNS); turn++) {
      const order = turn % 2 ? Object.keys(trees).reverse() : Object.keys(trees);
      for (const name of order) {
        const { samples, facts } = await run(scripts[name], [scenario, databases[name], join(workDir, 'work.db'), String(REPEATS), String(WARMUPS), size]);
        for (const [label, values] of Object.entries(samples)) (((results[`${scenario}: ${label}`] ??= {})[name]) ??= []).push(...values);
        ((results[`${scenario}: most memory at a time (MB)`] ??= {})[name] ??= []).push(facts.peakMb);
        ((results[`${scenario}: held between requests (MB)`] ??= {})[name] ??= []).push(facts.heapMb);
      }
    }
  }
  console.log(`${'sample (ms)'.padEnd(46)}${Object.keys(trees).map((name) => `${name} med`.padStart(12) + 'p95'.padStart(9)).join('')}${before ? 'less'.padStart(9) : ''}`);
  for (const [label, byTree] of Object.entries(results)) {
    const cells = Object.keys(trees).map((name) => median(byTree[name]).toFixed(1).padStart(12) + quantile(byTree[name], 0.95).toFixed(1).padStart(9));
    const less = before ? `${((1 - median(byTree.after) / median(byTree.before)) * 100).toFixed(0)} %`.padStart(9) : '';
    console.log(label.padEnd(46) + cells.join('') + less);
  }
  const git = (...params) => execFileSync('git', params, { cwd: ROOT, encoding: 'utf8', windowsHide: true }).trim();
  const version = `${git('rev-parse', 'HEAD')}${git('status', '--porcelain', '--', 'server', 'shared') ? ' with uncommitted changes' : ''}`;
  console.log(`after: ${version}; p95 is the largest value below 20 samples`);
  writeFileSync(join(outDir, `results-${size}-${chosen.join('-') || 'all'}.json`), JSON.stringify({ size, version, trees, TURNS, REPEATS, WARMUPS, results }, null, 1));
} finally {
  rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

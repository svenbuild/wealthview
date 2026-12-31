// `npm run compare -- before=<folder> [portfolios=60] [first=1]`: checks that this version gives the same numbers as
// an older one (a source tree, e.g. from `git archive`). Both go through the same made-up portfolios and changes
// (answers.mjs); every answer of every page and every stored engine row must be the same to the last digit.
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bundle, outDir, ROOT, run } from './tree.mjs';

const options = Object.fromEntries(process.argv.slice(2).map((arg) => arg.split('=')));
if (!options.before) throw new Error('before=<folder of the older version> is missing');
const total = Number(options.portfolios ?? 60);
const first = Number(options.first ?? 1);
/** Child processes per version at a time. */
const PARALLEL = Number(options.parallel ?? 3);

const trees = { before: resolve(options.before), after: ROOT };

const answers = (name, from, count, dump) => run(join(outDir, name, 'answers.mjs'), [String(from), String(count), ...(dump ? [dump] : [])]);

for (const [name, tree] of Object.entries(trees)) await bundle(join(ROOT, 'scripts/bench/answers.mjs'), tree, join(outDir, name, 'answers.mjs'));

const CHUNK = 4;
const chunks = Array.from({ length: Math.ceil(total / CHUNK) }, (_, index) => ({ from: first + index * CHUNK, count: Math.min(CHUNK, total - index * CHUNK) }));
let compared = 0;
let different = 0;
await Promise.all(
  Array.from({ length: PARALLEL }, async () => {
    for (let chunk = chunks.shift(); chunk; chunk = chunks.shift()) {
      const [before, after] = await Promise.all(Object.keys(trees).map((name) => answers(name, chunk.from, chunk.count)));
      compared += before.length;
      const longer = Math.max(before.length, after.length);
      const at = Array.from({ length: longer }, (_, index) => index).find((index) => before[index] !== after[index]) ?? -1;
      if (at < 0) continue;
      different++;
      const seed = Number((before[at] ?? after[at]).split(' ')[0]);
      console.log(`different: before "${before[at]}", after "${after[at]}"`);
      if (different > 1) continue;
      // The first difference in full.
      const files = Object.keys(trees).map((name) => join(outDir, `${name}-${seed}.txt`));
      await Promise.all(Object.keys(trees).map((name, index) => answers(name, seed, 1, files[index])));
      const [old, now] = files.map((file) => readFileSync(file, 'utf8').split('\n'));
      const row = old.findIndex((line, index) => line !== now[index]);
      let column = 0;
      while (old[row][column] === now[row]?.[column]) column++;
      console.log(`${old[row - 1]?.slice(0, 200)}\n  before ...${old[row].slice(Math.max(0, column - 120), column + 120)}\n  after  ...${now[row]?.slice(Math.max(0, column - 120), column + 120)}`);
    }
  }),
);
console.log(`${total} portfolios, ${compared} answers and tables compared, ${different === 0 ? 'all the same' : `${different} of the groups differ`}`);
process.exitCode = different === 0 ? 0 : 1;

// The packages that are part of the running app (server, web, Android shell), with their licenses: writes THIRD-PARTY.md.
// Stops when one has a license that has not been looked at. "--check": only compares (CI).
// "--audit": reads what `npm audit --json` says and fails on a serious weakness in one of them. `npm audit --omit=dev` would
// not see the bundled ones.
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
/** All of them may be part of a program under the AGPL 3.0. */
const KNOWN = new Set(['MIT', 'MIT-0', 'ISC', 'LGPL-3.0', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0', 'CC0-1.0', 'Unlicense', 'MPL-2.0', 'LGPL-3.0-or-later', 'EUPL-1.1+']);
/** Bundled into the server although they are development packages (server/build.mjs). */
const BUNDLED = ['imapflow', 'mailauth', 'postal-mime'];

const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')).packages;
/** The entry of a package as `from` finds it: its own node_modules first, then those above. */
function find(from, name) {
  for (let at = from; ; at = at.includes('/node_modules/') ? at.slice(0, at.lastIndexOf('/node_modules/')) : '') {
    const path = `${at ? `${at}/` : ''}node_modules/${name}`;
    if (lock[path]) return path;
    if (at === '') return null;
  }
}
const seen = new Set();
function add(path) {
  const item = lock[path];
  if (!item || seen.has(path)) return;
  if (item.link) return add(item.resolved);
  seen.add(path);
  for (const name of Object.keys({ ...item.dependencies, ...item.optionalDependencies, ...item.peerDependencies })) {
    const next = find(path, name);
    // Optional peers that nobody installed are not there.
    if (next && !(item.peerDependenciesMeta?.[name]?.optional && lock[next].dev)) add(next);
  }
}
for (const workspace of ['shared', 'server', 'web']) add(workspace);
for (const name of BUNDLED) add(find('server', name));

if (process.argv.includes('--audit')) {
  const { vulnerabilities } = JSON.parse(readFileSync(0, 'utf8'));
  if (!vulnerabilities) throw new Error('npm audit gave no answer');
  const serious = Object.values(vulnerabilities).filter(({ severity, nodes }) => ['high', 'critical'].includes(severity) && nodes.some((path) => seen.has(path)));
  for (const { name, severity } of serious) console.error(`${name}: ${severity} (npm audit)`);
  process.exit(serious.length > 0 ? 1 : 0);
}

const rows = [...seen]
  .filter((path) => path.includes('node_modules/'))
  .map((path) => {
    const name = path.split('node_modules/').at(-1);
    let license = lock[path].license;
    // Too old to say it in its package.json: read from its file.
    if (!license && existsSync(join(ROOT, path))) {
      const file = readdirSync(join(ROOT, path)).find((item) => /^licen[cs]e/i.test(item));
      if (file && /Permission is hereby granted, free of charge/.test(readFileSync(join(ROOT, path, file), 'utf8'))) license = 'MIT';
    }
    return { name, version: lock[path].version, license: license ?? 'unknown' };
  })
  .sort((a, b) => a.name.localeCompare(b.name) || a.version.localeCompare(b.version));
const unknown = rows.filter(({ license }) => !license.replace(/[()]/g, '').split(/ AND | OR /).every((part) => KNOWN.has(part)));
if (unknown.length > 0) {
  console.error('Look at these licenses first:', unknown);
  process.exit(1);
}
const unique = [...new Map(rows.map((row) => [`${row.name} ${row.version}`, row])).values()];
const text = `# Third-party parts

WealthView itself is under the [GNU Affero General Public License 3.0](LICENSE). It is made with the work of others, each under its own license.

| Part | License | Where |
| --- | --- | --- |
| [Manrope](https://github.com/sharanda/manrope), the font | SIL Open Font License 1.1 | \`web/src/assets/fonts\` (license beside it) |
| [cryptocurrency-icons](https://github.com/spothq/cryptocurrency-icons), logos of coins | CC0 1.0 | \`assets/coins/cc0\` |
| Android libraries (AndroidX, Kotlin) | Apache 2.0 | in the APK |

## Names and logos of others

Names and logos of coins, banks, exchanges, brokers, wallets, fund providers and companies are trademarks of their owners. They only help you to
recognize your own accounts and holdings. They are **not** under the license of WealthView, and WealthView is not connected with any of these companies.
Where each comes from: [\`web/src/assets/sources/README.md\`](web/src/assets/sources/README.md) and [\`assets/coins/README.md\`](assets/coins/README.md).

You own one of them and do not want it here? Open an issue, or write privately as described in [SECURITY.md](SECURITY.md). It is taken out.

## Packages in the running app

Written by \`npm run third-party\` from \`package-lock.json\`. The full license texts are in the packages themselves.

| Package | Version | License |
| --- | --- | --- |
${unique.map(({ name, version, license }) => `| ${name} | ${version} | ${license} |`).join('\n')}
`;
const file = join(ROOT, 'THIRD-PARTY.md');
if (process.argv.includes('--check')) {
  // A newer version of a package changes nothing about whose it is: the numbers are written anew with every release.
  const listed = existsSync(file) ? readFileSync(file, 'utf8').replace(/^(\| [^|]+ \| )[^|]+( \| [^|]+ \|)$/gm, '$1$2') : '';
  const missing = unique.filter(({ name, license }) => !listed.includes(`| ${name} |  | ${license} |`)).map(({ name }) => name);
  if (missing.length > 0) {
    console.error(`THIRD-PARTY.md is out of date (${missing.join(', ')}): run npm run third-party`);
    process.exit(1);
  }
} else writeFileSync(file, text);
console.log(`${unique.length} packages`);

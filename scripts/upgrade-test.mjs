// Does an update keep everything? Starts the old image on an empty volume, sets it up like a person (code from the log, password, a source from a
// bank file, bookings by hand, a goal), notes what the pages answer, starts the new image on the same volume and compares.
//   node scripts/upgrade-test.mjs <old image> <new image> [--back]     --back: then the old image again on the backup made before the update
// Needs Docker. Everything is invented, runs on 127.0.0.1 and is removed at the end. WV_DOCKER: another command, e.g. "sudo docker".
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';

const [oldImage, newImage, ...flags] = process.argv.slice(2);
if (!oldImage || !newImage) throw new Error('Usage: node scripts/upgrade-test.mjs <old image> <new image> [--back]');
const [docker, ...before] = (process.env.WV_DOCKER ?? 'docker').split(' ');
const name = `wv-upgrade-${randomBytes(4).toString('hex')}`;
const PASSWORD = randomBytes(12).toString('hex');
const run = (args, { fails = false } = {}) => {
  const { status, stdout, stderr } = spawnSync(docker, [...before, ...args], { encoding: 'utf8' });
  if (status !== 0 && !fails) throw new Error(`docker ${args.slice(0, 2).join(' ')}: ${stderr.trim()}`);
  return `${stdout}${stderr}`.trim();
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let base = '';
let cookie = '';

async function start(image) {
  run(['run', '-d', '--name', name, '-p', '127.0.0.1::8080', '-v', `${name}:/data`, image]);
  base = `http://${run(['port', name, '8080']).split('\n')[0]}`;
  for (let tries = 0; tries < 60; tries++) {
    const answer = await fetch(`${base}/api/health`).then((response) => response.json(), () => null);
    if (answer) return answer.version;
    await wait(1000);
  }
  throw new Error(`${image} does not start:\n${run(['logs', '--tail', '30', name])}`);
}
const stop = () => run(['rm', '-f', name], { fails: true });

async function send(method, path, body) {
  const response = await fetch(base + path, { method, headers: { origin: base, cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const [session] = response.headers.getSetCookie();
  if (session) cookie = session.split(';')[0];
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path}: ${response.status} ${text.slice(0, 200)}`);
  return response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : text;
}

const day = (back) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const IBAN = 'CH1111111111111111111';
function bankFile() {
  let balance = 1000;
  const lines = Array.from({ length: 120 }, (_, index) => {
    const isSalary = index % 30 === 5;
    const amount = isSalary ? 4000 : -(10 + (index % 17));
    balance += amount;
    return `${IBAN};${day(125 - index)} 00:00:00.0;${isSalary ? 'Gutschrift MUSTER AG Lohn/Gehalt' : `Einkauf Muster Laden ${index % 5}`};${amount};${balance};${day(125 - index)} 00:00:00.0`;
  });
  return Buffer.from(['IBAN;Booked At;Text;Credit/Debit Amount;Balance;Valuta Date', ...lines, ''].join('\r\n'), 'latin1').toString('base64');
}

async function fill() {
  const log = run(['logs', name]);
  const code = /"setupCode":"([0-9A-Z-]+)"/.exec(log)?.[1];
  if (!code) throw new Error(`No setup code in the log:\n${log.slice(-500)}`);
  await send('POST', '/api/auth/setup', { code, password: PASSWORD });
  const { source } = await send('POST', '/api/sources', { kind: 'raiffeisen', name: 'Bank', config: { accounts: [{ iban: IBAN, name: 'Private' }] }, secrets: {} });
  await send('POST', `/api/sources/${source.id}/import`, { name: 'bank.csv', data: bankFile() });
  await send('POST', '/api/plan/goals', { name: 'Holidays', target: 2000, perMonth: 100, until: null, main: false });
}

/** What the pages say, without what only the time of the question changes. */
async function numbers() {
  const all = {};
  for (const path of ['/api/overview', '/api/money', '/api/plan', '/api/transactions?limit=500', '/api/sources']) all[path] = await send('GET', path);
  return { worth: all['/api/overview'].netWorth ?? null, rows: all['/api/transactions?limit=500'].rows.map((row) => [row.time, row.amount, row.kind]), goals: all['/api/plan'].savings.goals.map((goal) => goal.name), accounts: all['/api/sources'].sources.flatMap((source) => source.accounts.map((account) => account.name)), money: all['/api/money'].in ?? null };
}

try {
  const from = await start(oldImage);
  await fill();
  await wait(1500);
  const had = await numbers();
  if (had.rows.length < 100) throw new Error(`Only ${had.rows.length} bookings before the update`);
  run(['exec', name, 'node', 'server/dist/backup.js']);
  stop();
  const to = await start(newImage);
  // Still signed in: an update ends no session.
  const has = await numbers();
  for (const key of Object.keys(had)) if (JSON.stringify(had[key]) !== JSON.stringify(has[key])) throw new Error(`"${key}" is different after the update from ${from} to ${to}:\n${JSON.stringify(had[key]).slice(0, 400)}\n${JSON.stringify(has[key]).slice(0, 400)}`);
  console.log(`${from} to ${to}: ${had.rows.length} bookings, everything as before`);
  if (flags.includes('--back')) {
    stop();
    const backup = run(['run', '--rm', '-v', `${name}:/data`, '--entrypoint', 'sh', oldImage, '-c', 'ls /data/backups/manual-*.db | head -1']);
    run(['run', '--rm', '-v', `${name}:/data`, oldImage, 'node', 'server/dist/restore.js', backup]);
    await start(oldImage);
    await send('POST', '/api/auth/login', { password: PASSWORD });
    if (JSON.stringify((await numbers()).rows) !== JSON.stringify(had.rows)) throw new Error('Other bookings after going back');
    console.log(`Back to ${from} with the backup from before: everything as before`);
  }
} finally {
  stop();
  run(['volume', 'rm', '-f', name], { fails: true });
}

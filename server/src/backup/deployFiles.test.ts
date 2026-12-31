// Checks of compose.yml, docker/ and the guides. Docker itself is not run here, CI does that (docker/smoke.sh).
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../config';
import { openRealDatabase } from '../db/db';

// The scripts under test read these from the environment; a developer's own settings must not leak into the tests.
for (const name of ['WV_DATA_DIR', 'WV_DEMO', 'WV_PORT']) delete process.env[name];

const run = promisify(execFile);
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8');
const bashExists = spawnSync('bash', ['--version']).status === 0;

// Most tests here start real processes: bash with a fake docker (Git Bash on Windows starts each process slowly),
// node, the esbuild bundles. They take 1 to 5 s on an idle PC and several times that while the rest of the suite and
// other work share the CPU, so a test gets 90 s and one script run 60 s instead of the default 5 s.
vi.setConfig({ testTimeout: 90_000 });
const SCRIPT_TIMEOUT_MS = 60_000;

const posix = (path: string) => path.replace(/\\/g, '/');

/** Puts shell scripts as commands into `folder`/bin; returns the PATH with them in front. */
function fakeCommands(folder: string, scripts: Record<string, string>): string {
  const bin = join(folder, 'bin');
  mkdirSync(bin);
  for (const [name, script] of Object.entries(scripts)) writeFileSync(join(bin, name), script, { mode: 0o755 });
  return `${posix(bin)}${process.platform === 'win32' ? ';' : ':'}${process.env.PATH}`;
}

describe('Dockerfile', () => {
  const dockerfile = read('docker/Dockerfile');

  it('compiles nothing: no toolchain, no install scripts', () => {
    expect(dockerfile).not.toMatch(/\b(python3|make|g\+\+|build-essential|node-gyp)\b/);
    expect(dockerfile).not.toMatch(/apt-get/);
    for (const line of dockerfile.split('\n').filter((entry) => entry.startsWith('RUN npm ci'))) {
      expect(line).toContain('--ignore-scripts');
    }
  });

  it('can do without a build because better-sqlite3 ships prebuilt Linux binaries and has no install script', () => {
    const sqlite = JSON.parse(read('node_modules/better-sqlite3/package.json')) as { scripts: Record<string, string>; gypfile?: boolean };
    expect(sqlite.gypfile).toBe(false);
    expect(Object.keys(sqlite.scripts)).not.toContain('install');
    const prebuilds = readdirSync(join(repoRoot, 'node_modules/better-sqlite3/prebuilds'));
    expect(prebuilds).toEqual(expect.arrayContaining(['linux-x64.node', 'linux-arm64.node']));

    const lock = JSON.parse(read('package-lock.json')) as { packages: Record<string, { hasInstallScript?: boolean }> };
    expect(lock.packages['node_modules/better-sqlite3']?.hasInstallScript).toBeUndefined();
  });

  it('runs as the unprivileged node user and has a health check', () => {
    expect(dockerfile).toMatch(/^USER node$/m);
    expect(dockerfile).toContain('\nHEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD ["node", "healthcheck.mjs"]\n');
    expect(dockerfile).toContain('COPY docker/healthcheck.mjs');
  });

  it('sees no key or settings file that lies in the folder', () => {
    const ignored = read('.dockerignore').split('\n');
    for (const pattern of ['**/.env', '**/.env.*', '**/*.jks', '**/*.keystore', 'docker/secrets', 'data']) expect(ignored).toContain(pattern);
  });

  it('takes the whole server build into the image, with the backup and restore tools', () => {
    expect(dockerfile).toContain('COPY --from=build /app/server/dist server/dist');
  });
});

describe('compose.yml', () => {
  const compose = read('compose.yml');

  it('says to close the port wherever it names WV_TRUST_PROXY', () => {
    // With the port open everybody at home, and over IPv6 everybody, reaches the server past the proxy and names an address of his own.
    const comment = /# Behind a reverse proxy[\s\S]*?WV_TRUST_PROXY:/.exec(compose)?.[0];
    const row = /^\| `WV_TRUST_PROXY`.*$/m.exec(read('docs/SETTINGS.md'))?.[0];
    for (const text of [comment, row]) expect(text).toContain('"127.0.0.1:8080:8080"');
  });

  it('runs as it is: the ready image, a volume, no file that has to be there first', () => {
    expect(compose).toContain('image: ghcr.io/svenbuild/wealthview:latest');
    expect(compose).toContain('- data:/data');
    expect(compose).not.toMatch(/^\s*(build|secrets|env_file):/m);
    // Every setting may stay empty.
    for (const variable of compose.match(/\$\{[A-Z][^}]*\}/g) ?? []) expect(variable).toMatch(/^\$\{WV_[A-Z_]+:-\}$/);
  });

  it('has the names the guides use', () => {
    expect(compose).toContain('container_name: wealthview\n');
    expect(compose).toContain('name: wealthview-data');
  });

  it('restarts, drains, rotates logs and drops privileges', () => {
    for (const line of ['restart: unless-stopped', 'stop_grace_period: 30s', 'max-size: 10m', 'cap_drop: [ALL]', 'no-new-privileges:true', 'read_only: true']) expect(compose).toContain(line);
  });
});

describe('healthcheck script', () => {
  let server: Server | undefined;
  afterEach(() => {
    server?.close();
    server = undefined;
  });

  const script = join(repoRoot, 'docker/healthcheck.mjs');

  async function exitCodeAgainst(handler: (url: string | undefined) => { status: number; body: string } | null): Promise<number> {
    server = createServer((request, response) => {
      const answer = handler(request.url);
      if (!answer) return; // never answer, the check must time out or fail
      response.writeHead(answer.status, { 'content-type': 'application/json' }).end(answer.body);
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = String((server.address() as AddressInfo).port);
    try {
      await run(process.execPath, [script], { env: { ...process.env, WV_PORT: port }, timeout: 15000 });
      return 0;
    } catch (error) {
      return (error as { code: number }).code;
    }
  }

  it('passes when /api/health answers 200 with a version', async () => {
    expect(await exitCodeAgainst((url) => (url === '/api/health' ? { status: 200, body: '{"version":"1.2.3","demo":false}' } : { status: 404, body: '{}' }))).toBe(0);
  });

  it('fails on an error status and on a body without version', async () => {
    expect(await exitCodeAgainst(() => ({ status: 500, body: '{"version":"1.2.3"}' }))).toBe(1);
    expect(await exitCodeAgainst(() => ({ status: 200, body: '{"ok":true}' }))).toBe(1);
  });

  it('fails when nothing listens', async () => {
    const closed = createServer();
    await new Promise<void>((resolve) => closed.listen(0, '127.0.0.1', resolve));
    const port = String((closed.address() as AddressInfo).port);
    await new Promise((resolve) => closed.close(resolve));
    await expect(run(process.execPath, [script], { env: { ...process.env, WV_PORT: port }, timeout: 15000 })).rejects.toMatchObject({ code: 1 });
  });
});

describe('smoke.sh run against a fake docker', () => {
  let folder = '';
  afterEach(() => rmSync(folder, { recursive: true, force: true }));

  it.skipIf(!bashExists)('sets the password with the setup code, restores the backup into an empty volume and removes only its own things', () => {
    folder = mkdtempSync(join(tmpdir(), 'wv-smoke-'));
    const log = join(folder, 'docker.log');
    const fakeDocker = `#!/bin/sh
echo "$*" >> "${posix(log)}"
case "$*" in
  *"wv setup-code"*) echo ABCD-EFGH-JKMN-PQRS ;;
  *"wv backup"*) echo "Backup written: /data/backups/manual-2026-11-21T06-00-00-000Z.db" ;;
  *"cat /data/master.key"*) echo key ;;
  "cp "*) for target; do :; done; echo backup > "$target" ;;
esac
exit 0
`;
    const PATH = fakeCommands(folder, { docker: fakeDocker, curl: `#!/bin/sh\necho "curl $*" >> "${posix(log)}"\necho '{"ok":true}'\n` });
    const result = spawnSync('bash', [posix(join(repoRoot, 'docker/smoke.sh'))], { env: { ...process.env, PATH }, encoding: 'utf8', timeout: SCRIPT_TIMEOUT_MS });
    const calls = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
    const at = (text: string) => calls.findIndex((call) => call.includes(text));

    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('Smoke test passed');
    expect(calls[at('/api/auth/setup')]).toContain('"code":"ABCD-EFGH-JKMN-PQRS"');
    const order = ['up -d --wait', '/api/auth/setup', 'wv check-backup', 'down --volumes', 'cat > /data/master.key', 'wv restore -', '/api/auth/login'].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(order[0]).toBeGreaterThan(-1);
    for (const call of calls.filter((line) => line.includes('--volumes') || line.startsWith('rmi'))) expect(call).toMatch(/wealthview-smoke-\d+/);
    expect(calls.at(-1)).toMatch(/^rmi wealthview-smoke-\d+$/);
  });
});

describe('guides', () => {
  const files = execFileSync('git', ['ls-files'], { cwd: repoRoot, encoding: 'utf8' }).split('\n').filter((file) => file && existsSync(join(repoRoot, file)));
  /** Named already, made at the very end of the move to the public repository; an entry goes once its file is there. */
  const COMING: string[] = [];
  const isThere = (path: string) => COMING.includes(path) || existsSync(join(repoRoot, path));
  const guides = files.filter((file) => file.endsWith('.md'));

  it('the list of what is still to come is up to date', () => {
    expect(COMING.filter((path) => existsSync(join(repoRoot, path)))).toEqual([]);
  });

  it('every variable of config.ts stands in docs/SETTINGS.md, and no other', () => {
    const known = new Set(read('server/src/config.ts').match(/env\.WV_[A-Z_]+/g)!.map((name) => name.slice(4)));
    const told = new Set(read('docs/SETTINGS.md').match(/^\| `WV_[A-Z_]+`/gm)!.map((name) => name.slice(3, -1)));
    expect([...told].sort()).toEqual([...known].sort());
  });

  it('every relative link leads to a file, and to a heading that exists', () => {
    const anchorsOf = (path: string) => read(path).split('\n').filter((line) => /^#+ /.test(line)).map((line) => line.replace(/^#+ /, '').toLowerCase().replace(/[^\p{L}\p{N} _-]/gu, '').replace(/ /g, '-'));
    const broken = guides.flatMap((guide) =>
      [...read(guide).replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([^)\s]+)\)|(?:src|href)="([^"]+)"/g)]
        .map((match) => match[1] ?? match[2]!)
        .filter((link) => !/^[a-z]+:/i.test(link))
        .filter((link) => {
          const [path = '', anchor] = link.split('#');
          const target = path === '' ? guide : posix(join(dirname(guide), path));
          return !isThere(target) || (anchor !== undefined && !anchorsOf(target).includes(anchor));
        })
        .map((link) => `${guide}: ${link}`),
    );
    expect(broken).toEqual([]);
  });

  it('every guide the code, the app and the workflows name exists', () => {
    const missing = files
      .filter((file) => /\.(ts|tsx|mjs|js|sh|yml|yaml|json|css|md|kt|java|xml)$|Dockerfile$/.test(file) && !file.startsWith('docs/PLAN') && file !== 'package-lock.json')
      .flatMap((file) => [...read(file).matchAll(/\bdocs\/[A-Za-z0-9_/-]+\.md/g)].map((match) => match[0]).filter((name) => !isThere(name)).map((name) => `${file}: ${name}`));
    expect(missing).toEqual([]);
  });

  it('the proxies overwrite the address of the visitor', () => {
    expect(read('docs/HTTPS.md')).toContain('proxy_set_header X-Forwarded-For $remote_addr;');
    expect(read('docs/HTTPS.md')).not.toContain('$proxy_add_x_forwarded_for');
  });
});

describe('backup and restore tools as built in the image', () => {
  it('the server build makes bundles that back up a database and restore it into an empty data folder', async () => {
    // The image runs `npm run build`, which bundles the tools with server/build.mjs.
    expect(read('docker/Dockerfile')).toContain('RUN npm run build');
    // Inside the repo (artifacts/ is ignored), so the bundles find better-sqlite3 in node_modules, as /app/node_modules in the image.
    mkdirSync(join(repoRoot, 'artifacts'), { recursive: true });
    const folder = mkdtempSync(join(repoRoot, 'artifacts', 'wv-bundle-'));
    try {
      const dist = join(folder, 'dist');
      await run(process.execPath, [join(repoRoot, 'server/build.mjs'), dist]);

      // A live database, backed up by the backup bundle while it is open (like a running server) ...
      const source = join(folder, 'source');
      const live = openRealDatabase(loadConfig({ WV_DATA_DIR: source }).dbPath);
      live.prepare('INSERT INTO setting (key, value) VALUES (?, ?)').run('marker', 'from-bundle');
      const made = await run(process.execPath, [join(dist, 'backup.js')], { env: { ...process.env, WV_DATA_DIR: source }, cwd: folder });
      live.close();
      const backupFile = /Backup written: (.*)/.exec(made.stdout)?.[1]?.trim();
      expect(backupFile).toMatch(/manual-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z\.db$/);

      // ... and restored by the restore bundle into a data folder that does not exist yet.
      const data = join(folder, 'data');
      const { stdout } = await run(process.execPath, [join(dist, 'restore.js'), backupFile!], { env: { ...process.env, WV_DATA_DIR: data }, cwd: folder });
      expect(stdout).toContain('Restored');
      const restored = new Database(join(data, 'wealthview.db'), { readonly: true });
      expect(restored.prepare('SELECT value FROM setting WHERE key = ?').get('marker')).toEqual({ value: 'from-bundle' });
      restored.close();

      await expect(run(process.execPath, [join(dist, 'restore.js')], { env: { ...process.env, WV_DATA_DIR: data } })).rejects.toMatchObject({ code: 1 });

      // Nobody else on the server can read what the tools write, also in a folder that is open to all.
      const fresh = join(folder, 'fresh');
      await run(process.execPath, [join(dist, 'cli.js'), 'migrate'], { env: { ...process.env, WV_DATA_DIR: fresh }, cwd: folder });
      if (process.platform !== 'win32')
        for (const path of [fresh, join(fresh, 'wealthview.db'), join(source, 'backups'), data, join(data, 'wealthview.db')]) expect(statSync(path).mode & 0o077, path).toBe(0);

      // The backup tool never creates or migrates a database: a wrong data folder fails and stays empty.
      const empty = join(folder, 'empty');
      mkdirSync(empty);
      await expect(run(process.execPath, [join(dist, 'backup.js')], { env: { ...process.env, WV_DATA_DIR: empty } })).rejects.toMatchObject({ code: 1 });
      expect(readdirSync(empty)).toEqual([]);
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('known weaknesses in the running app (CI)', () => {
  /** What `npm audit --json` says, for the script that picks the packages of the running app. */
  const audit = (report: object) => spawnSync(process.execPath, [join(repoRoot, 'scripts/third-party.mjs'), '--audit'], { input: JSON.stringify(report), encoding: 'utf8' });
  const weak = (name: string, severity: string) => ({ vulnerabilities: { [name]: { name, severity, nodes: [`node_modules/${name}`] } } });

  it('counts the packages that are bundled into the server, not only its dependencies', () => {
    expect(audit(weak('imapflow', 'high')).status).toBe(1);
    expect(audit(weak('fastify', 'critical')).status).toBe(1);
  });

  it('leaves out tools and what is not serious, and does not take a failed question for a good answer', () => {
    expect(audit(weak('eslint', 'critical')).status).toBe(0);
    expect(audit(weak('imapflow', 'moderate')).status).toBe(0);
    expect(audit({ error: { code: 'ENOTFOUND' } }).status).toBe(1);
  });

  it('is what CI asks', () => {
    expect(read('.github/workflows/ci.yml')).toContain('npm audit --json | node scripts/third-party.mjs --audit');
  });
});

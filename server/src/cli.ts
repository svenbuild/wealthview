// Admin commands, run inside the container as `wv <command>` (docker/wv).
import { hasPassword, setPassword } from './auth/cliPassword';
import { storedSetupCode } from './auth/setup';
import { disableTwoFactorFromCli } from './auth/twoFactor';
import { loadConfig } from './config';
import { backupCommand, checkCommand, restoreCommand } from './backup/commands';
import { openDatabaseForUpdate } from './backup/versionSnapshot';
import { createConsoleLogger } from './server';
import { generateMasterKey } from './secrets/index';
import { replaceMasterKey } from './secrets/replace';
import { failCommand } from './startError';

const HELP = `Usage: docker exec wealthview wv <command>   (in the console of the container: wv <command>)

  setup-code            Show the code for the first start in the browser.
  set-password          Set a new login password (at least 16 characters), e.g. if you forgot the old one.
                        Deletes all sessions. Reads it from the terminal (hidden) or from stdin.
  disable-2fa           Turn off two-factor login (phone lost, no recovery codes left). Deletes all sessions;
                        the next login needs the password only.
  backup                Create a backup now, even while the server is running.
  check-backup <file>   Test a backup on a copy. "-" reads it from stdin.
  restore <file>        Restore a backup. Stop the server first. "-" reads it from stdin.
  new-master-key        Use this if the master key is lost for good. Creates a new one and lists what you need to enter again.

  generate-master-key   Print a random master key (hex) for the file named by WV_MASTER_KEY_FILE.
  migrate               Apply pending database migrations (also happens on a normal start).
`;

/** Reads one line; hides the typing when stdin is a terminal. */
async function readSecretLine(prompt: string): Promise<string> {
  const stdin = process.stdin;
  if (!stdin.isTTY) {
    let text = '';
    for await (const chunk of stdin) text += String(chunk);
    return text.split(/\r?\n/)[0] ?? '';
  }
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  stdin.setEncoding('utf8');
  return new Promise((resolve, reject) => {
    let value = '';
    const onData = (key: string) => {
      for (const char of key) {
        if (char === '\r' || char === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          return resolve(value);
        }
        if (char === '\u0003') return reject(new Error('Cancelled'));
        if (char === '\u007f' || char === '\b') value = value.slice(0, -1);
        else value += char;
      }
    };
    stdin.on('data', onData);
  });
}

function openDatabaseForCli() {
  const config = loadConfig();
  if (config.demo) throw new Error('The CLI works on the real database only; unset WV_DEMO');
  // Like the server start: a snapshot first when this version would migrate the database.
  return openDatabaseForUpdate(config, createConsoleLogger());
}

async function main(command: string | undefined, argument: string | undefined): Promise<void> {
  switch (command) {
    case 'set-password': {
      const db = openDatabaseForCli();
      const password = await readSecretLine('New password (at least 16 characters, not shown): ');
      // Typed blind: a slip would lock its owner out again.
      if (process.stdin.isTTY && (await readSecretLine('Repeat password: ')) !== password) throw new Error('The passwords don\'t match. Nothing was changed.');
      await setPassword(db, password, { demo: false });
      db.close();
      console.log('Password set. All sessions were logged out and all passkeys removed.');
      return;
    }
    case 'disable-2fa': {
      const db = openDatabaseForCli();
      const wasOn = disableTwoFactorFromCli(db);
      db.close();
      console.log(wasOn ? 'Two-factor login is off. All sessions were logged out.' : 'Two-factor login was not on. Nothing changed.');
      return;
    }
    case 'setup-code': {
      const db = openDatabaseForCli();
      const code = hasPassword(db) ? null : storedSetupCode(db);
      db.close();
      if (code === null) throw new Error('This WealthView already has a password. To set a new one: wv set-password');
      console.log(code);
      return;
    }
    case 'backup':
      return backupCommand(loadConfig());
    case 'check-backup':
      return checkCommand(loadConfig(), argument);
    case 'restore':
      return restoreCommand(loadConfig(), argument);
    case 'new-master-key': {
      const db = openDatabaseForCli();
      try {
        console.log(replaceMasterKey(db, loadConfig()));
      } finally {
        db.close();
      }
      return;
    }
    case 'migrate': {
      const db = openDatabaseForCli();
      db.close();
      console.log('Migrations applied.');
      return;
    }
    case 'generate-master-key':
      console.log(generateMasterKey().toString('hex'));
      return;
    default:
      process.stdout.write(HELP);
      if (command && command !== 'help') process.exitCode = 1;
  }
}

process.umask(0o077);
main(process.argv[2], process.argv[3]).catch(failCommand);

// A mail server for the tests: IMAP over TLS on this machine, as much of it as WealthView asks for, and mails signed with a
// key of its own. Everything in it is invented.
import { execFileSync } from 'node:child_process';
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer, type TLSSocket } from 'node:tls';
import { dkimSign } from 'mailauth/lib/dkim/sign.js';
import { mailOf, type MailSpec } from './testing';

export const MAILBOX = 'konto@example.org';
export const PASSWORD = 'correct horse battery';

function certificate(): { key: string; cert: string } {
  const folder = mkdtempSync(join(tmpdir(), 'wv-cert-'));
  try {
    const [key, cert] = [join(folder, 'key.pem'), join(folder, 'cert.pem')];
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '2', '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' });
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') };
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

export interface FakeMail {
  uid: number;
  raw: string;
  /** For the search of the server: who it says it is from. */
  from: string;
}

/** `commands`: everything a client said, without its password. */
export async function fakeMailServer() {
  const { key, cert } = certificate();
  const state = { mails: [] as FakeMail[], uidValidity: 7, password: PASSWORD, breakAfter: Infinity, commands: [] as string[], /** noSearch: refused; endless: talks without an end; huge: far more than it said; flood: 64 MB of numbers; hangUp: at the sign-in. */ bad: null as null | 'noSearch' | 'endless' | 'huge' | 'flood' | 'hangUp', folders: ['* LIST (\\HasNoChildren) "/" INBOX'] };
  const sockets = new Set<TLSSocket>();
  let fetched = 0;
  const answer = (socket: TLSSocket, line: string) => {
    const [tag = '', ...rest] = line.split(' ');
    const command = rest.join(' ');
    const ok = (text = 'done') => socket.write(`${tag} OK ${text}\r\n`);
    if (/^LOGIN /i.test(command)) {
      if (state.bad === 'hangUp') return socket.destroy();
      state.commands.push('LOGIN');
      return command.includes(state.password) ? ok('[CAPABILITY IMAP4rev1] in') : socket.write(`${tag} NO [AUTHENTICATIONFAILED] wrong: ${command}\r\n`);
    }
    state.commands.push(command);
    if (state.bad === 'endless' && /^UID SEARCH/i.test(command)) {
      const timer = setInterval(() => (socket.destroyed ? clearInterval(timer) : socket.write('* OK still here\r\n')), 50);
      return;
    }
    if (state.bad === 'flood' && /^UID SEARCH/i.test(command)) {
      const line = `* SEARCH ${Array.from({ length: 9000 }, (_, index) => index + 1).join(' ')}\r\n`.repeat(24);
      let left = Math.ceil((64 * 1024 * 1024) / line.length);
      const more = () => {
        while (left > 0 && !socket.destroyed) if ((left--, !socket.write(line))) return socket.once('drain', more);
        return ok();
      };
      return more();
    }
    if (state.bad === 'noSearch' && /^UID SEARCH/i.test(command)) return socket.write(`${tag} NO not now\r\n`);
    if (state.bad === 'huge' && /^UID FETCH.*BODY/i.test(command)) return socket.write(`* 1 FETCH (UID 11 BODY[] {${300 * 1024 * 1024}}\r\n${'x'.repeat(1024)}`);
    if (/^CAPABILITY/i.test(command)) socket.write('* CAPABILITY IMAP4rev1\r\n');
    else if (/^LIST/i.test(command)) state.folders.forEach((folder) => socket.write(`${folder}\r\n`));
    else if (/^EXAMINE/i.test(command)) {
      socket.write(`* ${state.mails.length} EXISTS\r\n* 0 RECENT\r\n* FLAGS (\\Seen)\r\n* OK [UIDVALIDITY ${state.uidValidity}] x\r\n* OK [UIDNEXT ${(state.mails.at(-1)?.uid ?? 0) + 1}] x\r\n`);
      return ok('[READ-ONLY] open');
    } else if (/^UID SEARCH/i.test(command)) {
      const from = /FROM "?([^\s"]+)"?/i.exec(command)?.[1] ?? '';
      const first = Number(/UID (\d+):\*/.exec(command.slice(10))?.[1] ?? 0);
      const last = state.mails.at(-1)?.uid ?? 0;
      const found = state.mails.filter((mail) => mail.from.includes(from) && (mail.uid >= first || mail.uid === last)).map((mail) => mail.uid);
      socket.write(`* SEARCH ${found.join(' ')}\r\n`);
    } else if (/^UID FETCH/i.test(command)) {
      const uid = Number(/FETCH (\d+)/i.exec(command)?.[1]);
      const index = state.mails.findIndex((mail) => mail.uid === uid);
      const raw = Buffer.from(state.mails[index]?.raw ?? '');
      if (/BODY/i.test(command) && ++fetched > state.breakAfter) return socket.destroy();
      if (index >= 0) {
        socket.write(`* ${index + 1} FETCH (UID ${uid} RFC822.SIZE ${raw.length}`);
        if (/BODY/i.test(command)) {
          socket.write(` BODY[] {${raw.length}}\r\n`);
          socket.write(raw);
        }
        socket.write(')\r\n');
      }
    } else if (/^LOGOUT/i.test(command)) {
      socket.write('* BYE\r\n');
      ok();
      return socket.end();
    } else if (/^(SELECT|STORE|UID STORE|EXPUNGE|UID MOVE|UID COPY|APPEND|DELETE)/i.test(command)) return socket.write(`${tag} NO never\r\n`);
    return ok();
  };
  const server = createServer({ key, cert }, (socket) => {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.on('close', () => sockets.delete(socket));
    let text = '';
    socket.write('* OK ready\r\n');
    socket.on('data', (data) => {
      text += data.toString('latin1');
      for (let end = text.indexOf('\r\n'); end >= 0; end = text.indexOf('\r\n')) {
        const line = text.slice(0, end);
        text = text.slice(end + 2);
        answer(socket, line);
      }
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    state,
    ca: cert,
    port: (server.address() as AddressInfo).port,
    close: () => {
      for (const socket of sockets) socket.destroy();
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

const keys = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'der' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
/** What the DNS says: the public key of the invented bank, and of another domain that signs with the same one. */
export async function resolveTxt(name: string): Promise<string[][]> {
  if (/^test\._domainkey\.(raiffeisen\.ch|mail\.raiffeisen\.ch|example\.com|raiffeisen\.ch\.example\.com)$/.test(name)) return [[`v=DKIM1; k=rsa; p=${keys.publicKey.toString('base64')}`]];
  throw Object.assign(new Error('no such name'), { code: 'ENOTFOUND' });
}

interface Letter {
  from?: string;
  to?: string;
  subject: string;
  text: string;
  /** More lines of the head. */
  head?: string[];
}
export const letter = ({ from = 'E-Banking <no-reply@raiffeisen.ch>', to = MAILBOX, subject, text, head = [] }: Letter) =>
  [`From: ${from}`, `To: ${to}`, `Subject: =?utf-8?B?${Buffer.from(subject).toString('base64')}?=`, 'Date: Mon, 11 May 2026 07:00:00 +0200', 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: 8bit', ...head, '', ...text.split('\n'), ''].join('\r\n');

export async function signed(raw: string, { domain = 'raiffeisen.ch', headers, maxBodyLength }: { domain?: string; headers?: string; maxBodyLength?: number } = {}): Promise<string> {
  const { signatures } = await dkimSign(raw, { signatureData: [{ signingDomain: domain, selector: 'test', privateKey: keys.privateKey, algorithm: 'rsa-sha256', canonicalization: 'relaxed/relaxed', ...(maxBodyLength ? { maxBodyLength } : {}) }], ...(headers ? { headerList: headers.split(':') } : {}) } as never);
  return signatures + raw;
}
/** A real one of the bank about a booking. */
export const bankLetter = (spec: MailSpec, more: Partial<Letter> = {}) => signed(letter({ ...mailOf(spec), ...more }));

// The user's own mailbox as a source of the bank's mails: read over IMAP with TLS, never changed (EXAMINE), and only the
// mails of the bank are asked for. A mail counts only when WealthView has checked the bank's signature (DKIM) itself: what
// a provider writes about a mail, and who it says it is from, can be forged.
import { lookup } from 'node:dns/promises';
import { promises as dns, type LookupAddress } from 'node:dns';
import { isIP } from 'node:net';
import { ImapFlow } from 'imapflow';
import { dkimVerify } from 'mailauth/lib/dkim/verify.js';
import PostalMime from 'postal-mime';
import { mailProviderOf, NO_PASSWORD_TEXT } from '@wealthview/shared';
import { connectTo, isPublicAddress } from '../../http/publicAddress';

export const BANK_DOMAIN = 'raiffeisen.ch';
const isBankDomain = (domain: string) => domain === BANK_DOMAIN || domain.endsWith(`.${BANK_DOMAIN}`);

export interface MailboxSettings {
  address: string;
  password: string;
  host: string;
  port: number;
}
/** What the server allows, and what tests replace. */
export interface MailboxDeployment {
  /** A mail server on the own network may be used (WV_ALLOW_PRIVATE_SERVERS). */
  allowPrivate: boolean;
  /** Certificate authority besides the known ones. */
  ca?: string;
  resolveTxt?: (name: string) => Promise<string[][]>;
  timeoutMs?: number;
}

/** password: refused; server: not reached, or broken off. The text is for the user. */
export class MailboxError extends Error {
  constructor(
    readonly problem: 'password' | 'server',
    message: string,
  ) {
    super(message);
    this.name = 'MailboxError';
  }
}

const IMAPS_PORT = 993;
/** The mailbox of a config; null: none is connected. Throws when it can never work. */
export function mailboxOf(config: Record<string, unknown>, secrets: Record<string, string>): MailboxSettings | null {
  const address = String(config.mailAddress ?? '').trim();
  if (address === '') return null;
  const provider = mailProviderOf(address);
  if (!provider) throw new Error('This is not a valid email address');
  if (provider.refused) throw new Error(NO_PASSWORD_TEXT);
  const host = provider.known?.host ?? String(config.mailServer ?? '').trim().toLowerCase();
  const port = provider.known ? IMAPS_PORT : Number(config.mailPort ?? IMAPS_PORT);
  if (!/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/.test(host) && !isIP(host)) throw new Error('Enter your provider\'s mail server (IMAP)');
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The port must be a number, usually 993');
  // Google shows it in four groups.
  const password = provider.known?.name === 'Gmail' ? (secrets.mailPassword ?? '').replace(/\s/g, '') : (secrets.mailPassword ?? '');
  return { address, password, host, port };
}

async function addressesOf(host: string, allowPrivate: boolean): Promise<LookupAddress[]> {
  let found: LookupAddress[];
  try {
    found = await lookup(host, { all: true });
  } catch {
    throw new MailboxError('server', `The mail server ${host} was not found`);
  }
  if (!allowPrivate && found.some(({ address }) => !isPublicAddress(address))) throw new MailboxError('server', `${host} is not on the internet. To use a mail server on your own network, allow it on the server first (WV_ALLOW_PRIVATE_SERVERS)`);
  return found;
}

/** Bigger ones are no mail about a booking. */
const MAX_MAIL_BYTES = 512 * 1024;
/** No single answer of a mail server may be bigger, whatever size it names. */
const MAX_ANSWER_BYTES = 4 * 1024 * 1024;
/** All answers together, until the next mail is asked for: numbers without an end would fill the memory. */
const MAX_TALK_BYTES = 16 * 1024 * 1024;
const LISTEN_MS = 100;
/** At most so many in one sync; the next one goes on. */
const MAX_MAILS = 500;

/** Where a mailbox was read up to. */
export interface MailCursor {
  folder: string;
  uidValidity: string;
  lastUid: number;
}

/** What the library says is not for the user, and could hold what was sent. */
function problemOf(error: unknown, host: string): MailboxError {
  if (error instanceof MailboxError) return error;
  const { authenticationFailed, code } = error as { authenticationFailed?: boolean; code?: string };
  if (authenticationFailed) return new MailboxError('password', 'The mail server rejected the email address or password');
  // A server that hangs up is ClosedAfterConnectTLS.
  if (/CERT|_TLS|SSL|SELF_SIGNED|ALTNAME|UNABLE_TO/i.test(code ?? '')) return new MailboxError('server', `The connection to ${host} is not secure (its certificate is not valid)`);
  return new MailboxError('server', `The mail server ${host} did not respond`);
}

/** A server that never comes to an end holds nothing up; the next sync goes on where this one got to. */
const CHECK_MS = 60_000;
const READ_MS = 5 * 60_000;

async function withMailbox<T>(settings: MailboxSettings, deployment: MailboxDeployment, stopped: AbortSignal, timeoutMs: number, work: (client: ImapFlow) => Promise<T>): Promise<T> {
  const signal = AbortSignal.any([stopped, AbortSignal.timeout(deployment.timeoutMs ?? timeoutMs)]);
  const { address, password, host, port } = settings;
  const found = await addressesOf(host, deployment.allowPrivate);
  const user = mailProviderOf(address)?.known?.shortUser ? address.split('@')[0]! : address;
  const client = new ImapFlow({
    host, port, secure: true, auth: { user, pass: password }, logger: false, disableAutoIdle: true, maxLiteralSize: MAX_ANSWER_BYTES, maxLineLength: MAX_ANSWER_BYTES, maxResponseSize: MAX_ANSWER_BYTES, connectionTimeout: 20_000, greetingTimeout: 15_000, socketTimeout: 60_000,
    tls: { ...connectTo(found), minVersion: 'TLSv1.2', rejectUnauthorized: true, ...(deployment.ca ? { ca: deployment.ca } : {}) },
  });
  // Without a listener a broken connection would end the process; the running call fails with it anyway.
  client.on('error', () => {});
  const stop = () => client.close();
  signal.addEventListener('abort', stop, { once: true });
  const listening = setInterval(() => client.stats().received > MAX_TALK_BYTES && stop(), LISTEN_MS);
  try {
    signal.throwIfAborted();
    await client.connect();
    return await work(client);
  } catch (error) {
    throw problemOf(error, host);
  } finally {
    clearInterval(listening);
    signal.removeEventListener('abort', stop);
    client.close();
  }
}

/** Opened read-only: everything a mailbox holds where the server has such a folder (Gmail), else the inbox. */
async function openFolder(client: ImapFlow): Promise<MailCursor> {
  const all = (await client.list()).find((folder) => folder.specialUse === '\\All');
  const box = await client.mailboxOpen(all?.path ?? 'INBOX', { readOnly: true });
  return { folder: box.path, uidValidity: String(box.uidValidity), lastUid: 0 };
}

/** The numbers of the bank's mails. A refused search is no empty mailbox. */
async function search(client: ImapFlow, host: string, more: { since?: Date; uid?: string }): Promise<number[]> {
  const found = await client.search({ from: BANK_DOMAIN, ...more }, { uid: true });
  if (!found) throw new MailboxError('server', `The mail server ${host} did not respond`);
  return found;
}

/** Signs in and counts the mails of the bank; for the user who has just entered the mailbox. */
export const countBankMails = (settings: MailboxSettings, deployment: MailboxDeployment, signal: AbortSignal): Promise<number> =>
  withMailbox(settings, deployment, signal, CHECK_MS, async (client) => {
    await openFolder(client);
    return (await search(client, settings.host, {})).length;
  });

/**
 * The bank's mails after `cursor` that came since `since`, oldest first, each given to `take` before the next is loaded.
 * Returns where it got to; `error`: it broke off there, and what was taken stays taken.
 */
export async function readBankMails(
  settings: MailboxSettings,
  deployment: MailboxDeployment,
  { cursor, since }: { cursor: MailCursor | null; since: Date },
  signal: AbortSignal,
  take: (raw: Buffer) => Promise<void>,
): Promise<{ cursor: MailCursor | null; error: MailboxError | null }> {
  let at = cursor;
  try {
    await withMailbox(settings, deployment, signal, READ_MS, async (client) => {
      const opened = await openFolder(client);
      // Numbers of another folder, or given anew by the server, say nothing.
      if (!at || at.folder !== opened.folder || at.uidValidity !== opened.uidValidity) at = opened;
      const found = await search(client, settings.host, { since, uid: `${at.lastUid + 1}:*` });
      // "5:*" also finds the last mail when it is number 3.
      for (const uid of found.filter((item) => item > at!.lastUid).sort((a, b) => a - b).slice(0, MAX_MAILS)) {
        client.stats(true);
        const mail = await client.fetchOne(String(uid), { size: true, uid: true }, { uid: true });
        if (mail && (mail.size ?? 0) <= MAX_MAIL_BYTES) {
          const full = await client.fetchOne(String(uid), { source: true }, { uid: true });
          if (!full || !full.source) throw new MailboxError('server', `The mail server ${settings.host} did not respond`);
          await take(full.source);
        }
        at = { ...at, lastUid: uid };
      }
    });
    return { cursor: at, error: null };
  } catch (error) {
    return { cursor: at, error: error instanceof MailboxError ? error : problemOf(error, settings.host) };
  }
}

export interface BankMail {
  to: string;
  subject: string;
  text: string;
}
/** Each of these may be there only once: of two, another program could show the one that is not signed. */
const SINGLE = ['from', 'subject', 'to', 'content-type', 'content-transfer-encoding'];

/**
 * A mail that the bank signed; null: nobody knows who wrote it. The signature has to be the bank's own, to cover sender,
 * receiver (else a mail about another customer's account could be sent on), subject and the whole text, and the sender has to be of the bank too. Throws when the bank's key cannot be asked for now.
 */
export async function bankMail(raw: Buffer, { resolveTxt }: MailboxDeployment): Promise<BankMail | null> {
  const resolver = (name: string, type: string) => (resolveTxt && type === 'TXT' ? resolveTxt(name) : dns.resolve(name, type));
  const { results, headerFrom, headers } = await dkimVerify(raw, { resolver: resolver as never, rejectRsaSha1: true, minBitLength: 1024, maxSignatures: 5 });
  const names = ((headers as { parsed?: { key: string }[] } | undefined)?.parsed ?? []).map((header) => header.key);
  if (SINGLE.some((name) => names.filter((item) => item === name).length > 1)) return null;
  if (headerFrom.length !== 1 || !isBankDomain(headerFrom[0]!.split('@')[1]?.toLowerCase() ?? '')) return null;
  const own = results.filter((result) => isBankDomain(String(result.signingDomain ?? '').toLowerCase()));
  const signed = own.find(({ status, signingHeaders, canonBodyLengthLimited }) => {
    const covered = String(signingHeaders?.keys ?? '').toLowerCase().split(/[:,\s]+/);
    return status.result === 'pass' && !status.testing && !canonBodyLengthLimited && ['from', 'to', 'subject'].every((name) => covered.includes(name));
  });
  if (!signed) {
    if (own.some((result) => result.status.result === 'temperror')) throw new MailboxError('server', 'The bank\'s signature could not be checked right now (no DNS response)');
    return null;
  }
  const mail = await PostalMime.parse(raw);
  return { to: (mail.to?.[0]?.address ?? '').toLowerCase(), subject: mail.subject ?? '', text: (mail.text ?? '').replace(/\r\n/g, '\n') };
}

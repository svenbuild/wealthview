// Where the mailboxes of the usual providers are read (IMAP over TLS), and which password another app needs there.
import { LINKS } from './links';

export interface MailProvider {
  name: string;
  host: string;
  /** What the provider wants for another app. app: a password made for it; mail: the one of the mailbox itself. */
  password: 'app' | 'mail';
  /** Where it is made, and what the provider calls it, for somebody who looks for it. */
  help: { url: string; text: string };
  /** The name to sign in with is the part before the @. */
  shortUser?: boolean;
}

const PROVIDERS: { domains: RegExp; provider: MailProvider }[] = [
  { domains: /^(gmail|googlemail)\.com$/, provider: { name: 'Gmail', host: 'imap.gmail.com', password: 'app', help: { url: LINKS.gmailPassword.url, text: 'Google calls it App password. It needs 2-Step Verification.' } } },
  { domains: /^gmx\.(ch|net|de|at)$/, provider: { name: 'GMX', host: 'imap.gmx.net', password: 'app', help: { url: LINKS.gmxPassword.url, text: 'GMX calls it App-Passwort. Also allow POP3 and IMAP in the settings of your mails there.' } } },
  { domains: /^web\.de$/, provider: { name: 'WEB.DE', host: 'imap.web.de', password: 'mail', help: { url: LINKS.webdeImap.url, text: 'Allow IMAP in the settings of your mails there first.' } } },
  { domains: /^(icloud|me|mac)\.com$/, provider: { name: 'iCloud', host: 'imap.mail.me.com', password: 'app', shortUser: true, help: { url: LINKS.icloudPassword.url, text: 'Apple calls it App-Specific Password, under Sign-In and Security.' } } },
  { domains: /^(yahoo\.(com|de|fr|it|ch|co\.uk)|ymail\.com)$/, provider: { name: 'Yahoo', host: 'imap.mail.yahoo.com', password: 'app', help: { url: LINKS.yahooPassword.url, text: 'Yahoo calls it app password.' } } },
  { domains: /^(bluewin|bluemail)\.ch$/, provider: { name: 'Bluewin', host: 'imaps.bluewin.ch', password: 'mail', help: { url: LINKS.bluewinPassword.url, text: 'It is the e-mail password from My Swisscom, not the one of your Swisscom login.' } } },
  { domains: /^fastmail\.(com|fm)$/, provider: { name: 'Fastmail', host: 'imap.fastmail.com', password: 'app', help: { url: LINKS.fastmailPassword.url, text: 'Fastmail calls it app password.' } } },
];
/** Microsoft lets other apps in only through its own sign-in, no password works. */
const NO_PASSWORD = /^(outlook|hotmail|live|msn|passport)\.[a-z.]+$/;
export const NO_PASSWORD_TEXT = 'Outlook.com and Hotmail do not work here: Microsoft no longer lets other apps read a mailbox with a password. A free mailbox at another provider does.';

const domainOf = (address: string) => /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(address.trim())?.[1]?.toLowerCase() ?? null;

/** Null: no address. known null: another provider, whose server the user enters. */
export function mailProviderOf(address: string): { known: MailProvider | null; refused: boolean } | null {
  const domain = domainOf(address);
  if (!domain) return null;
  return { known: PROVIDERS.find((item) => item.domains.test(domain))?.provider ?? null, refused: NO_PASSWORD.test(domain) };
}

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
  { domains: /^(gmail|googlemail)\.com$/, provider: { name: 'Gmail', host: 'imap.gmail.com', password: 'app', help: { url: LINKS.gmailPassword.url, text: 'Google calls this an app password. It requires 2-Step Verification.' } } },
  { domains: /^gmx\.(ch|net|de|at)$/, provider: { name: 'GMX', host: 'imap.gmx.net', password: 'app', help: { url: LINKS.gmxPassword.url, text: 'GMX calls this an App-Passwort. Also enable POP3 and IMAP in your email settings there.' } } },
  { domains: /^web\.de$/, provider: { name: 'WEB.DE', host: 'imap.web.de', password: 'mail', help: { url: LINKS.webdeImap.url, text: 'First enable IMAP in your email settings there.' } } },
  { domains: /^(icloud|me|mac)\.com$/, provider: { name: 'iCloud', host: 'imap.mail.me.com', password: 'app', shortUser: true, help: { url: LINKS.icloudPassword.url, text: 'Apple calls this an app-specific password. You\'ll find it under Sign-In and Security.' } } },
  { domains: /^(yahoo\.(com|de|fr|it|ch|co\.uk)|ymail\.com)$/, provider: { name: 'Yahoo', host: 'imap.mail.yahoo.com', password: 'app', help: { url: LINKS.yahooPassword.url, text: 'Yahoo calls this an app password.' } } },
  { domains: /^(bluewin|bluemail)\.ch$/, provider: { name: 'Bluewin', host: 'imaps.bluewin.ch', password: 'mail', help: { url: LINKS.bluewinPassword.url, text: 'Use the email password from My Swisscom, not your Swisscom login password.' } } },
  { domains: /^fastmail\.(com|fm)$/, provider: { name: 'Fastmail', host: 'imap.fastmail.com', password: 'app', help: { url: LINKS.fastmailPassword.url, text: 'Fastmail calls this an app password.' } } },
];
/** Microsoft lets other apps in only through its own sign-in, no password works. */
const NO_PASSWORD = /^(outlook|hotmail|live|msn|passport)\.[a-z.]+$/;
export const NO_PASSWORD_TEXT = 'Outlook.com and Hotmail don\'t work here: Microsoft no longer lets other apps access a mailbox with a password. Use a free mailbox from another provider.';

const domainOf = (address: string) => /^[^\s@]+@([^\s@]+\.[^\s@]+)$/.exec(address.trim())?.[1]?.toLowerCase() ?? null;

/** Null: no address. known null: another provider, whose server the user enters. */
export function mailProviderOf(address: string): { known: MailProvider | null; refused: boolean } | null {
  const domain = domainOf(address);
  if (!domain) return null;
  return { known: PROVIDERS.find((item) => item.domains.test(domain))?.provider ?? null, refused: NO_PASSWORD.test(domain) };
}

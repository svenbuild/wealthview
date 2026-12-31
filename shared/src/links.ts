// Every page outside that the app sends the user to, in one place: providers move their pages. `npm run links` asks each
// of them. `checked`: the day somebody last looked whether the page (or the help that names it) is still the right one.

export interface OutsideLink {
  url: string;
  checked: string;
  /** Where the provider itself names this page or its menus, when it opens only after a login. */
  source?: string;
}

export const LINKS = {
  krakenKeys: { url: 'https://pro.kraken.com/app/settings/api', checked: '2026-12-31', source: 'https://docs.kraken.com/exchange/guides/rest/api-keys' },
  revolutX: { url: 'https://exchange.revolut.com/', checked: '2026-12-31', source: 'https://github.com/revolut-engineering/revolut-x-api' },
  revolut: { url: 'https://app.revolut.com/', checked: '2026-12-31', source: 'https://help.revolut.com/help/profile-and-plan/managing-my-account/account-statement-per-chosen-currency/' },
  enableBankingLogin: { url: 'https://enablebanking.com/sign-in/', checked: '2026-12-31', source: 'https://enablebanking.com/docs/api/quick-start' },
  enableBankingApps: { url: 'https://enablebanking.com/cp/applications', checked: '2026-12-31', source: 'https://enablebanking.com/docs/api/linked-accounts/' },
  raiffeisen: { url: 'https://ebanking.raiffeisen.ch/', checked: '2026-12-31', source: 'https://www.raiffeisen.ch/rch/de/hilfe-und-kontakt/e-banking.html' },
  finanzenInvest: { url: 'https://mein.finanzen-zero.net/', checked: '2026-12-31', source: 'https://www.finanzeninvest.de/fakten/' },
  ledgerKey: { url: 'https://support.ledger.com/article/6275459128989-zd', checked: '2026-12-31' },
  trezorKey: { url: 'https://trezor.io/learn/supported-assets/bitcoin/what-is-a-public-key-xpub', checked: '2026-12-31' },
  onekeyKey: { url: 'https://help.onekey.so/en/articles/11461155-export-public-private-keys-in-onekey-app', checked: '2026-12-31' },
  etherscanKeys: { url: 'https://etherscan.io/apidashboard', checked: '2026-12-31', source: 'https://docs.etherscan.io/set-up-your-api-key' },
  blockscoutKeys: { url: 'https://dev.blockscout.com/', checked: '2026-12-31', source: 'https://docs.blockscout.com/devs/dev-portal' },
  gmailPassword: { url: 'https://myaccount.google.com/apppasswords', checked: '2026-12-31' },
  gmxPassword: { url: 'https://hilfe.gmx.net/sicherheit/2fa/anwendungsspezifisches-passwort.html', checked: '2026-12-31' },
  webdeImap: { url: 'https://hilfe.web.de/pop-imap/imap/imap-serverdaten.html', checked: '2026-12-31' },
  icloudPassword: { url: 'https://account.apple.com', checked: '2026-12-31' },
  yahooPassword: { url: 'https://login.yahoo.com/account/security', checked: '2026-12-31' },
  bluewinPassword: { url: 'https://www.swisscom.ch/de/privatkunden/hilfe/e-mail/einrichten.html', checked: '2026-12-31' },
  fastmailPassword: { url: 'https://www.fastmail.com/help/articles/360058752854/app-passwords/', checked: '2026-12-31' },
  openaiKeys: { url: 'https://platform.openai.com/api-keys', checked: '2026-12-31' },
  anthropicKeys: { url: 'https://platform.claude.com/keys/api-keys', checked: '2026-12-31' },
  ictax: { url: 'https://www.ictax.admin.ch/extern/de.html#/xml', checked: '2026-12-31' },
} as const satisfies Record<string, OutsideLink>;

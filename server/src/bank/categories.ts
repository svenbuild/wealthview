// What money at the bank was spent on. Fixed rules on the name of the shop, here and nowhere else: chains and services
// everybody knows, and words shops have in their name. What the user picks for a shop (db/repo/categories.ts) goes first.
import type { BankParty } from '@wealthview/shared';

/** In the order they are listed. */
export const CATEGORIES = [
  { id: 'food', name: 'Food and drink' },
  { id: 'transport', name: 'Transport' },
  { id: 'shopping', name: 'Shopping' },
  { id: 'subscriptions', name: 'Subscriptions' },
  { id: 'leisure', name: 'Leisure' },
  { id: 'fixed', name: 'Fixed costs' },
  { id: 'people', name: 'To people' },
  { id: 'cash', name: 'Cash' },
  { id: 'other', name: 'Other' },
] as const;
type CategoryId = (typeof CATEGORIES)[number]['id'];

/** Money sent to an exchange or a broker: no spending. */
const INVESTING = /kraken|payward|capital\.?com|coinbase|binance|bitpanda|swissquote|degiro|trade republic|finan(zen|ce) zero|\brelai\b|sparplan/i;

/** The first that fits. Words that must stand alone have \b. */
const RULES: [CategoryId, RegExp][] = [
  ['food', /uber eats|just ?eat|eat\.ch|lieferando|smood/i],
  ['subscriptions', /netflix|spotify|disney|youtube|openai|chatgpt|anthropic|claude|patreon|apple\.com|icloud|google one|github|cloudflare|hetzner|netcup|infomaniak|hostpoint|cyon\.ch|ovh|ionos|digitalocean|bitwarden|1password|raycast|setapp|notion|evernote|dropbox|tradingview|adobe|microsoft|x corp|discord|incogni|deleteme|nordvpn|surfshark|mullvad|proton|threema|telegram|zoom\.us|subscri|membership|\babo\b|\besim\b/i],
  ['leisure', /kino|cinema|path[eé]|theater|museum|\bzoo\b|festival|openair|olma|\bmuba\b|\bluga\b|\bbea expo|z[uü]spa|comptoir suisse|\bclub\b|party|konzert|ticket(corner|park|master|\b)|geoguessr|chess\.com|duolingo|mannschaft|training center|eventfrog|steamgames|playstation|nintendo|xbox|clash of|brawl|candy crush|fortnite|roblox|riot games|(theme|fun|water|skills|freizeit|europa|holiday|heide|siam|hansa) ?park\b|therme|heilbad|wellness|\bspa\b|sport|fitness|kartbahn|bowling|\bski\b|bergbahn|alpamare|aquabasilea|legoland|disneyland|phantasialand|connyland|hotel|hostel|airbnb|booking\.com|verein|musikgesellschaft|gugge|jungwacht|pfadi|cevi\b|turnverein|lotto|swisslos/i],
  ['transport', /\bsbb\b|\bcff\b|easyride|\bfernverkehr|\bdb vertrieb|postauto|ostwind|\bzvv\b|\btnw\b|\bbernmobil|\bvbl\b|\btpg\b|mobilis|unireso|a-welle|passepartout|\btaxi\b|\buber\b|\bbolt\b|parking|parkhaus|tankstelle|\bshell\b|\bbp\b|\bavia\b|agrola|socar|migrol\b|ryanair|easyjet|\bswiss air|edelweiss air|lufthansa|flixbus|\bdott\b|\blime\b|\bvoi\b|mobility|logpay|autobahn|vignette/i],
  ['food', /\bavec\b|\bcoop|migros|migrolino|denner|\baldi\b|\blidl\b|\bvolg\b|\bspar\b|\blandi\b|\brewe\b|edeka|selecta|kiosk|mc ?donald|burger|\bbk\b|subway|\bkfc\b|starbucks|dieci|domino'?s|pizz|kebab|d[oö]ner|imbiss|\bgrill|restaurant|ristorante|\bristo\b|\brte\b|gastro|b[aä]ck(er)?ei|baeckerei|bre[zt]z?el|metzgerei|konditorei|caf[eé]|kaffee|coffee|tea house|bistro|bar\b|\bpub\b|\bfood\b|\bfast fo|mexican|drink|getr(ä|ae)nke|gelat|\bglace\b|cr[eê]pe|supermerca|supermarkt|supermarket|bakery|bread|steak|schnitzel|autogrill|kantine|mensa|spirits|distillery/i],
  ['shopping', /digitec|galaxus|interdiscount|zalando|amazon|aliexpress|\btemu\b|shein|brack|media ?markt|\bh&m\b|\bhm\b|\bzara\b|bershka|new ?yorker|manor|\bjumbo\b|bauhaus|\bikea\b|decathlon|ochsner|notino|coiffe?ure?|apotheke|drogerie|pharma|parfum|ricardo|\bebay\b|onlineshop|\bshop\b|\bstore\b|boutique|\bottos\b|headshop|\bvape|tabak|jelmoli|globus|\blego\b/i],
  ['fixed', /sunrise|swisscom|\bsalt\b|yallo|wingo|versicherung|insurance|\bcss\b|helsana|swica|concordia|assura|sanitas|\bmiete\b|steuer|serafe|\baxa\b|mobiliar|krankenkasse|gemeinde|berufs/i],
  ['subscriptions', /^google\b/i],
];

/** Another account of one's own at the same bank: moved, not spent. */
export const isOwnBank = (party: BankParty) => /\brevolut\b/i.test(party.name);

export const isInvesting = (party: BankParty) => INVESTING.test(party.name);

/** The category of a shop or person, from its name, else from how it was paid. */
export function categoryOf(party: BankParty | null, note: string | null): CategoryId {
  if (!party) return 'other';
  if (party.by === 'cash') return 'cash';
  // TWINT writes "Einkauf" for a shop; anything else goes to a person. So does what Revolut sends "To" somebody.
  if (/^(Zahlung|Überweisung) TWINT |^To /.test(note ?? '')) return 'people';
  const rule = RULES.find(([, words]) => words.test(party.name));
  if (rule) return rule[0];
  return party.by === 'standing' || party.by === 'bill' ? 'fixed' : 'other';
}

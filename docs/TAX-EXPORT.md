# Tax export

More > Taxes creates the **Steuerauszug** (PDF, German) and a CSV of every entry for a private person's Swiss tax
return, one set per tax year. Taxpayers issue it themselves for their own holdings, so there is no app name, logo or
color anywhere in the PDF, the CSV or the file names (`Steuerauszug_Krypto_<year>.pdf`,
`Transaktionen_Krypto_<year>.csv`). Code: `server/src/tax/` (report, Kursliste, PDF, CSV, taxpayer), routes in
`server/src/api/routes/tax.ts`, page in `web/src/pages/tax/` (this page is in German, the rest of the app in English).
`npx tsx server/src/tax/writeDemoPdf.ts` writes the demo document (made-up taxpayer "Hans Muster") and the CSV to
`artifacts/tax-export/`; `--blank` leaves the taxpayer empty.

## What a canton expects (St. Gallen as the example, from official sources, November 2026)

- **Form:** "Formular 2, Wertschriften- und Guthabenverzeichnis / Rückerstattungsantrag Verrechnungssteuer" 2025
  ([Formular 2](https://www.sg.ch/content/dam/sgch/steuern-finanzen/steuern/formulare-und-wegleitungen/einkommens-und-vermoegenssteuer/2025-hs/Formular_2_NP_2025_HA.pdf)).
  Columns as printed: "Code", "Nennwert/ Stückzahl", "IBAN-Nr. (Konto-Nr.) Valoren-Nr.", "Bezeichnung der
  Vermögenswerte mit Zinssatz in %", "Datum" (Zugang Kauf Eröffnung / Abgang Verkauf Saldierung), "Steuerwert am
  31. Dezember 2025 bzw. am Ende der Steuerpflicht" ("in % oder pro Stk." and "Total Fr.") and "Bruttoertrag 2025",
  "A Werte mit Verrechnungssteuerabzug" / "B Werte ohne Verrechnungssteuerabzug". The codes (G, N, E, S, BP, BG) are for
  business assets, usufruct, inheritance, gifts and holdings of 10 % or more. None of them applies to private crypto, so
  the Code column stays empty.
- **Where the totals go:** the form says "zu übertragen in die Steuererklärung: Seite 4 Ziffer 30.1" (Steuerwert) and
  "Seite 2 Ziffer 4.1" (Bruttoertrag A + B). Hauptformular: "30.1 Wertschriften und Guthaben", "4.1 aus Wertschriften
  und Guthaben" ([Formular 1](https://www.sg.ch/content/dam/sgch/steuern-finanzen/steuern/formulare-und-wegleitungen/einkommens-und-vermoegenssteuer/2025-hs/Formular_1_NP_2025_HA.pdf)).
- **A self-made list is allowed:** "Die totalisierten Werte allenfalls selbsterstellter Verzeichnisse sind in das
  Wertschriften- und Guthabenverzeichnis zu übertragen. Das eigene Verzeichnis ist zusammen mit dem Formular 2
  einzureichen." Column A is only for income "wo die Verrechnungssteuer mit 35% abgezogen worden ist", column B for
  income not subject to it; foreign currencies are converted at the ESTV year-end rate
  ([Wegleitung NP 2025](https://www.sg.ch/content/dam/sgch/steuern-finanzen/steuern/formulare-und-wegleitungen/einkommens-und-vermoegenssteuer/2025-hs/Wegleitung_NP_2025.pdf),
  pp. 35 to 37 and 40; p. 35 names cryptocurrencies explicitly).
- **Crypto page** ([sg.ch/kryptowaehrungen](https://www.sg.ch/steuern-finanzen/steuern/kryptowaehrungen.html)): holdings
  "können in der Regel mit einem Ausdruck der Jahresendbestände im «Wallet» belegt werden"; staking income is declared
  "pro Währung im Wertschriftenverzeichnis in der Rubrik B", at its value on the day of the claim; a coin not in the
  Kursliste is valued "zum Jahresendkurs derjenigen Handelsplattform …, über welche die Kaufs- und Verkaufstransaktionen
  ausgeführt werden" or, if there is no rate at all, at the purchase price in CHF. In E-Tax SG, the kind is
  "Kassenobligationen, Termingeldkonti, übriges Guthaben".
- **ESTV:** the Kursliste values are "in der Regel die Schlusskurse des letzten Börsentages des Monats Dezember"
  ([ICTax](https://www.estv.admin.ch/de/kurslisten-ictax)). Arbeitspapier Kryptowährungen (14.12.2021) p. 4: coins are
  valued at the "Verkehrswert" at the end of the tax period; footnote 3: for coins without an ESTV value "kann der
  Marktwert einer der führenden Handelsplattformen verwendet werden"; staking (p. 5) is "Ertrag aus beweglichem
  Vermögen" at its value "im Zeitpunkt des Zuflusses"; private capital gains are tax-free
  ([Arbeitspapier](https://www.estv.admin.ch/dam/de/sd-web/HgzNhzz7q7YD/dbst-arbeitspapier-kryptowaehrungen-de.pdf)).
- **Bank statements:** the usual title is "Steuerauszug" (also "Steuerverzeichnis"). A bank's statement starts with a
  "Zusammenfassung" (Steuerwert, Bruttoertrag A and B) whose totals are "ins Wertschriftenverzeichnis der Steuererklärung zu
  übertragen und mit diesem Steuerauszug zu dokumentieren" ([Zuger KB, Erläuterungen zum
  Steuerauszug](https://www.zugerkb.ch/docs/default-source/broschueren/erlaeuterungen-steuerauszug.pdf)). No complete public
  sample of a bank's statement was found.

### eCH-0196 (E-Steuerauszug): not produced, on purpose

- Current version [2.2.0](https://www.ech.ch/de/ech/ech-0196/2.2.0) (7 June 2022); 2.3.0 is "In Arbeit", with no
  documents yet.
- **No cryptocurrencies:** `securityCategory` only allows BOND, COINBULL, CURRNOTE, DEVT, FUND, LIBOSWAP, OPTION, OTHER,
  SHARE; `currency` has at most 3 characters; the documents never mention crypto.
- **For financial institutions:** the [main document](https://www.ech.ch/sites/default/files/dosvers/hauptdokument/STAN_d_DEF_2022-06-07_eCH-0196_V2.2.0_E-Steuerauszug_.pdf)
  describes statements "von den Finanzinstituten"; the statement id and the page barcode contain an organization number
  (clearing number or UID), and an embedded signature requires "ein gültiges Zertifikat des Finanzinstituts". The
  barcodes are CODE128C per page plus the zlib-compressed XML as PDF417 Structured Append
  ([barcode guide](https://www.ech.ch/sites/default/files/dosvers/beilagen/BEIL2_d_DEF_2022-06-07_eCH-0196_V2.0.0_Barcode%20Generierung%20-%20Technische%20Wegleitung.pdf)).
- E-Tax SG imports bank statements (Wegleitung p. 36); no official source says that it accepts one made by a private
  person.
- **Decision:** a private person cannot issue a standard-compliant eCH-0196 statement for crypto (no category, no
  institution number), and a look-alike would be non-standard. St. Gallen accepts a self-made list as an attachment,
  with its totals entered in Formular 2, and that is what this document is. Revisit this when eCH-0196 adds crypto
  (2.3.0).

## Funds, shares and accounts (checked 2026-12-31)

The Taxes page ends with a separate list, `server/src/tax/bankList.ts`: every fund and share at a bank or broker with its
ISIN, units at 31.12. 24:00 Swiss time, tax value and taxable income, and every account with its balance and the interest
credited. It helps with filling in the Wertschriftenverzeichnis and is not a document in its own right: it is not in the
PDF or the CSV, and its amounts are not in the totals of the Steuerauszug.

- **What to declare** ([Wegleitung NP 2025](https://www.sg.ch/content/dam/sgch/steuern-finanzen/steuern/formulare-und-wegleitungen/einkommens-und-vermoegenssteuer/2025-hs/Wegleitung_NP_2025.pdf),
  from p. 37): foreign securities follow the same rules as Swiss ones, with the gross income in CHF before withholding
  tax; listed ones are valued by the Kursliste, others by the bank's documents, which are submitted with the return. "Als
  Einkünfte aus kollektiven Kapitalanlagen gelten sowohl die ausbezahlten als auch die zurückbehaltenen Erträge von ...
  Thesaurierungsfonds": an accumulating fund has taxable income even though nothing was paid out. Foreign securities and
  accounts abroad go to column B. Interest above CHF 200 per account and year goes to column A, with the amount before
  the 35 % is deducted. "Selbst errechnete Zinsen dürfen nicht eingetragen werden": the bank's statement counts. Foreign
  withholding tax that cannot be reclaimed: form DA-1, only above CHF 100 in total.
- **German broker:** finanzen.net zero (Finanzen Invest, custody at Baader Bank) accepts customers living in Switzerland,
  but mentions a yearly tax statement only for people taxable in Germany. No Swiss Steuerauszug from it was found, so the
  units and the euro clearing account are entered by hand, with the broker's year-end statement as proof.
- **What the Kursliste has for an ISIN:** `<fund isin=...>` and `<share isin=...>` with `<yearend taxValueCHF>` and one
  `<payment paymentValueCHF exDate paymentDate>` per income payment, including the retained income of accumulating funds
  (2025: 79,245 of 101,883 funds and 9,765 of 9,791 shares have a tax value). It is read for the ISINs the app holds or
  has held. If a security was bought after the list was loaded, the list has to be loaded again, and the page says so.
- **Income:** the sum of each payment times the units held before its ex-date (if there is none: at the end of the
  payment day). Capital gains (`capitalGain="1"`) and deleted payments are left out. A payment that has no value yet
  (`undefined="1"`) makes the income "offen". If a tax value is more than 25 % off the app's own price, neither the value
  nor its income is used.
- **Balance of an account:** what the bank had booked by 31 December, going by the day on its statement (Raiffeisen
  "Booked At", Revolut `booking_date`), not by the time of a card payment, which can be days earlier. A Revolut bonus
  (`REWARD`) is not interest and is listed separately.
- **Broker:** units and cash are worked out from the savings plan and marked "geschätzt", unless the broker stated them
  (a file with positions, the cash entered in the settings) and nothing was booked between that day and the end of the
  year.
- **Splits:** the app counts in today's shares. If the Kursliste value is above the app's year-end price by the factor of a common
  split (2, 3, ... 10, ... 100; within 3 %), the shares have been split since then: units and income are shown as they were at the
  time, as on the broker's statement.
- **Verrechnungssteuer:** if the dividend received is 65 % of the income according to the Kursliste, the row says column
  A.
- **Without the Kursliste:** the app uses its last price of the year and the dividends it has booked, as they were
  credited.

## Papers of a year

The health insurance bill, the salary statement and any other document, filed by tax year
(`server/src/tax/documents.ts`, `web/src/pages/tax/Documents.tsx`): PDF, JPG, PNG and HEIC up to 20 MB, at most 100 per
year, also for the next year and for years without entries. The file type is determined by the first bytes.

- Each file is sealed with the master key and stored in the database (`tax_document_file`), so every backup contains it. Without
  the master key it cannot be opened. A deleted file disappears from the database at once, and from the backups as they are
  replaced.
- It is served only to a signed-in user, is never cached, and comes with a policy that prevents anything in it from
  loading or running.
- `Steuern_<year>.zip` contains the documents under clear names (`Krankenkasse_2026.pdf`) and, once the year is over,
  the Steuerauszug, the transactions and the list of funds, shares and accounts (CSV).
- The file names are as private as the files themselves: they never appear in a log, a message or the feed.
- In the Android app, downloads are saved to the phone's Downloads folder and open from there (`Downloads.kt`, since
  1.0.52).

## Taxpayer details

Name, Vorname, Adresse, PLZ/Ort and an optional AHV-Nr. or Steuer-Nr., entered once on the Taxes page (`PUT
/api/tax/person`), stored in the setting `tax_person` on the server (never in the repository; request bodies are not
logged), used only for the header of the Steuerauszug. Empty fields are printed as blank lines to fill in by hand.
Privacy mode masks them on the page. The request must contain all five fields (sending all five empty deletes the
setting), each a single line of at most 60 characters that Helvetica can print (Latin-1; "Ł" is refused with a German
message).

## The ESTV Kursliste

- **What:** the official tax values at 31.12. of each year, published by ESTV through ICTax: "in der Regel die
  Schlusskurse des letzten Börsentages des Monats Dezember" (<https://www.estv.admin.ch/de/kurslisten-ictax>).
- **Access without a key** (the ICTax web app's own calls, base `https://www.ictax.admin.ch/extern/api`):
  1. `GET /authentication/session.json`: a session cookie and `data.csrfToken`.
  2. `POST /xml/xmls.json` with `X-CSRF-TOKEN`, the cookie and `{"year": 2025}`: the exports for the year
     (`exportType.shortName` such as `THIRD.INIT.220` = full list, schema 2.2.0; `THIRD.DELTA.*` = changes only).
  3. `GET /xml/download/{exportFile.id}/{exportFile.fileHash}/{fileName}`: `kursliste_<year>.zip` (2025: 42 MB, the XML
     inside 409 MB, ISO-8859-1). Ids and hashes change with every new export, so they are always read in step 2.
  The server takes the newest full export. It unpacks it once just to check the CRC and sizes of the zip entry, then
  unpacks it again to read it (about 10 s in total, 130 MB memory; linear, in slices that give other requests a turn; a
  tag that is malformed or longer than 64 KB ends the read). Once every check has passed (year, complete file, values
  present), it keeps only the extracted values, in the table `kursliste` (one row per year: source
  address, time, coins, currencies, held funds and shares). The file itself is not kept. Host `www.ictax.admin.ch` is on the allowlist; the calls go through `RateLimitedHttp` (bucket
  `ictax`, one call per 2 s) and only when the user presses "ESTV-Kursliste laden".
- **Manual path:** the same zip can be downloaded from <https://www.ictax.admin.ch/extern/en.html#/xml> and uploaded on
  the Taxes page (`POST /api/tax/:year/kursliste`, body `application/zip`, the only non-JSON body the server accepts).
- **Format:** a coin is `<currencyNote securityType="CURRNOTE.TOKEN" securityAppendix="BTC" securityName="Bitcoin"
  valorNumber="..."><yearend quotationType="PIECE" taxValueCHF="..."/></currencyNote>` (no value: `undefined="1"`);
  a currency is `<exchangeRateYearEnd currency="USD" year="2025" denomination="1" value="0.79225"/>` (CHF per
  `denomination` units, JPY per 100). 2025: 82 coins with a value, 166 currencies. Test sample with the real structure
  and made-up values: `server/src/tax/__fixtures__/kursliste-sample.xml`.
- **When:** the first year-end values appear on 1 January of the next year and are updated several times during that
  year. The file for the current year exists but has no year-end values yet; the page then says "Noch nicht
  veröffentlicht".
- **Terms:** ICTax shows "Copyright SIX Financial Information and its suppliers. All rights reserved. Distribution and
  use of any kind by third parties is prohibited." The app fetches the list only for the owner's own tax return on their
  own server and passes nothing on; real values never go into the repository (the test sample is made up).

## Matching coins

Fiat is matched by currency code (CHF is 1). A coin is matched by its symbol; if several Kursliste coins share that symbol, the
name must narrow them down to one. The value found must be within 25 % of the app's own price of 31.12., otherwise it is assumed
to belong to another coin with the same symbol (e.g. Kraken's RON). Without an app price the name must match: equal names, a known
alias (XBT), or an app name that is just the symbol (Kraken stores Bitcoin as "BTC"); this never applies to a token contract.
Anything not matched is valued at the app's market price of 31.12. and marked "Marktkurs 31.12." in the document; the
Erläuterungen name the source of that price. Rate, day and source come from one stored daily close (31.12. or the last day before
it; never a live quote or a price kept only for the charts): Binance, Kraken or Revolut X market data, CoinGecko, or the USD peg
of a stablecoin (for a currency: the ECB reference rate), since St. Gallen asks for the rate of a trading platform. A close older
than the last days of the year is printed with its date ("Marktkurs 01.03.2025") and flagged for checking. A holding without any
rate is valued at its purchase price in CHF (the engine's average cost of the quantity, as ESTV and St. Gallen require; inflows
without a value count as 0, which the Erläuterungen state) and marked "Kaufpreis"; that price is the same across all accounts of a
provider. A cost of 0 means unknown (a deposit without any value): the holding is then marked "kein Kurs", has no value and is not
in the total. All of these are listed on the Taxes page under "Vor dem Einreichen prüfen" (hidden assets too).

## The year and the figures

- The tax year is 1 January 00:00 to 31 December 24:00 **Swiss time** (Europe/Zurich), not UTC: every list, total and
  count in the document and the CSV uses these bounds (`server/src/tax/year.ts`).
- Holdings at 31.12. 24:00 come from the engine's own replay, stopped before the first step at or after that moment
  (`beforeStep` observer), so they match the app's quantities; a transfer sent before the end of the year and received
  after it is listed as "In transit". The app's own days are UTC days, so its 31.12. differs only by entries between
  00:00 and 01:00 Swiss time on 1 January (tested in `report.test.ts`).
- Income: the engine's income flows for entries in the year, at their CHF value when received (the app's figures).
- Entries: every entry of the year per provider, including ignored ones, which are marked (counts match the database).
- Values of entries: quantity x the app's CHF price of the day, as on the Transactions page. An activity line shows the
  app's value for its transaction: a trade is valued as on the Trades page (manual value, reported quote, otherwise one
  side priced the way the engine does it; this also covers a single trade leg whose other side is missing or ignored),
  any other entry at its manual or reported value, otherwise at its market value.
- One rounding rule for the PDF and the CSV: CHF to the cent, decimal half up (`roundCents`: 2.675 is 2.68, 100 USD at
  0.79225 is 79.23; rate x quantity in decimals). Every total is the sum of the rounded rows above it (`printedSum`),
  like a bank statement; a folded row (many receipts or buys in one month) adds up its exact values and is rounded once.
  The income total can therefore differ from the app's unrounded sum by a few cents.
- Values per unit (PDF and CSV): as many decimals as are needed for rate x quantity to round to the row's printed value,
  up to the rate's own precision; a Kursliste rate in the holdings is printed as published, the same on every row.

## The document (Steuerauszug)

A4, Helvetica, black and gray only, laid out like a bank's tax statement; tables continue on the next page with their
column titles repeated. Running header from page 2: title, Steuerjahr and Stichtag, the taxpayer (name, AHV-Nr. or
Steuer-Nr.). Footer on every page: "Erstellt am TT.MM.JJJJ" and "Seite X von N". Amounts are in CHF, formatted as
`1'234.56`, with the currency in the column titles. The text is entirely in German, except for proper names (providers,
coins, tickers).

1. **Page 1:** taxpayer (left, like a letter address), Steuerjahr, Stichtag, Steuerperiode, Erstellt am, AHV-Nr. /
   Steuer-Nr., Währung (right); title "Steuerauszug <year> – Kryptowährungen"; "Zusammenfassung" per depot or wallet
   (Steuerwert, Bruttoertrag A = 0.00, Bruttoertrag B, total); "Übertrag ins Wertschriften- und Guthabenverzeichnis
   (Formular 2)" with the form's own column titles and the line "Kryptowährungen gemäss Steuerauszug <year>", and the
   Ziffern 30.1 and 4.1; "Inhalt" with page numbers.
2. **Vermögen per 31.12.:** one table per depot or wallet with the columns of Formular 2: Valoren-Nr., Bezeichnung,
   Anzahl, Steuerwert pro Stück, Steuerwert Total, Bruttoertrag B (income of the year per currency, as St. Gallen
   requires) and Kursquelle ("ESTV-Kursliste", "Marktkurs 31.12." or "Kaufpreis"). Total per depot, then the grand
   total. Coins in transit at the end of the year get their own block, "Unterwegs zwischen eigenen Konten". Cash has two
   decimals.
3. **Erträge:** per provider and coin, every receipt (grouped by month if there are four or more, all with a value) with
   date, quantity, rate and Bruttoertrag B; totals per coin, provider and year.
4. **Erläuterungen:** Gegenstand (self-made from the providers' data), Bewertung per Stichtag, Bewertung mit dem Marktkurs (with
   the source per coin) and mit dem Kaufpreis (only if there are any), Erträge (column B, no Verrechnungssteuer), Kapitalgewinne
   (tax-free, Art. 16 Abs. 3 DBG, Art. 7 Abs. 4 lit. b StHG, not shown), Rundung, Zeitangaben (Swiss time), Datenquellen per
   provider, Übertrag am Stichtag (only if coins are in transit), Anhang und CSV-Datei (the CSV's per-entry market values can
   differ from a trade's value in the appendix).
5. **Anhang: Transaktionen:** per provider and month, one line per transaction (Kauf, Verkauf, Tausch with its fees;
   Einzahlung, Auszahlung, Übertrag zwischen eigenen Konten, Ertrag, Gebühr, Interne Umbuchung, Korrektur; four or more
   similar lines in a month are folded into one, but never transfers; moves within one account that net to zero are left
   out; if there are several accounts, each line names its account). A transaction is listed in the month of its first
   entry, followed by month totals (Transaktionen, Käufe, Verkäufe, Gebühren: sums of the month's printed lines) and the
   provider's total. A table that continues on the next page repeats its title and the current month, marked
   "(Fortsetzung)".

What to check before submitting it (no Kursliste, coins without a rate, unvalued income, transfers to review, incomplete
history) is listed on the Taxes page ("Vor dem Einreichen prüfen"), not in the document.

## The CSV

Every entry of the year, one per line, for Excel with Swiss settings: UTF-8 with a byte order mark, `;` between fields, CRLF,
numbers with a decimal point and no thousands separators, CHF with two decimals. Columns: Datum (TT.MM.JJJJ HH:MM, Swiss time),
Anbieter, Konto, Art (in German; a trade leg is labeled Kauf/Verkauf/Tausch like its transaction), Bezeichnung, Anzahl, Kurs
CHF, Wert CHF (a trade leg at its market value; any other entry at the app's value, with a manual or reported value taking
precedence, so the income lines add up to Bruttoertrag B), Gebühr CHF, Gegenkonto, Berücksichtigt (Ja/Nein), Transaktions-Hash,
Bemerkung, Buchungs-ID.

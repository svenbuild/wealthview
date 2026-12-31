// Invented Raiffeisen files and mails for the tests, in the bank's own format.
export const IBANS = { private: 'CH1111111111111111111', savings: 'CH2222222222222222222', funds: 'CH3333333333333333333' };
export const NAMES = { private: 'Alltag', savings: 'Sparen', funds: 'Fonds' };
export const CONFIG = {
  accounts: [
    { name: NAMES.private, iban: 'CH11 1111 1111 1111 1111 1' },
    { name: NAMES.savings, iban: IBANS.savings },
    { name: NAMES.funds, iban: IBANS.funds },
  ],
  funds: [{ iban: IBANS.funds, name: 'Muster Fonds', valor: '1234567', quantity: '10', cost: "1'000" }],
};

export interface Line {
  day: string;
  text: string;
  amount: number;
  /** Further lines of the text, without an IBAN as in the bank's file. */
  more?: string;
}

/** A file of one account whose balance before the first line is `start`. */
export function csvOf(iban: string, start: number, lines: Line[]): Uint8Array {
  let cents = Math.round(start * 100);
  const rows = lines.flatMap(({ day, text, amount, more }) => {
    cents += Math.round(amount * 100);
    return [`${iban};${day} 00:00:00.0;${text};${amount};${cents / 100};${day} 00:00:00.0`, ...(more ? [`;;${more};;;`] : [])];
  });
  return Buffer.from(['IBAN;Booked At;Text;Credit/Debit Amount;Balance;Valuta Date', ...rows, ''].join('\r\n'), 'latin1');
}

export interface MailSpec {
  account: string;
  /** DD.MM.YYYY */
  day: string;
  /** HH:MM */
  time: string;
  amount: string;
  balance: string;
  text: string;
  out?: boolean;
}

export const mailOf = ({ account, day, time, amount, balance, text, out }: MailSpec) => ({
  subject: `Raiffeisen E-Banking - ${out ? 'Belastung wurde ausgelöst' : 'Gutschrift ist eingetroffen'}`,
  text: ['Guten Tag', '', `  Konto: Muster Konto "${account}"`, `  Neuer Saldo: ${balance} CHF (per ${day} ${time})`, '', '  Details:', `  Betrag: ${amount} CHF`, `  Buchungsdatum: ${day}`, `  Buchung: ${text}`, '', 'Freundliche Grüsse'].join('\n'),
});

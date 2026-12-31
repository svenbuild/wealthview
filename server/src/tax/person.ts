// The taxpayer's details for the head of the Steuerauszug: one setting (`tax_person`, JSON), entered once on the Taxes
// page. Kept on the server only and never logged.
import { TAX_ID_MAX_LENGTH, TAX_PERSON_MAX_LENGTH, type TaxPerson } from '@wealthview/shared';
import type { Db } from '../db/db';
import { deleteSetting, getSetting, setSetting } from '../db/repo/settings';
import { RequestError } from '../sync/index';
import { isPrintable } from './format';

const TAX_PERSON_SETTING = 'tax_person';
export const EMPTY_PERSON: TaxPerson = { lastName: '', firstName: '', address: '', postcodeCity: '', taxId: '' };
const FIELDS = Object.keys(EMPTY_PERSON) as (keyof TaxPerson)[];

export function readTaxPerson(db: Db): TaxPerson {
  const stored = getSetting(db, TAX_PERSON_SETTING);
  if (!stored) return { ...EMPTY_PERSON };
  const parsed = JSON.parse(stored) as Partial<TaxPerson>;
  return Object.fromEntries(FIELDS.map((field) => [field, typeof parsed[field] === 'string' ? parsed[field] : ''])) as unknown as TaxPerson;
}

/**
 * Checks and stores the details: an object with all five fields as single lines of at most TAX_PERSON_MAX_LENGTH
 * characters that the document's font can print (texts trimmed and normalized). All five empty removes the setting.
 */
export function saveTaxPerson(db: Db, body: unknown): TaxPerson {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new RequestError(400, 'Bitte die Angaben der steuerpflichtigen Person senden');
  const input = body as Record<string, unknown>;
  const person = { ...EMPTY_PERSON };
  for (const field of FIELDS) {
    const value = input[field];
    if (typeof value !== 'string') throw new RequestError(400, `Das Feld ${field} fehlt`);
    const text = value.normalize('NFC').trim();
    const longest = field === 'taxId' ? TAX_ID_MAX_LENGTH : TAX_PERSON_MAX_LENGTH;
    if (text.length > longest) throw new RequestError(400, `Höchstens ${longest} Zeichen in diesem Feld`);
    const unprintable = [...text].filter((char) => !isPrintable(char));
    if (unprintable.length > 0) throw new RequestError(400, `Diese Zeichen kann das PDF nicht drucken: ${[...new Set(unprintable)].map((char) => (char < ' ' ? '?' : char)).join(' ')}`);
    person[field] = text;
  }
  if (FIELDS.every((field) => person[field] === '')) deleteSetting(db, TAX_PERSON_SETTING);
  else setSetting(db, TAX_PERSON_SETTING, JSON.stringify(person));
  return person;
}

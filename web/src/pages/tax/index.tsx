// Taxes (docs/TAX-EXPORT.md): pick a tax year, keep its papers (Documents.tsx), load the ESTV Kursliste for it (fetched from ESTV or uploaded), see
// what to check, enter the taxpayer's details once, and download the Steuerauszug (PDF) and the
// transactions (CSV); last the list of funds, shares and accounts, which is not part of those. This feature is in German,
// like the document. The taxpayer's details and the amounts are hidden in privacy mode.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { LINKS, TAX_ID_MAX_LENGTH, TAX_PERSON_MAX_LENGTH, taxFileNames, type TaxBankList, type TaxPerson, type TaxSecurity, type TaxStatusResponse } from '@wealthview/shared';
import { ApiError, apiRequest, apiUrl } from '../../api/client';
import { useReloadOnRefresh } from '../../api/refresh';
import { useApi } from '../../api/useApi';
import { PageHeader, PageState } from '../../components/layout/Page';
import { Select } from '../../components/layout/Select';
import { ActionNote, ManagePage, StatusLabel, useAction, type StatusTone } from '../../components/manage/manage';
import { MASK, useAmountsHidden } from '../../components/privacy';
import { DataTable } from '../../components/tables/DataTable';
import { Value } from '../../components/Value';
import { SettingRow, SettingsGroup } from '../settings/Groups';
import { Documents } from './Documents';
import '../settings/settings.css';
import './tax.css';

/** While the server fetches the Kursliste, the status is asked again this often. */
const LOADING_POLL_MS = 3000;
const ICTAX_URL = LINKS.ictax.url;

/** The last completed tax year (the browser's clock; the server checks it in Swiss time). */
const lastYear = () => new Date().getFullYear() - 1;

const STATE: Record<TaxStatusResponse['kursliste']['state'], { tone: StatusTone; label: string }> = {
  loaded: { tone: 'ok', label: 'Geladen' },
  loading: { tone: 'busy', label: 'Wird von der ESTV geladen' },
  missing: { tone: 'off', label: 'Noch nicht geladen' },
  not_published: { tone: 'off', label: 'Noch nicht veröffentlicht' },
  failed: { tone: 'problem', label: 'Konnte nicht geladen werden' },
};

const PERSON_FIELDS: { field: keyof TaxPerson; label: string; autoComplete: string }[] = [
  { field: 'lastName', label: 'Name', autoComplete: 'family-name' },
  { field: 'firstName', label: 'Vorname', autoComplete: 'given-name' },
  { field: 'address', label: 'Adresse', autoComplete: 'street-address' },
  { field: 'postcodeCity', label: 'PLZ / Ort', autoComplete: 'off' },
  { field: 'taxId', label: 'AHV-Nr. oder Steuer-Nr. (freiwillig)', autoComplete: 'off' },
];

const dateTime = (time: string) => new Intl.DateTimeFormat('de-CH', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Zurich' }).format(new Date(time));

export default function TaxPage() {
  const [params, setParams] = useSearchParams();
  const year = Number(params.get('year')) || lastYear();
  const { data, loading, error, reload } = useApi('taxStatus', { params: { year: String(year) } });
  // The last status while the server fetches the Kursliste: it stays in view between the questions, also when one fails.
  const [fetching, setFetching] = useState<TaxStatusResponse | null>(null);
  const keepFetching = (status: TaxStatusResponse) => setFetching(status.kursliste.state === 'loading' ? status : null);
  const [answered, setAnswered] = useState(data);
  if (data !== null && data !== answered) {
    setAnswered(data);
    keepFetching(data);
  }
  // "Load everything again" keeps the page, with what is typed in it, until the new status is there.
  useReloadOnRefresh(() => {
    if (data) setFetching(data);
    reload();
  });
  const action = useAction();
  const file = useRef<HTMLInputElement>(null);
  const refused = error instanceof ApiError && error.status === 400;
  const status = [data, refused ? null : fetching].find((item) => item?.year === year) ?? null;
  const state = status?.kursliste.state;

  // A fetch runs on the server: ask again until it is done.
  useEffect(() => {
    if (state !== 'loading' || loading) return;
    const timer = setTimeout(reload, LOADING_POLL_MS);
    return () => clearTimeout(timer);
  }, [state, loading, data, error, reload]);

  const fetchList = () =>
    action.run(async () => {
      keepFetching(await apiRequest('fetchKursliste', { params: { year: String(year) }, body: {} }));
      reload();
      return null;
    });
  const upload = (chosen: File | undefined) => {
    if (!chosen) return;
    void action.run(async () => {
      await apiRequest('uploadKursliste', { params: { year: String(year) }, body: chosen }).catch((error: unknown) => {
        // The reverse proxy in front of the server may refuse a file this large before the server sees it.
        if (error instanceof ApiError && error.status === 413) throw new Error('Die Datei ist zu gross für den Web-Proxy. Bitte «ESTV-Kursliste laden» verwenden.');
        throw error;
      });
      reload();
      return null;
    });
    if (file.current) file.current.value = '';
  };

  const years = status?.years ?? [year];
  const kursliste = status?.kursliste;
  const busy = action.busy || state === 'loading';
  const files = taxFileNames(year);
  const withStatement = status != null && status.complete && kursliste?.state !== 'loading' && hasCoins(status);

  return (
    <ManagePage>
      <PageHeader title="Steuern" />
      <div className="settings tax">
        <div>
        <SettingsGroup title="Steuerjahr">
          <SettingRow label="Jahr" info="1. Januar bis 31. Dezember, Schweizer Zeit.">
            <Select inline aria-label="Steuerjahr" value={year} onChange={(event) => setParams({ year: event.target.value }, { replace: true })}>
              {[...new Set([...years, year])]
                .sort((a, b) => b - a)
                .map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
            </Select>
          </SettingRow>
        </SettingsGroup>

        {refused ? null : <Documents key={year} year={year} years={years} reports={withStatement || (status?.bank.accounts.length ?? 0) + (status?.bank.securities.length ?? 0) > 0} />}

        <PageState loading={loading && !status} error={error} />
        {status && kursliste ? (
          <>
            {withStatement ? <PersonForm person={status.person} onSaved={reload} /> : null}
          </>
        ) : null}
        </div>

        <div>
        {status && kursliste ? (
          <>
            <SettingsGroup
              title={`ESTV-Kursliste ${year}`}
              info="Die offiziellen Steuerwerte per 31. Dezember für Kryptowährungen, Devisen, Fonds und Aktien, publiziert von der Eidgenössischen Steuerverwaltung."
            >
              <ActionNote action={action} />
              <SettingRow
                stacked
                label={<StatusLabel tone={STATE[kursliste.state].tone}>{STATE[kursliste.state].label}</StatusLabel>}
                sub={kurslisteText(status)}
              >
                {status.complete ? (
                  <>
                    <button type="button" className="button" disabled={busy} onClick={() => void fetchList()}>
                      {kursliste.state === 'loaded' ? 'Erneut laden' : 'ESTV-Kursliste laden'}
                    </button>
                    <label className={busy ? 'button disabled' : 'button'}>
                      Datei hochladen
                      <input ref={file} type="file" accept=".zip,application/zip" className="visually-hidden" disabled={busy} onChange={(event) => upload(event.target.files?.[0])} />
                    </label>
                  </>
                ) : null}
              </SettingRow>
              {status.complete && kursliste.state !== 'loaded' ? (
                <p className="card-note">
                  Ohne Kursliste wird alles mit dem Marktkurs vom 31. Dezember bewertet. Zum Hochladen von Hand den XML-Export {year} bei{' '}
                  <a href={ICTAX_URL} target="_blank" rel="noreferrer">
                    ICTax
                  </a>{' '}
                  herunterladen (kursliste_{year}.zip, etwa 40 MB).
                </p>
              ) : null}
            </SettingsGroup>
                {withStatement && status.openPoints.length > 0 ? (
                  <SettingsGroup title="Vor dem Einreichen prüfen">
                    <ul className="tax-points">
                      {status.openPoints.map((point) => (
                        <li key={point}>{point}</li>
                      ))}
                    </ul>
                  </SettingsGroup>
                ) : null}
            {withStatement ? (
                <SettingsGroup title="Steuerauszug Kryptowährungen" note={ratesText(status)} info={entriesText(status)}>
                  <SettingRow label="Steuerauszug (PDF)" info="Zusammenfassung, Vermögen per 31.12., Erträge, Erläuterungen und Transaktionen des Jahres.">
                    <a className="button primary" href={apiUrl('taxPdf', { params: { year: String(year) } })} download={files.pdf}>
                      PDF herunterladen
                    </a>
                  </SettingRow>
                  <SettingRow label="Transaktionen (CSV)" info="Jede Buchung des Jahres auf einer Zeile, für Excel.">
                    <a className="button" href={apiUrl('taxCsv', { params: { year: String(year) } })} download={files.csv}>
                      CSV herunterladen
                    </a>
                  </SettingRow>
                </SettingsGroup>
            ) : null}
            {kursliste.state !== 'loading' ? <BankList list={status.bank} year={year} /> : null}
            {!status.complete ? (
              <p className="card note">Das Steuerjahr {year} ist noch nicht abgeschlossen. Der Steuerauszug ist ab dem 1. Januar {year + 1} verfügbar.</p>
            ) : null}
          </>
        ) : null}
        </div>
      </div>
    </ManagePage>
  );
}

/** Whether there is anything for the Steuerauszug. */
const hasCoins = ({ matched, missing, providers }: TaxStatusResponse) => matched.length + missing.length > 0 || providers.some((item) => item.entries > 0);

interface BankRow {
  key: string;
  name: string;
  sub: string;
  held: ReactNode;
  value: ReactNode;
  income: ReactNode;
}

const chf = (value: number) => <Value value={value} format="money" />;

/** The taxable income by the Kursliste, else what was paid. */
function incomeOf({ income, received, source }: TaxSecurity): ReactNode {
  if (income !== null) return chf(income);
  if (received > 0) return <>{chf(received)} <small>ausbezahlt</small></>;
  return source === 'kursliste' ? 'offen' : null;
}

/** Funds, shares and accounts of the year in one table, to copy into the tax return. */
function BankList({ list: { securities, accounts, reload }, year }: { list: TaxBankList; year: number }) {
  const rows: BankRow[] = [
    ...securities.map((row) => ({
      key: `${row.accountName}:${row.isin}`,
      name: row.name,
      sub: `${row.isin}, ${row.accountName}`,
      held: <Value value={row.units} format="number" />,
      value: row.value === null ? 'kein Kurs' : <>{chf(row.value)}{row.estimated ? <small>geschätzt</small> : row.source === 'market' ? <small>Marktkurs</small> : null}</>,
      income: row.withheld ? <>{incomeOf(row)}<small>Spalte A, 35 % zurück</small></> : incomeOf(row),
    })),
    ...accounts.map((row) => ({
      key: `${row.sourceName}:${row.name}:${row.currency}`,
      name: row.name,
      sub: row.sourceName,
      held: row.currency === 'CHF' ? null : <><Value value={row.balance} format="number" symbol={row.currency} /> {row.currency}</>,
      value: row.value === null ? 'kein Kurs' : <>{chf(row.value)}{row.estimated ? <small>geschätzt</small> : null}</>,
      income: row.interest === 0 && row.bonus === 0 ? null : <>{row.interest === 0 ? null : chf(row.interest)}{row.bonus === 0 ? null : <small>Prämie {chf(row.bonus)}, kein Zins</small>}</>,
    })),
  ];
  if (rows.length === 0) return null;
  return (
    <SettingsGroup
      title={`Fonds, Aktien und Konten ${year}`}
      note={
        <>
          Alles bei Banken und Brokern per 31. Dezember, in CHF. Ohne Kryptowährungen.
          {reload ? <span className="negative"> Die Kursliste oben erneut laden: für neue Titel fehlen Steuerwert und Ertrag.</span> : null}
        </>
      }
      info="Zum Abschreiben in die Steuererklärung, kein Steuerauszug. Fonds und Aktien in E-Tax mit der ISIN suchen und die Stückzahl eintragen. Wert und Ertrag kommen von der ESTV; steuerbar ist auch der Ertrag, den ein Fonds behält. Ein Saldo zählt, was die Bank bis zum 31. Dezember gebucht hat. «Spalte A» heisst: Die Verrechnungssteuer von 35 % ist abgezogen und kommt mit der Steuererklärung zurück. «Geschätzt» ist aus dem Sparplan gerechnet: dort gilt der Depotauszug des Brokers, bei einer Bank ihr eigener Auszug."
    >
      <div className="tax-bank">
        <DataTable
          rows={rows}
          rowKey={(row) => row.key}
          columns={[
            { key: 'name', label: 'Titel oder Konto', render: (row) => <><b>{row.name}</b><small>{row.sub}</small></> },
            { key: 'held', label: 'Stück', align: 'right', render: (row) => row.held },
            { key: 'value', label: 'Wert', align: 'right', render: (row) => row.value },
            { key: 'income', label: 'Ertrag', align: 'right', render: (row) => row.income },
          ]}
        />
      </div>
    </SettingsGroup>
  );
}

/** The taxpayer's details for the head of the Steuerauszug; masked in privacy mode. */
function PersonForm({ person, onSaved }: { person: TaxPerson; onSaved: () => void }) {
  const hidden = useAmountsHidden();
  const action = useAction();
  const [draft, setDraft] = useState(person);
  const [stored, setStored] = useState(person);
  // A new answer from the server (another year, a reload) replaces the form while it is unchanged.
  if (JSON.stringify(person) !== JSON.stringify(stored)) {
    setStored(person);
    setDraft(person);
  }
  const changed = JSON.stringify(draft) !== JSON.stringify(stored);
  const save = () =>
    action.run(async () => {
      const saved = await apiRequest('updateTaxPerson', { body: draft });
      setDraft(saved);
      setStored(saved);
      onSaved();
      return 'Gespeichert.';
    });

  return (
    <SettingsGroup title="Steuerpflichtige Person" info="Steht im Kopf des Steuerauszugs. Leere Felder bleiben im PDF als Linie zum Ausfüllen von Hand.">
      <ActionNote action={action} />
      {hidden ? (
        PERSON_FIELDS.map(({ field, label }) => <SettingRow key={field} label={label} sub={stored[field] ? MASK : 'leer'} />)
      ) : (
        <form
          className="tax-person"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          {PERSON_FIELDS.map(({ field, label, autoComplete }) => (
            <label key={field} className={field === 'taxId' || field === 'address' ? 'wide' : undefined}>
              <span>{label}</span>
              <input
                value={draft[field]}
                maxLength={field === 'taxId' ? TAX_ID_MAX_LENGTH : TAX_PERSON_MAX_LENGTH}
                autoComplete={autoComplete}
                spellCheck={false}
                onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
              />
            </label>
          ))}
          <div className="wide">
            <button type="submit" className="button primary" disabled={action.busy || !changed}>
              Speichern
            </button>
          </div>
        </form>
      )}
    </SettingsGroup>
  );
}

/** The line under the Kursliste status: what is stored, or why not. */
function kurslisteText(status: TaxStatusResponse): string {
  const { kursliste, year } = status;
  const stored = kursliste.importedAt
    ? `${kursliste.coins} Kryptowährungen und ${kursliste.currencies} Devisen, ${kursliste.source === 'upload' ? 'hochgeladen' : 'von der ESTV'} am ${dateTime(kursliste.importedAt)}`
    : null;
  if (kursliste.state === 'loaded') return stored!;
  if (kursliste.state === 'loading') return 'Die Liste (etwa 40 MB) wird heruntergeladen und gelesen, das dauert etwa eine Minute.';
  // A failed try keeps the list stored before in use.
  if (kursliste.message) return stored ? `${kursliste.message} Weiterhin verwendet: ${stored}.` : kursliste.message;
  if (!status.complete) return `Die ESTV veröffentlicht die Werte ${year} Anfang Januar ${year + 1}.`;
  return 'Von der ESTV laden oder die Datei hochladen.';
}

/** "8 mit der Kursliste bewertet, 1 mit dem Marktkurs vom 31. Dezember, 1 ohne Kurs mit dem Kaufpreis." */
function ratesText(status: TaxStatusResponse): string {
  if (status.missing.length === 0) return `Alle ${status.matched.length} Bestände sind mit der Kursliste bewertet.`;
  const market = status.missing.filter((item) => item.rate === 'market').length;
  const none = status.missing.length - market;
  const parts = [`${status.matched.length} mit der Kursliste bewertet`];
  if (market > 0) parts.push(`${market} mit dem Marktkurs vom 31. Dezember`);
  if (none > 0) parts.push(`${none} ohne Kurs mit dem Kaufpreis`);
  return `${parts.join(', ')}.`;
}

function entriesText(status: TaxStatusResponse): string {
  const total = status.providers.reduce((sum, item) => sum + item.entries, 0);
  const parts = status.providers.map((item) => `${item.name} ${item.entries}`);
  return `${total} ${total === 1 ? 'Buchung' : 'Buchungen'} im Jahr ${status.year}${parts.length > 0 ? `: ${parts.join(', ')}` : ''}.`;
}

// The papers of a tax year: the bill of the health insurance, the salary statement and any other, each a file or a photo.
// A file is stored as soon as it is picked or dropped. All of the year comes down as one zip, with what the app makes itself.
import { useState } from 'react';
import { TAX_DOCUMENT_MAX_BYTES, TAX_DOCUMENT_NAME_MAX, taxFileNames, type TaxDocument, type TaxDocumentKind } from '@wealthview/shared';
import { ApiError, apiRequest, apiUrl } from '../../api/client';
import { useApi } from '../../api/useApi';
import { Icon } from '../../components/layout/icons';
import { PageState } from '../../components/layout/Page';
import { Select } from '../../components/layout/Select';
import { Sheet } from '../../components/layout/Sheet';
import { ActionNote, ConfirmDelete, Field, useAction } from '../../components/manage/manage';
import { asUpload, withFile } from '../../components/upload';
import { isAndroidShell } from '../../update/apkUpdater';
import { SettingsGroup } from '../settings/Groups';

const ROWS: { kind: TaxDocumentKind; label: string; add: string }[] = [
  { kind: 'health', label: 'Krankenkasse', add: 'Hochladen' },
  { kind: 'salary', label: 'Lohnausweis', add: 'Hochladen' },
  { kind: 'other', label: 'Weitere Unterlagen', add: 'Hinzufügen' },
];
const ACCEPT = 'application/pdf,image/jpeg,image/png,image/heic,image/heif,.pdf,.jpg,.jpeg,.png,.heic';

const day = (time: string) => new Intl.DateTimeFormat('de-CH', { dateStyle: 'medium', timeZone: 'Europe/Zurich' }).format(new Date(time));
const sizeText = (bytes: number) => (bytes < 1_000_000 ? `${Math.max(1, Math.round(bytes / 1000))} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);
const withoutEnding = (name: string) => (name.replace(/\.[a-z0-9]{2,5}$/i, '').trim() || 'Unterlage').slice(0, TAX_DOCUMENT_NAME_MAX);
const fileUrl = (paper: TaxDocument, download: boolean) => apiUrl('taxDocumentFile', { params: { documentId: paper.id }, query: download ? { download: '1' } : {} });

/** `reports`: the app has some of its own for this year, which the zip holds too. */
export function Documents({ year, years, reports }: { year: number; years: number[]; reports: boolean }) {
  const { data, loading, error, show, reload } = useApi('taxDocuments', { params: { year: String(year) } });
  const action = useAction();
  const [adding, setAdding] = useState<TaxDocumentKind | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const papers = data?.documents ?? [];
  const add = (kind: TaxDocumentKind, files: File[], photo = false) => {
    if (files.length === 0 || action.busy) return;
    setAdding(kind);
    void action
      .run(async () => {
        // One that cannot be taken stops none of the others.
        const refused: string[] = [];
        for (const file of files) {
          await withFile(file, async () => {
            if (file.size > TAX_DOCUMENT_MAX_BYTES) throw new Error('Die Datei ist grösser als 20 MB');
            const { data } = await asUpload(file);
            const name = photo ? `Foto ${day(new Date().toISOString())}` : withoutEnding(file.name);
            show(await apiRequest('addTaxDocument', { params: { year: String(year) }, body: { kind, name, data } }));
          }).catch((error: Error) => {
            if (error.cause instanceof ApiError && error.cause.status === 401) throw error.cause;
            refused.push(error.cause instanceof ApiError && error.cause.status === 413 ? `${file.name}: Die Datei ist zu gross für den Web-Proxy` : error.message);
          });
        }
        if (refused.length > 0) throw new Error(refused.join('. '));
        return null;
      })
      .then(() => setAdding(null));
  };
  const paper = papers.find((item) => item.id === editing);

  return (
    <SettingsGroup title={`Unterlagen ${year}`} id="papers" info="Alles für die Steuererklärung an einem Ort. PDF und Fotos bis 20 MB, verschlüsselt gespeichert und in jeder Sicherung dabei.">
      <PageState loading={loading && !data} error={error} />
      {data ? (
        <>
          {ROWS.map((row) => (
            <PaperRow
              key={row.kind}
              {...row}
              papers={papers.filter((item) => item.kind === row.kind)}
              busy={action.busy}
              adding={adding === row.kind}
              onFiles={(files, photo) => add(row.kind, files, photo)}
              onEdit={setEditing}
            />
          ))}
          <ActionNote action={action} />
          {papers.length > 0 || reports ? (
            <div className="paper-all">
              <a className="button primary" href={apiUrl('taxZip', { params: { year: String(year) } })} download={taxFileNames(year).all}>
                Alles herunterladen
              </a>
              <span className="sub">{reports ? 'Eine ZIP-Datei mit den Unterlagen, dem Steuerauszug und den Listen dieses Jahres.' : 'Eine ZIP-Datei mit allen Unterlagen.'}</span>
            </div>
          ) : null}
        </>
      ) : null}
      {paper ? <PaperSheet key={paper.id} paper={paper} year={year} years={years} onChanged={(answer) => (answer.year === year ? show(answer) : reload())} onClose={() => setEditing(null)} /> : null}
    </SettingsGroup>
  );
}

interface PaperRowProps {
  label: string;
  add: string;
  kind: TaxDocumentKind;
  papers: TaxDocument[];
  busy: boolean;
  adding: boolean;
  onFiles(files: File[], photo?: boolean): void;
  onEdit(id: string): void;
}

function PaperRow({ label, add, kind, papers, busy, adding, onFiles, onEdit }: PaperRowProps) {
  const [over, setOver] = useState(false);
  const pick = (photo: boolean) => (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = [...(event.target.files ?? [])];
    // The same file can be picked again.
    event.target.value = '';
    onFiles(files, photo);
  };
  return (
    <div
      className={over ? 'paper-row over' : 'paper-row'}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        onFiles([...event.dataTransfer.files]);
      }}
    >
      <div className="paper-head">
        <span className="setting-text">
          <span className="setting-label">{label}</span>
          {papers.length === 0 ? <span className="setting-sub">{kind === 'other' ? 'Bankauszug, Arztrechnung, Weiterbildung' : 'fehlt noch'}</span> : null}
        </span>
        <span className="setting-control">
          <label className={busy ? 'button paper-photo disabled' : 'button paper-photo'}>
            Foto
            <input type="file" accept="image/*" capture="environment" className="visually-hidden" disabled={busy} aria-label={`${label}: Foto machen`} onChange={pick(true)} />
          </label>
          <label className={busy ? 'button disabled' : 'button'}>
            {adding ? 'Lädt' : add}
            <input type="file" multiple accept={ACCEPT} className="visually-hidden" disabled={busy} aria-label={`${label}: Datei wählen`} onChange={pick(false)} />
          </label>
        </span>
      </div>
      {papers.length > 0 ? (
        <ul className="paper-list">
          {papers.map((paper) => (
            <li key={paper.id}>
              <span>
                {isAndroidShell() ? (
                  <a href={fileUrl(paper, true)} download={paper.fileName}>
                    {paper.name}
                  </a>
                ) : (
                  <a href={fileUrl(paper, false)} target="_blank" rel="noreferrer">
                    {paper.name}
                  </a>
                )}
                <small>
                  {day(paper.addedAt)}, {sizeText(paper.size)}
                </small>
              </span>
              <a className="button round-button" href={fileUrl(paper, true)} download={paper.fileName} aria-label={`${paper.name} herunterladen`}>
                <Icon name="Download" size={18} />
              </a>
              <button type="button" className="round-button" aria-label={`${paper.name} ändern`} onClick={() => onEdit(paper.id)}>
                <Icon name="Edit" size={18} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

interface PaperSheetProps {
  paper: TaxDocument;
  year: number;
  years: number[];
  onChanged(papers: { year: number; documents: TaxDocument[] }): void;
  onClose(): void;
}

/** Name and tax year of a paper, and to delete it. */
function PaperSheet({ paper, year, years, onChanged, onClose }: PaperSheetProps) {
  const [name, setName] = useState(paper.name);
  const [moved, setMoved] = useState(year);
  const action = useAction();
  const params = { documentId: paper.id };
  const run = (task: () => ReturnType<typeof apiRequest<'updateTaxDocument'>>) =>
    void action.run(async () => {
      onChanged(await task());
      onClose();
      return null;
    });
  return (
    <Sheet title="Unterlage" onClose={onClose}>
      <form
        className="form"
        onSubmit={(event) => {
          event.preventDefault();
          run(() => apiRequest('updateTaxDocument', { params, body: { name, year: moved } }));
        }}
      >
        <Field label="Name" htmlFor="paper-name">
          <input id="paper-name" value={name} maxLength={TAX_DOCUMENT_NAME_MAX} autoComplete="off" onChange={(event) => setName(event.target.value)} />
        </Field>
        <Field label="Steuerjahr" htmlFor="paper-year">
          <Select id="paper-year" value={moved} onChange={(event) => setMoved(Number(event.target.value))}>
            {[...new Set([...years, year])]
              .sort((a, b) => b - a)
              .map((item) => (
                <option key={item} value={item}>
                  {item}
                </option>
              ))}
          </Select>
        </Field>
        <ActionNote action={action} />
        <div className="form-actions">
          <button type="submit" className="primary" disabled={action.busy || name.trim() === '' || (name.trim() === paper.name && moved === year)}>
            Speichern
          </button>
          <ConfirmDelete label={`${paper.name} löschen`} button="Löschen" answers={['Endgültig löschen', 'Behalten']} busy={action.busy} onDelete={() => run(() => apiRequest('deleteTaxDocument', { params, body: {} }))}>
            {paper.name} löschen?
          </ConfirmDelete>
        </div>
      </form>
    </Sheet>
  );
}

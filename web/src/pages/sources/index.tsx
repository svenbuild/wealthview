// Sources (DESIGN.md 5): one card per source with its status (a dot and one plain line), the last sync, its counts, one
// Sync button and Edit. A first import shows its progress; "incomplete history" only once a sync has finished. While
// a source syncs the list is polled quietly (a failed poll is retried, an error shows only after several in a row).
// Add and edit open a sheet with the connector's generated form; the open sheet lives in the URL (?add=<kind> or ?edit=<id>).
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { accountName, DAY_MS, SOURCE_KINDS, type ConnectorInfo, type SourceDto, type SourceKind } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { usePolling } from '../../api/polling';
import { useApi } from '../../api/useApi';
import { formatCount, formatLongDay, formatTime } from '../../components/format';
import { Icon } from '../../components/layout/icons';
import { PageHeader, PageState } from '../../components/layout/Page';
import { awaitsSync, firstImport, historySettled, importProgress } from '../../components/layout/WarningStrip';
import { ActionNote, intervalLabel, ManagePage, Notice, StatusLabel, useAction, useKeptApi, useLateParams, type StatusTone } from '../../components/manage/manage';
import { PickLogo } from '../../components/PickLogo';
import { SourceLogo } from '../../components/SourceLogo';
import { importAny } from '../../components/upload';
import { Sheet } from '../../components/layout/Sheet';
import { Choose, KindPicker } from './setup/Choose';
import type { SetupKind } from './setup/kinds';
import { backFromBank, forgetBank, isBackFromBank, leaveForBank } from './setup/bank';
import { ManualSetup } from './setup/Manual';
import { accountCount, SourceSheet } from './SourceSheet';
import './sources.css';

/** Which sheet the URL shows: "edit:<id>", "add:<kind>" or "". */
const sheetKey = (params: URLSearchParams) => (params.get('edit') ? `edit:${params.get('edit')}` : params.get('add') ? `add:${params.get('add')}` : '');

function withoutSheet(params: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(params);
  for (const name of ['add', 'edit', 'next', 'bank', 'bankError']) next.delete(name);
  return next;
}

const isKind = (value: string | null): value is SourceKind => (SOURCE_KINDS as readonly (string | null)[]).includes(value);

/** The setups after the open one (?next=revolut,manual), empty at the last of several; null: only one is added. */
const waitingOf = (params: URLSearchParams): SetupKind[] | null => {
  const list = params.get('next');
  return list === null ? null : list.split(',').filter((kind): kind is SetupKind => kind === 'manual' || isKind(kind));
};

/** The address after a setup is through or skipped: the next one, the overview after the last, else only the page. */
function onward(params: URLSearchParams): URLSearchParams | string {
  const waiting = waitingOf(params);
  if (waiting === null) return withoutSheet(params);
  const [first, ...rest] = waiting;
  if (first === undefined) return '/';
  const next = withoutSheet(params);
  next.set('add', first);
  next.set('next', rest.join(','));
  return next;
}


/** Message after "Sync now" (shared by the card and the sheet). */
async function syncSource(source: SourceDto): Promise<string> {
  const result = await apiRequest('syncSource', { params: { sourceId: source.id }, body: {} });
  if (result.started) return `Sync of ${source.name} started.`;
  return result.message ?? `${source.name} is already syncing.`;
}

/** Status in a dot and one plain line. */
function statusOf(source: SourceDto): { tone: StatusTone; label: string } {
  if (source.consent && !source.consent.validUntil) return { tone: 'off', label: 'Waiting for your permission at the bank' };
  if (firstImport(source)) return { tone: 'busy', label: 'First import running' };
  switch (source.status) {
    case 'syncing':
      return { tone: 'busy', label: 'Syncing now' };
    case 'error':
      return { tone: 'problem', label: 'Last sync failed' };
    case 'waiting':
      // A provider's pause is no failure: the numbers from the last good sync stay valid.
      return { tone: 'off', label: 'Waiting for the data service' };
    case 'never':
      return { tone: 'off', label: 'Waiting for its first sync' };
    case 'disabled':
      return { tone: 'off', label: 'Automatic sync is off' };
    default:
      return { tone: 'ok', label: source.lastOkAt ? `Synced ${formatTime(source.lastOkAt)}` : 'Synced' };
  }
}

/** "Kraken, syncs every 1 h", the kind left out when the name says it. */
function sourceInfo(source: SourceDto, kindName: string): string {
  const every = source.enabled ? `syncs every ${intervalLabel(source.syncIntervalMin)}` : 'automatic sync off';
  return source.name === kindName ? every.charAt(0).toUpperCase() + every.slice(1) : `${kindName}, ${every}`;
}

/** "695 entries, 3 accounts", plus incomplete histories, but only once a sync has finished (a running import is not "incomplete"). */
function countsText(source: SourceDto): string {
  if (firstImport(source)) return `${accountCount(source.accounts.length)}, entries are counted once the import finishes`;
  const open = historySettled(source) ? source.accounts.filter((account) => !account.backfillComplete).length : 0;
  const entries = `${formatCount(source.entriesCount)} ${source.entriesCount === 1 ? 'entry' : 'entries'}`;
  return `${entries}, ${accountCount(source.accounts.length)}${open > 0 ? `, ${open} with incomplete history` : ''}`;
}

/** What the mails of the bank need the user for: the sheet has the answer or the way to it. */
function mailQuestion({ mailbox, accounts }: SourceDto): string | null {
  if (!mailbox?.address) return null;
  if (mailbox.waiting[0]) return `Which account is ${mailbox.waiting[0].name}?`;
  const gap = accounts.find((account) => mailbox.gaps.some((item) => item.iban === account.externalId));
  return gap ? `Transactions in ${accountName(gap)} are missing` : mailbox.unread > 0 ? 'Some bank emails could not be read' : null;
}

interface SourceCardProps {
  source: SourceDto;
  kindName: string;
  /** Its bookings can come from files. */
  readsFiles: boolean;
  busy: boolean;
  onSync(): void;
  onEdit(): void;
  onFiles(files: File[]): void;
  onError(message: string): void;
}

/** From this many days before its end on, the access to a bank is renewed with the main button. */
const RENEW_DAYS = 14;

/** Until when the bank lets WealthView read, and the way to its page to allow it (again). */
function Access({ source, onError }: { source: SourceDto; onError(message: string): void }) {
  const [busy, setBusy] = useState(false);
  if (!source.consent) return null;
  const { validUntil } = source.consent;
  const daysLeft = validUntil ? (Date.parse(validUntil) - Date.now()) / DAY_MS : -1;
  const allow = async () => {
    setBusy(true);
    try {
      const { url } = await apiRequest('startConsent', { params: { sourceId: source.id }, body: {} });
      leaveForBank(url);
    } catch (error) {
      setBusy(false);
      onError(error instanceof Error ? error.message : String(error));
    }
  };
  return (
    <span className="source-access">
      <span className="sub">{!validUntil ? '' : daysLeft < 0 ? 'Access has expired' : `Access until ${formatLongDay(validUntil)}`}</span>
      <button type="button" className={daysLeft < RENEW_DAYS ? 'small primary' : 'quiet'} disabled={busy} onClick={() => void allow()}>
        {validUntil ? 'Renew' : 'Allow access'}
      </button>
    </span>
  );
}

function SourceCard({ source, kindName, readsFiles, busy, onSync, onEdit, onFiles, onError }: SourceCardProps) {
  const status = statusOf(source);
  const progress = source.progress;
  const share = progress?.total ? Math.min(1, progress.done / progress.total) : null;
  const running = source.status === 'syncing';
  const syncLabel = running ? 'Syncing' : 'Sync now';
  return (
    <li className="card source-card">
      <div className="source-head">
        <PickLogo target={`source:${source.id}`} name={source.name} size={40}>
          {(size) => <SourceLogo kind={source.kind} size={size} sourceId={source.id} />}
        </PickLogo>
        <span className="source-title">
          <b>{source.name}</b>
          <small>{sourceInfo(source, kindName)}</small>
        </span>
        <button type="button" className="round-button" aria-label={`Edit ${source.name}`} onClick={onEdit}>
          <Icon name="Edit" size={18} />
        </button>
      </div>

      <div className="source-status">
        <StatusLabel tone={status.tone}>{status.label}</StatusLabel>
        {running ? (
          <>
            <span className="sub">{firstImport(source) ? `${importProgress(source)}. The numbers fill in as the import continues.` : importProgress(source)}</span>
            <span className={share === null ? 'progress waiting' : 'progress'} role="progressbar" aria-label={`Sync of ${source.name}`} aria-valuenow={share === null ? undefined : Math.round(share * 100)}>
              <span style={share === null ? undefined : { width: `${share * 100}%` }} />
            </span>
          </>
        ) : null}
        {source.status === 'error' && source.lastError ? (
          <span className="sub">
            {source.lastError}
            {source.lastOkAt ? `. Last successful sync ${formatTime(source.lastOkAt)}.` : ''}
          </span>
        ) : null}
        {source.status === 'waiting' && source.lastError ? (
          <span className="sub">
            {source.lastError}
            {source.nextTryAt ? ` WealthView will try again at ${formatTime(source.nextTryAt)}.` : ''}
            {source.lastOkAt ? ` Last successful sync ${formatTime(source.lastOkAt)}.` : ''}
          </span>
        ) : null}
        {source.notes.map((note) => (
          <span key={note} className="sub">
            {note}
          </span>
        ))}
        {mailQuestion(source) ? (
          <button type="button" className="quiet source-question" onClick={onEdit}>
            {mailQuestion(source)}
          </button>
        ) : null}
        <Access source={source} onError={onError} />
      </div>

      <div className="source-foot">
        <span className="muted">{countsText(source)}</span>
        <span className="source-actions">
          {readsFiles ? (
            <label className="button icon-button">
              <input
                type="file"
                multiple
                accept=".csv,.json"
                className="visually-hidden"
                disabled={busy}
                aria-label={`Add files to ${source.name}`}
                onChange={(event) => {
                  const files = [...(event.target.files ?? [])];
                  // The same file can be picked again.
                  event.target.value = '';
                  if (files.length > 0) onFiles(files);
                }}
              />
              <Icon name="Plus" size={18} />
              <span>Add files</span>
            </label>
          ) : null}
          <button type="button" className="icon-button" disabled={busy || running} aria-label={`${syncLabel}, ${source.name}`} onClick={onSync}>
            <Icon name="Sync" size={18} />
            <span>{syncLabel}</span>
          </button>
        </span>
      </div>
    </li>
  );
}

export default function SourcesPage() {
  const [params, setParams] = useSearchParams();
  const [askedBank] = useState(isBackFromBank);
  useEffect(forgetBank, []);
  const changeLate = useLateParams();
  const kept = useKeptApi('sources');
  // While a source syncs, or waits for its first sync, the list is loaded again every few seconds.
  const syncing = kept.data?.sources.some(awaitsSync) ?? false;
  const sources = usePolling(kept, syncing);
  const connectors = useApi('connectors');
  const sync = useAction();
  const [notice, setNotice] = useState<string | null>(null);
  // Keep the result here: a first successful file replaces the chooser even if the next file fails.
  const readFiles = (files: File[], source: SourceDto | null = null) => {
    setNotice(null);
    void sync.run(async () => (await importAny(files, source)).text).then(() => sources.reload());
  };
  // After a started sync the list is loaded again, so status and progress show the run.
  const syncNow = async (source: SourceDto) => {
    const message = await syncSource(source);
    sources.reload();
    return message;
  };

  const open = (changes: { add?: SetupKind; edit?: string; next?: SetupKind[] }) =>
    setParams((current) => {
      const next = withoutSheet(current);
      if (changes.next) next.set('next', changes.next.join(','));
      if (changes.add) next.set('add', changes.add);
      if (changes.edit) next.set('edit', changes.edit);
      return next;
    });

  /** Closes the sheet `key` or goes on to the next setup, but not when the user opened another one while its save was running. */
  const closeSheet = (key: string) => changeLate((current) => (sheetKey(current) === key ? onward(current) : null));

  const waiting = waitingOf(params);
  // Back from the bank in the middle of several setups: on with the next one.
  const isBack = askedBank && params.has('bank');
  useEffect(() => {
    if (!isBack) return;
    const kept = backFromBank();
    if (kept !== null) changeLate((current) => {
      const next = new URLSearchParams(current);
      next.set('next', kept);
      return onward(next);
    });
  // Once, on the way back.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isBack]);

  const editing = sources.data?.sources.find((source) => source.id === params.get('edit')) ?? null;
  const addKind = params.get('add');
  const sheetKind = editing?.kind ?? (isKind(addKind) ? addKind : null);
  const available: ConnectorInfo[] = connectors.data?.connectors ?? [];
  const kindName = (source: SourceDto) => available.find((item) => item.kind === source.kind)?.displayName ?? source.kind;
  const add = () => {
    setNotice(null);
    open({ add: available[0]!.kind });
  };
  const list = sources.data?.sources ?? [];
  /** Made in the open sheet. */
  const [made, setMade] = useState<string | null>(null);
  /** What the setup before the open one said at its end. */
  const [added, setAdded] = useState<string | null>(null);
  const done = (message: string | null) => {
    if (waiting) setAdded(message);
    else setNotice(message);
    closeSheet(sheetKey(params));
  };
  const picker = (kind: SetupKind) => (waiting ? null : <KindPicker connectors={available} kind={kind} onKind={(next) => open({ add: next })} />);
  const nameOf = (kind: SetupKind) => available.find((item) => item.kind === kind)?.displayName ?? 'Manual entry';
  const flow = waiting ? (
    <div className="setup-flow">
      {/* No message over the next setup: on a phone it would cover it. */}
      <span className="muted">{[added, waiting.length === 0 ? 'This is the last one.' : `Then ${waiting.map(nameOf).join(', ')}.`].filter(Boolean).join(' ')}</span>
      <button type="button" className={editing ? 'primary' : ''} onClick={() => done(null)}>
        {editing ? (waiting.length === 0 ? 'Done, go to Overview' : 'Next') : 'Skip'}
      </button>
    </div>
  ) : null;

  return (
    <ManagePage>
      <PageHeader title="Sources" info="The banks, brokers, exchanges and wallets connected to WealthView. You can change sync intervals in Settings. API keys are stored encrypted and never shown again.">
        {list.length === 0 ? null : (
          <button type="button" className="primary icon-button" disabled={available.length === 0} onClick={add}>
            <Icon name="Plus" size={18} />
            <span>Add source</span>
          </button>
        )}
      </PageHeader>
      <Notice text={notice ?? sync.message ?? (params.get('bank') ? 'Access granted. Your transactions are being imported now.' : null)} />
      {sync.error ? <ActionNote action={sync} /> : null}
      {params.get('bankError') ? (
        <p className="note note-problem" role="alert">
          {askedBank ? params.get('bankError') : 'The bank didn\'t grant access. Try again here.'}
        </p>
      ) : null}
      <PageState loading={sources.loading} error={sources.error ?? connectors.error} />
      {sources.data && list.length === 0 && available.length > 0 ? <Choose connectors={available} onStart={([first, ...next]) => open({ add: first!, next })} reading={sync.busy} onFiles={readFiles} /> : null}
      {list.length > 0 ? (
        <ul className="source-list">
          {list.map((source) => (
            <SourceCard
              key={source.id}
              source={source}
              kindName={kindName(source)}
              // A bank that tells its bookings by itself needs none.
              readsFiles={!source.consent?.validUntil && available.some((item) => item.kind === source.kind && item.readsFiles)}
              busy={sync.busy}
              onFiles={(files) => readFiles(files, source)}
              onError={(message) => void sync.run(() => Promise.reject(new Error(message)))}
              onSync={() => {
                setNotice(null);
                void sync.run(() => syncNow(source));
              }}
              onEdit={() => {
                sync.reset();
                setNotice(null);
                open({ edit: source.id });
              }}
            />
          ))}
        </ul>
      ) : null}

      {sheetKind && available.some((item) => item.kind === sheetKind) ? (
        <SourceSheet
          // A setup goes on in the same sheet once its first step has made the source.
          key={editing && editing.id !== made ? editing.id : `new:${sheetKind}`}
          connectors={available}
          returnUrl={connectors.data?.returnUrl ?? null}
          source={editing}
          kind={sheetKind}
          picker={picker(sheetKind)}
          flow={flow}
          onClose={() => open({})}
          onSync={syncNow}
          onRenamed={sources.reload}
          onCreated={(created) => {
            setMade(created.id);
            kept.show({ sources: [...list.filter((source) => source.id !== created.id), created] });
            open({ edit: created.id, ...(waiting ? { next: waiting } : {}) });
          }}
          onDone={(message) => {
            done(message);
            sources.reload();
          }}
        />
      ) : null}
      {addKind === 'manual' ? (
        <Sheet title="Add manually" onClose={() => open({})}>
          {picker('manual')}
          <ManualSetup
            onDone={done}
          />
          {flow}
        </Sheet>
      ) : null}
    </ManagePage>
  );
}

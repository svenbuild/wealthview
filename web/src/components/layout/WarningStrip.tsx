// Warnings above the overview: unpriced assets, drift, failed syncs, ... One line names the most urgent kind and carries
// the button that fixes it ("Retry" syncs again right there, the others lead to the page). A tap on its text opens the
// details and the other kinds ("+2"). Equal warnings are one kind ("4 assets have no price"). A source in its first import is shown as running, not
// as "incomplete history" (that is only true once a sync has finished).
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import type { SourceDto, Warning } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { useBoot } from '../../api/boot';
import { reloadAfterSyncs, useRefreshState } from '../../api/refresh';
import { formatCount } from '../format';
import { useAmountsHidden } from '../privacy';
import { Icon } from './icons';

type Kind = Warning['kind'];

interface KindText {
  /** Row title. */
  title(count: number, names: string[]): string;
  action: string;
  path: string;
}

const plural = (count: number, one: string, many: string) => (count === 1 ? one : many);

const KINDS: Record<Kind, KindText> = {
  sync_failed: {
    title: (count, names) => (count === 1 ? `${names[0]} could not sync` : `${count} sources could not sync`),
    action: 'Retry',
    path: '/sources',
  },
  oversold: {
    title: (count) => plural(count, 'An account sent more than it held', `${count} accounts sent more than they held`),
    action: 'Review',
    path: '/transactions',
  },
  transfer_review: {
    title: (_count, names) => names[0]!.replace(/\.$/, ''),
    action: 'Review',
    path: '/transactions',
  },
  access_ends: {
    title: (count, names) => (count === 1 ? `Access to ${names[0]} expires soon` : `Access to ${count} banks expires soon`),
    action: 'Renew',
    path: '/sources',
  },
  unpriced: {
    title: (count, names) => (count === 1 ? `${names[0]} has no price` : `${count} assets have no price`),
    action: 'Set price',
    path: '/settings#prices',
  },
  stale_price: {
    title: (count, names) => (count === 1 ? `The price of ${names[0]} is outdated` : `${count} prices are outdated`),
    action: 'View',
    path: '/investments',
  },
  reconciliation: {
    title: (count) => plural(count, 'A balance differs from the source', `${count} balances differ from the source`),
    action: 'Compare',
    path: '/reconciliation',
  },
  unbalanced_internal: {
    title: (count) => plural(count, 'An internal transfer doesn\'t balance', `${count} internal transfers don't balance`),
    action: 'Review',
    path: '/transactions?kind=adjustment',
  },
  master_key: {
    title: () => 'You haven\'t backed up the master key yet',
    action: 'Copy it',
    path: '/settings#master-key',
  },
  incomplete_history: {
    title: (count) => plural(count, 'An account\'s history is incomplete', `The history of ${count} accounts is incomplete`),
    action: 'Check',
    path: '/sources',
  },
};

/** Most urgent first. Red: numbers are missing or wrong right now. */
const ORDER = Object.keys(KINDS) as Kind[];
const SEVERE = new Set<Kind>(['sync_failed', 'oversold']);

/** The name a warning is about, read from its message: "BTC (Bitcoin) has no price", "Kraken: HTTP 503", ... */
function subject(warning: Warning): string {
  const message = warning.message;
  if (warning.kind === 'unbalanced_internal') return /move of (\S+)/.exec(message)?.[1] ?? message;
  if (warning.kind === 'unpriced') return message.split(' ')[0]!;
  return message.split(':')[0]!;
}

/** Kinds whose server messages carry quantities or balances: in privacy mode a plain line replaces them. */
const PRIVATE_DETAIL: Partial<Record<Kind, string>> = {
  oversold: 'Usually an unmatched transfer or missing history.',
  reconciliation: 'The balance from your entries differs from what the source reports.',
};

/** Detail line of a group: the names for asset kinds, else the messages themselves. */
function detail(kind: Kind, warnings: Warning[], hidden: boolean): string {
  const masked = hidden ? PRIVATE_DETAIL[kind] : undefined;
  if (masked) return masked;
  const names = [...new Set(warnings.map(subject))];
  if (kind === 'unpriced') return `${names.join(', ')}: not included in the total until you set a price source.`;
  if (kind === 'transfer_review') return 'Confirm which deposit a withdrawal went to.';
  if (kind === 'stale_price' || kind === 'unbalanced_internal') {
    return kind === 'stale_price' ? `${names.join(', ')}: valued with the last known price.` : `${names.join(', ')}: the difference is booked as an adjustment.`;
  }
  return warnings.map((warning) => warning.message).join(' ');
}

/** Whether a source's history can be judged: it is not syncing and a sync has finished once. */
export function historySettled(source: SourceDto): boolean {
  return source.status !== 'syncing' && source.status !== 'never' && source.lastOkAt !== null;
}

/** A sync is running, or an enabled source waits for its first one: worth watching for the result. */
export function awaitsSync(source: SourceDto): boolean {
  return source.status === 'syncing' || (source.status === 'never' && source.enabled);
}

/** A running sync of a source that has never finished one: its accounts cannot be complete yet. */
export function firstImport(source: SourceDto): boolean {
  return source.status === 'syncing' && source.lastOkAt === null;
}

/** "1'500 Kraken ledger entries read so far", or the bare "Reading the history". */
export function importProgress(source: SourceDto): string {
  const progress = source.progress;
  if (!progress) return 'Reading the history';
  const total = progress.total ? ` of ${formatCount(progress.total)}` : '';
  return `${formatCount(progress.done)}${total} ${progress.label} read so far`;
}

interface WarningRowProps {
  to: string;
  tone?: 'busy' | 'severe';
  title: ReactNode;
  detail: ReactNode;
  action: ReactNode;
}

/** One row of a warning card: the whole row is the link to the page that fixes it. */
export function WarningRow({ to, tone, title, detail, action }: WarningRowProps) {
  return (
    <Link to={to} className={tone ? `warning-row ${tone}` : 'warning-row'}>
      <i className="warning-dot" aria-hidden="true" />
      <span className="warning-body">
        <b>{title}</b>
        <small>{detail}</small>
      </span>
      <span className="warning-action">{action}</span>
      <Icon name="Chevron" size={16} />
    </Link>
  );
}

interface WarningStripProps {
  warnings: Warning[];
  /** Sources with their sync status, to tell a running first import from an incomplete history. */
  sources?: SourceDto[];
  /** After "Retry" has started a sync: the sources' status is worth asking for. */
  onRetry?(): void;
}

interface Alert {
  key: string;
  tone?: 'busy' | 'severe';
  title: string;
  detail: string;
  action: string;
  path: string;
  /** Sources to sync again: the action is a button that does it, not a link. */
  retry?: string[];
}

export function WarningStrip({ warnings, sources = [], onRetry }: WarningStripProps) {
  const hidden = useAmountsHidden();
  const { old } = useRefreshState();
  const [open, setOpen] = useState(false);
  const importing = sources.filter(firstImport);
  // Accounts of a source whose sync has not finished yet are not "incomplete": it is still reading (or its first run
  // failed, which the failed sync says).
  const busyAccounts = new Set(sources.filter((source) => !historySettled(source)).flatMap((source) => source.accounts.map((account) => account.id)));
  const syncing = new Map(sources.filter((source) => source.status === 'syncing').map((source) => [source.id, source.name]));
  const shown = warnings.filter((warning) => !(warning.kind === 'incomplete_history' && warning.ref !== null && busyAccounts.has(warning.ref)));
  const { newer } = useBoot();
  const alerts: Alert[] = [
    ...(newer?.security ? [{ key: 'security', tone: 'severe' as const, title: 'A new version fixes a security issue', detail: `Version ${newer.version}. See Settings for how to update.`, action: 'Update', path: '/settings#updates' }] : []),
    ...ORDER.flatMap((kind): Alert[] => {
      const items = shown.filter((warning) => warning.kind === kind);
      if (items.length === 0) return [];
      const text = KINDS[kind];
      const alert = { key: kind, title: text.title(items.length, items.map(subject)), detail: detail(kind, items, hidden), action: text.action, path: text.path };
      if (kind !== 'sync_failed') return [{ ...alert, tone: SEVERE.has(kind) ? 'severe' : undefined }];
      const ids = items.flatMap((item) => item.ref ?? []);
      if (ids.length > 0 && ids.every((id) => syncing.has(id))) {
        return [{ ...alert, tone: 'busy', title: `Trying ${ids.length === 1 ? syncing.get(ids[0]!) : `${ids.length} sources`} again`, action: 'Sources' }];
      }
      return [{ ...alert, tone: 'severe', ...(ids.length > 0 ? { retry: ids } : { action: 'Sources' }) }];
    }),
    ...importing.map((source): Alert => ({ key: source.id, tone: 'busy', title: `First import of ${source.name} running`, detail: `${importProgress(source)}. The numbers fill in as the import continues.`, action: 'Sources', path: '/sources' })),
  ];
  const [first, ...others] = alerts;
  // Without a connection none of them can be fixed: the line about old numbers stands alone.
  if (!first || old) return null;
  return (
    <div className="alerts" role="status">
      <div className={`alert ${first.tone ?? ''}`.trim()}>
        <button type="button" className="alert-main" aria-expanded={open} onClick={() => setOpen(!open)}>
          <i className="warning-dot" aria-hidden="true" />
          <span className="alert-title">{first.title}</span>
          {others.length > 0 && !open ? <span className="alert-more">+{others.length}</span> : null}
        </button>
        <AlertAction alert={first} onRetry={onRetry} />
      </div>
      {open ? (
        <div className="alerts-open">
          <Link to={first.path} className="alert-detail">
            {first.detail}
          </Link>
          {others.map((alert) => (
            <div key={alert.key} className={`alert ${alert.tone ?? ''}`.trim()}>
              <Link to={alert.path} className="alert-main">
                <i className="warning-dot" aria-hidden="true" />
                <span className="alert-title">
                  {alert.title}
                  <small>{alert.detail}</small>
                </span>
              </Link>
              <AlertAction alert={alert} onRetry={onRetry} />
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function AlertAction({ alert, onRetry }: { alert: Alert; onRetry?(): void }) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const { retry } = alert;
  if (!retry) {
    return (
      <Link to={alert.path} className="alert-action">
        {alert.action}
      </Link>
    );
  }
  const run = async () => {
    setState('busy');
    try {
      await Promise.all(retry.map((sourceId) => apiRequest('syncSource', { params: { sourceId }, body: {} })));
      setState('idle');
      onRetry?.();
      void reloadAfterSyncs();
    } catch {
      setState('failed');
    }
  };
  return (
    <button type="button" className="alert-action" disabled={state === 'busy'} onClick={() => void run()}>
      {state === 'busy' ? 'Starting' : state === 'failed' ? 'Connection failed, retry' : alert.action}
    </button>
  );
}

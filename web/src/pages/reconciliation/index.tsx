// Reconciliation (DESIGN.md 5, 2.6): per account and asset the balance computed from the entries against the balance
// the source reported at the last sync. One summary card leads (all match, or how many are off), the drifts follow as
// an attention card linked to their entries, then one card per account with a row per asset.
// Quantities stay exact, also for fiat: a drift of 0.001 must show.
import type { ReconciliationRow } from '@wealthview/shared';
import { useApi } from '../../api/useApi';
import { AssetIcon } from '../../components/AssetIcon';
import { formatPercent, formatTime } from '../../components/format';
import { Info } from '../../components/Info';
import { PageHeader, PageState } from '../../components/layout/Page';
import { WarningRow } from '../../components/layout/WarningStrip';
import { ListRow } from '../../components/list/List';
import { ManagePage, StatusLabel, type StatusTone } from '../../components/manage/manage';
import { SourceLogo } from '../../components/SourceLogo';
import { Value } from '../../components/Value';
import './reconciliation.css';
import { COLUMNS_QUERY, useMedia, WIDE_QUERY } from '../../components/layout/useNarrow';

const STATUS: Record<ReconciliationRow['status'], { tone: StatusTone; label: string }> = {
  ok: { tone: 'ok', label: 'Matches' },
  drift: { tone: 'problem', label: 'Off' },
  unavailable: { tone: 'off', label: 'Not reported' },
};
/** The source named a balance, but the entries up to it are not all there. */
const NOT_COMPARED = { tone: 'off', label: 'Not compared' } as const;

/** Difference as a fraction of the reported balance; null when there is nothing to compare. */
export function driftShare(row: ReconciliationRow): number | null {
  if (row.difference === null || row.reported === null || Number(row.reported) === 0) return null;
  return Number(row.difference) / Math.abs(Number(row.reported));
}

/** "+7.85710683 (1.19%)" in the loss color. */
function Difference({ row }: { row: ReconciliationRow }) {
  const share = driftShare(row);
  return (
    <span className="negative">
      <Value value={row.difference} format="number" signed colored={false} />
      {share !== null ? ` (${formatPercent(Math.abs(share))})` : ''}
    </span>
  );
}

function Status({ row }: { row: ReconciliationRow }) {
  const { tone, label } = row.status === 'unavailable' && row.reported !== null ? NOT_COMPARED : STATUS[row.status];
  return (
    <span className="with-info">
      <StatusLabel tone={tone}>{label}</StatusLabel>
      {row.note ? <Info>{row.note}</Info> : null}
    </span>
  );
}

/** Account name, with the source name when the account name does not contain it. */
function accountTitle(row: ReconciliationRow): string {
  return row.accountName.includes(row.sourceName) ? row.accountName : `${row.sourceName}, ${row.accountName}`;
}

const entriesLink = (row: ReconciliationRow) => `/transactions?account=${encodeURIComponent(row.accountId)}&asset=${encodeURIComponent(row.assetId)}`;

/** Each account to the column that is the shortest so far, so that they end at about the same height. */
function inColumns<T>(accounts: [string, T[]][], count: number): [string, T[]][][] {
  const columns = Array.from({ length: count }, () => ({ height: 0, accounts: [] as [string, T[]][] }));
  for (const account of accounts) {
    const shortest = columns.reduce((best, column) => (column.height < best.height ? column : best));
    shortest.accounts.push(account);
    // The head of an account takes the room of about two rows.
    shortest.height += account[1].length + 2;
  }
  return columns.map((column) => column.accounts);
}

export default function ReconciliationPage() {
  const two = useMedia(COLUMNS_QUERY);
  const three = useMedia(WIDE_QUERY);
  const columns = three ? 3 : two ? 2 : 1;
  const { data, loading, error } = useApi('reconciliation');
  const rows = data?.rows ?? [];
  const drifts = rows.filter((row) => row.status === 'drift');
  const unavailable = rows.filter((row) => row.status === 'unavailable').length;
  const lastSnapshot = rows.reduce<string | null>((latest, row) => (row.snapshotTime && (!latest || row.snapshotTime > latest) ? row.snapshotTime : latest), null);
  const compared = rows.length - unavailable;
  // One card per account, in the order of the rows.
  const accounts = new Map<string, ReconciliationRow[]>();
  for (const row of rows) accounts.set(row.accountId, [...(accounts.get(row.accountId) ?? []), row]);
  const verdict =
    compared === 0
      ? { tone: 'off' as const, text: 'Nothing to compare yet' }
      : drifts.length === 0
        ? { tone: 'ok' as const, text: `All ${compared} compared balances match` }
        : { tone: 'problem' as const, text: `${drifts.length} of ${compared} balances ${drifts.length === 1 ? 'is' : 'are'} off` };

  return (
    <ManagePage>
      <PageHeader title="Reconciliation" description="Compares your entries with the balances each source reports" />
      <PageState loading={loading} error={error} />
      {data ? (
        <>
          <section className="card recon-summary">
            <div className="with-info">
              <h2 className="recon-verdict">
                <StatusLabel tone={verdict.tone}>{verdict.text}</StatusLabel>
              </h2>
              <Info>
                Differences above 0.1% are flagged. The usual cause is a missing or misclassified entry. {lastSnapshot ? `Last balance check ${formatTime(lastSnapshot)}.` : ''}
              </Info>
            </div>
          </section>

          {drifts.length > 0 ? (
            <section className="card warning-list severe drift-card" aria-labelledby="drifts-title">
              <h2 id="drifts-title" className="drift-title">
                Needs attention
              </h2>
              <ul>
                {drifts.map((row) => (
                  <li key={`${row.accountId}:${row.assetId}`}>
                    <WarningRow
                      to={entriesLink(row)}
                      tone="severe"
                      title={`${accountTitle(row)}, ${row.symbol}`}
                      detail={
                        <>
                          Entries add up to <Value value={row.computed} format="number" />, {row.sourceName} reports <Value value={row.reported} format="number" />
                          {driftShare(row) !== null ? ` (${formatPercent(Math.abs(driftShare(row)!))} off)` : ''}.
                        </>
                      }
                      action={`Show ${row.symbol} entries`}
                    />
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <div className="recon-accounts">
            {inColumns([...accounts.entries()], columns).map((column, index) => (
              <div key={index}>
              {column.map(([accountId, accountRows]) => (
              <section key={accountId} className="card">
                <div className="block-head">
                  <h2 className="recon-account">
                    <SourceLogo kind={accountRows[0]!.sourceKind} size={28} accountId={accountId} />
                    {accountTitle(accountRows[0]!)}
                  </h2>
                </div>
                <ul className="list">
                  {accountRows.map((row) => (
                    <li key={row.assetId}>
                      <ListRow
                        icon={<AssetIcon symbol={row.symbol} />}
                        title={row.symbol}
                        sub={<Status row={row} />}
                        end={<Value value={row.computed} format="number" />}
                        endSub={
                          row.reported === null ? undefined : (
                            <>
                              Reported <Value value={row.reported} format="number" />
                              {row.status === 'drift' ? (
                                <>
                                  , <Difference row={row} />
                                </>
                              ) : null}
                            </>
                          )
                        }
                      />
                    </li>
                  ))}
                </ul>
              </section>
              ))}
              </div>
            ))}
          </div>
          {rows.length === 0 ? <p className="empty">No balances to compare yet. They appear after the first sync of a source.</p> : null}
        </>
      ) : null}
    </ManagePage>
  );
}

// Transfer review (DESIGN.md 2.2) as one attention card on top of the transactions: folded to one line ("1 transfer
// needs your review"), open it shows the ambiguous candidates to confirm or reject, accounts that gave away more than
// they held, and the stored decisions (undo).
import { useState, type ReactNode } from 'react';
import type { DisplayCurrency, SetTransferGroupRequest, TransactionRow, TransferLink, TransferReviewResponse } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { AssetIcon } from '../../components/AssetIcon';
import { Icon } from '../../components/layout/icons';
import { formatTime } from '../../components/format';
import { ActionNote, useAction } from '../../components/manage/manage';
import { isLargerAmount } from '../../components/derive';
import { Marker } from '../../components/Marker';
import { Value } from '../../components/Value';

/** "30 min later", "2 h later", "3 days before" between two times. */
export function timeOffset(from: string, to: string): string {
  const minutes = Math.round((Date.parse(to) - Date.parse(from)) / 60_000);
  if (minutes === 0) return 'same time';
  const size = Math.abs(minutes);
  const amount = size < 60 ? `${size} min` : size < 48 * 60 ? `${Math.round(size / 60)} h` : `${Math.round(size / 1440)} days`;
  return `${amount} ${minutes > 0 ? 'later' : 'before'}`;
}

interface EntryLineProps {
  row: TransactionRow;
  currency: DisplayCurrency;
  /** Extra text after the time, e.g. "30 min later". */
  note?: string;
}

/** One entry as a compact row: logo, account and time, amount over value. */
export function EntryLine({ row, currency, note }: EntryLineProps) {
  return (
    <div className="entry-line">
      <AssetIcon symbol={row.symbol} size={28} />
      <span className="entry-line-main">
        <b>{row.accountName}</b>
        <small>
          {formatTime(row.time)}
          {note ? `, ${note}` : ''}
        </small>
      </span>
      <span className="entry-line-end">
        <span className="num">
          <Value value={row.amount} format="number" currency={currency} signed colored={false} symbol={row.symbol} /> {row.symbol}
        </span>
        {row.symbol === currency ? null : (
          <small>
            <Value value={row.value} format="money" currency={currency} />
          </small>
        )}
      </span>
    </div>
  );
}

interface TransferReviewProps {
  data: TransferReviewResponse;
  /** Called after every stored decision, so the page reloads entries and review. */
  onChanged(): void;
  /** Filters the entry list to one account and asset. */
  onShowEntries(accountId: string, assetId: string): void;
  /** Opens the sheet of one entry (a deposit, to pick every withdrawal that paid it). */
  onOpenEntry(row: TransactionRow): void;
}

/** A deposit larger than the withdrawal: alone it can only be part of it, so it is paired on the deposit's sheet. */
const largerThan = (deposit: TransactionRow, out: TransactionRow) => isLargerAmount(deposit.amount, [out.amount]);

export function TransferReview({ data, onChanged, onShowEntries, onOpenEntry }: TransferReviewProps) {
  const action = useAction();
  // Stored decisions are folded away by default; open questions come first.
  const [showDecisions, setShowDecisions] = useState(false);
  const { currency } = data;

  const decide = (link: TransferLink) =>
    action.run(async () => {
      await apiRequest('setTransferLink', { body: link });
      onChanged();
      return link.state === 'confirmed' ? 'Transfer confirmed.' : 'Pair rejected. It will never be matched automatically again.';
    });
  const decideGroup = (group: SetTransferGroupRequest) =>
    action.run(async () => {
      await apiRequest('setTransferGroup', { body: group });
      onChanged();
      return group.state === 'confirmed' ? 'Transfer confirmed.' : 'Not a transfer. These pairs will never be matched automatically again.';
    });
  const undo = (link: TransferLink) =>
    action.run(async () => {
      await apiRequest('deleteTransferLink', { params: { outEntryId: link.outEntryId, inEntryId: link.inEntryId }, body: {} });
      onChanged();
      return 'Decision removed. The matcher decides this pair again.';
    });

  // An empty review is hidden, except right after a decision, so its confirmation stays visible.
  const open = data.candidates.length + data.oversold.length;
  if (open === 0 && data.links.length === 0 && !action.message && !action.error) return null;
  const summary = [
    data.candidates.length > 0 ? `${data.candidates.length} ${data.candidates.length === 1 ? 'withdrawal' : 'withdrawals'} to match` : null,
    data.oversold.length > 0 ? `${data.oversold.length} ${data.oversold.length === 1 ? 'account' : 'accounts'} gave away more than held` : null,
  ].filter((item) => item !== null);
  const stored = `${data.links.length} ${data.links.length === 1 ? 'decision' : 'decisions'} stored`;
  return (
    <section className={open > 0 ? 'card warning-list review-card' : 'card warning-list review-card calm'} aria-label="Transfer review">
      <details>
        <summary>
          {open > 0 ? <i className="warning-dot" aria-hidden="true" /> : null}
          <span className="warning-summary">
            <b>{open > 0 ? (open === 1 ? '1 transfer needs your review' : `${open} transfers need your review`) : 'Transfer review'}</b>
            <small>{summary.length > 0 ? summary.join(', ') : `No open questions, ${stored}`}</small>
          </span>
          <Icon name="Chevron" size={18} />
        </summary>
        <div className="review-body">
          <ActionNote action={action} />
          {data.candidates.map((candidate) =>
            candidate.group ? (
              <GroupItem key={candidate.out.entryId} group={candidate.group} deposit={candidate.options[0]!} currency={currency} busy={action.busy} onDecide={decideGroup} />
            ) : (
              <div className="review-item" key={candidate.out.entryId}>
                <p className="review-head">
                  {candidate.options.every((option) => largerThan(option, candidate.out))
                    ? `This withdrawal of ${candidate.out.symbol} is smaller than the deposit. Open the deposit and pick every withdrawal that paid it.`
                    : candidate.options.length === 1
                      ? `This withdrawal of ${candidate.out.symbol} may have gone to this deposit. Confirm it if it did.`
                      : `This withdrawal of ${candidate.out.symbol} matches ${candidate.options.length} deposits. Confirm the one it went to.`}
                </p>
                <ul className="review-list">
                  <li>
                    <ReviewRow role="Withdrawal" row={candidate.out} currency={currency} />
                  </li>
                  {candidate.options.map((option) => {
                    const link = { outEntryId: candidate.out.entryId, inEntryId: option.entryId };
                    return (
                      <li key={option.entryId}>
                        <ReviewRow role="Deposit" row={option} currency={currency} note={timeOffset(candidate.out.time, option.time)}>
                          {largerThan(option, candidate.out) ? (
                            <button type="button" className="small primary" disabled={action.busy} aria-label={`Open the deposit in ${option.accountName}`} onClick={() => onOpenEntry(option)}>
                              Open deposit
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="small primary"
                              disabled={action.busy}
                              aria-label={`Confirm transfer to ${option.accountName}`}
                              onClick={() => decide({ ...link, state: 'confirmed' })}
                            >
                              Confirm
                            </button>
                          )}
                          <button
                            type="button"
                            className="small"
                            disabled={action.busy}
                            aria-label={`Reject transfer to ${option.accountName}`}
                            onClick={() => decide({ ...link, state: 'rejected' })}
                          >
                            Reject
                          </button>
                        </ReviewRow>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ),
          )}

          {data.oversold.map((row) => (
            <div className="review-item" key={`${row.accountId}:${row.assetId}`}>
              <p className="review-head">
                {row.accountName} gave away <Value value={row.quantity} format="number" currency={currency} symbol={row.symbol} /> {row.symbol} more than it held, since{' '}
                {formatTime(row.firstTime)}. Usually a transfer that is not matched yet, or missing history.
              </p>
              <div>
                <button type="button" className="quiet" onClick={() => onShowEntries(row.accountId, row.assetId)}>
                  Show {row.symbol} entries of {row.accountName}
                </button>
              </div>
            </div>
          ))}

          {data.links.length > 0 ? (
            <div className="review-item">
              <div className="review-decisions">
                <button type="button" className="quiet" aria-expanded={showDecisions} onClick={() => setShowDecisions(!showDecisions)}>
                  {showDecisions ? 'Hide' : 'Show'} your {data.links.length} {data.links.length === 1 ? 'decision' : 'decisions'}
                </button>
                {showDecisions ? <span className="muted">Undo one to let the matcher decide again.</span> : null}
              </div>
              {showDecisions ? (
                <ul className="review-list">
                  {data.links.map(({ link, out, in: incoming }) => (
                    <li key={`${link.outEntryId}:${link.inEntryId}`}>
                      <ReviewRow role={<Marker label={link.state === 'confirmed' ? 'Confirmed' : 'Rejected'} tone="muted" />} row={out} currency={currency} />
                      {/* Undo under both legs, so it never splits the pair. */}
                      <ReviewRow role="" row={incoming} currency={currency} note={timeOffset(out.time, incoming.time)}>
                        <button type="button" className="small" disabled={action.busy} aria-label={`Undo decision about ${out.symbol} ${formatTime(out.time)}`} onClick={() => undo(link)}>
                          Undo
                        </button>
                      </ReviewRow>
                    </li>
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </div>
      </details>
    </section>
  );
}

interface GroupItemProps {
  /** The withdrawals of one account, oldest first. */
  group: TransactionRow[];
  deposit: TransactionRow;
  currency: DisplayCurrency;
  busy: boolean;
  onDecide(group: SetTransferGroupRequest): void;
}

/** Several withdrawals of one account that add up to one deposit: confirmed or rejected together. */
function GroupItem({ group, deposit, currency, busy, onDecide }: GroupItemProps) {
  const decision = (state: SetTransferGroupRequest['state']) => ({ outEntryIds: group.map((row) => row.entryId), inEntryId: deposit.entryId, state });
  return (
    <div className="review-item">
      <p className="review-head">
        These {group.length} withdrawals of {deposit.symbol} from {group[0]!.accountName} add up to this deposit. Confirm them as one transfer if they paid it together.
      </p>
      <ul className="review-list">
        {group.map((row) => (
          <li key={row.entryId}>
            <ReviewRow role="Withdrawal" row={row} currency={currency} />
          </li>
        ))}
        <li>
          <ReviewRow role="Deposit" row={deposit} currency={currency} note={timeOffset(group[0]!.time, deposit.time)}>
            <button
              type="button"
              className="small primary"
              disabled={busy}
              aria-label={`Confirm ${group.length} withdrawals as one transfer to ${deposit.accountName}`}
              onClick={() => onDecide(decision('confirmed'))}
            >
              Confirm
            </button>
            <button
              type="button"
              className="small"
              disabled={busy}
              aria-label={`Reject ${group.length} withdrawals as one transfer to ${deposit.accountName}`}
              onClick={() => onDecide(decision('rejected'))}
            >
              Reject
            </button>
          </ReviewRow>
        </li>
      </ul>
    </div>
  );
}

interface ReviewRowProps extends EntryLineProps {
  /** Left column: "Withdrawal", "Deposit" or a tag. */
  role: ReactNode;
  /** Buttons on the right. */
  children?: ReactNode;
}

/** One line of the review: role, entry, buttons. The columns line up across all rows. */
function ReviewRow({ role, children, ...entry }: ReviewRowProps) {
  return (
    <div className="review-row">
      <span className="review-role">{role}</span>
      <EntryLine {...entry} />
      <div className="buttons review-actions">{children}</div>
    </div>
  );
}

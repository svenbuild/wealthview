// Side sheet for one entry: its facts, the manual override (kind, CHF value, ignore) and its transfer pairing
// (unlink, reject an automatic match, or pair it by hand with an entry of another account).
import { useState } from 'react';
import { Select } from '../../components/layout/Select';
import { addDays, sameView, type DisplayCurrency, type EntryKind, type SetTransferGroupRequest, type TransactionRow, type TransferLink } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { useApi } from '../../api/useApi';
import { ALL_VIEW, useViews } from '../../api/views';
import { chfValueText, parseChfValue } from '../../components/chfValue';
import { isLargerAmount } from '../../components/derive';
import { currencyCodesShown, formatLongDay, formatMoney, formatTime } from '../../components/format';
import { MASK, useAmountsHidden } from '../../components/privacy';
import { Value } from '../../components/Value';
import { EntryLine, timeOffset } from './TransferReview';
import { Sheet } from '../../components/layout/Sheet';
import { ActionNote, Field, useAction } from '../../components/manage/manage';
import { answerText } from '../../components/money/ShopsSheet';
import { KIND_LABELS, kindLabel, OVERRIDE_KINDS } from './kinds';
import { NoteField } from './NoteField';
import { describe } from './operation';

interface EntryEditorProps {
  row: TransactionRow;
  /** All parts of the operation it belongs to, itself included. */
  parts: TransactionRow[];
  /** All loaded entries of the same group (legs of one trade), including this one. */
  group: TransactionRow[];
  currency: DisplayCurrency;
  /** Finds a loaded entry by id (for the other side of a transfer). */
  findRow(entryId: string): TransactionRow | undefined;
  onClose(): void;
  /** Shows another part. */
  onShow(row: TransactionRow): void;
  /** A change was stored: the page reloads and shows the message. */
  onDone(message: string): void;
  /** The note was stored (null), or not. */
  onNote(problem: string | null): void;
  /** Opens the form of the manual entry `id` (the entry was added by hand). */
  onEditManual(id: string): void;
}

const isOutgoing = (row: TransactionRow) => row.amount.trim().startsWith('-');

/** The stored link of a pair, whichever side `row` is. */
function pairOf(row: TransactionRow, otherEntryId: string): Omit<TransferLink, 'state'> {
  return isOutgoing(row) ? { outEntryId: row.entryId, inEntryId: otherEntryId } : { outEntryId: otherEntryId, inEntryId: row.entryId };
}

export function EntryEditor({ row, parts, group, currency, findRow, onClose, onShow, onDone, onNote, onEditManual }: EntryEditorProps) {
  // Formats a stored CHF value itself and masks its input: re-render when privacy mode flips.
  const hidden = useAmountsHidden();
  const [kind, setKind] = useState<EntryKind | ''>(row.override?.kindOverride ?? '');
  const [value, setValue] = useState(chfValueText(row.override?.chfValueOverride));
  const [ignored, setIgnored] = useState(row.override?.ignored ?? false);
  const [valueError, setValueError] = useState<string | null>(null);
  const action = useAction();
  const line = describe({ rows: parts }, currency);
  // Legs of the same group: the loaded ones at once, all of them once the entries of that account and day arrive
  // (a filter or a page break can hide some legs from the table).
  const day = row.time.slice(0, 10);
  const sameDay = useApi('transactions', { query: { currency, account: row.accountId, from: day, to: day, limit: 200 } });
  // A view counts a transfer to an account it leaves out as money going out. Whether the entry is paired never depends on it.
  const { view } = useViews();
  const paired = sameView(view, ALL_VIEW) ? row : sameDay.loading ? null : (sameDay.data?.rows.find((leg) => leg.entryId === row.entryId) ?? row);
  const legs = [
    ...new Map(
      // Table rows last: after a reload they are newer than the lookup answer.
      [...(sameDay.data?.rows ?? []), ...group].filter((leg) => leg.groupId === row.groupId && leg.entryId !== row.entryId).map((leg) => [leg.entryId, leg]),
    ).values(),
  ];

  const store = (task: () => Promise<unknown>, message: string) =>
    action.run(async () => {
      await task();
      onDone(message);
      return null;
    });

  const removeOverride = () => store(() => apiRequest('deleteOverride', { params: { entryId: row.entryId }, body: {} }), 'Override removed.');
  // A trade (trade legs on both sides) has one CHF value for its trade legs and outgoing fees; the engine takes the first.
  // While another of those legs holds it (and this one has none), it is changed there. Other legs (a deposit in the
  // same group, ...) keep their own. Ignored legs do not count; this entry counts as the form shows it.
  const active = legs.filter((leg) => !leg.override?.ignored);
  const thisKind = kind || row.originalKind;
  const tradeLegs = [...(ignored ? [] : [{ ...row, kind: thisKind }]), ...active].filter((leg) => leg.kind === 'trade');
  const isTrade = tradeLegs.some(isOutgoing) && tradeLegs.some((leg) => Number(leg.amount) > 0);
  // Same legs as the engine's trade step: trade legs and fees paid (a fee rebate is booked on its own).
  const shares = (leg: TransactionRow) => leg.kind === 'trade' || (leg.kind === 'fee' && isOutgoing(leg));
  const valueSetBy =
    isTrade && !ignored && shares({ ...row, kind: thisKind }) && row.override?.chfValueOverride == null
      ? active.find((leg) => shares(leg) && leg.override?.chfValueOverride != null)
      : undefined;
  // The value can only change once the other legs are known: while the lookup runs or after it failed, it stays as stored.
  // Privacy mode locks it too: a value typed blind would be saved half-typed. The stored one stays as it is.
  const valueLocked = valueSetBy !== undefined || sameDay.loading || sameDay.error !== null || hidden;

  const save = () => {
    // While another leg holds the group value, this entry never sends one (also if typed before the lock appeared).
    const chfValueOverride = valueSetBy ? null : valueLocked ? (row.override?.chfValueOverride ?? null) : parseChfValue(value);
    if (chfValueOverride === undefined) {
      setValueError('Enter zero or more, e.g. 1250.50');
      return;
    }
    setValueError(null);
    // Everything back to automatic: that is no override at all.
    if (!kind && chfValueOverride === null && !ignored) {
      if (row.override) void removeOverride();
      else onClose();
      return;
    }
    void store(
      () =>
        apiRequest('setOverride', {
          params: { entryId: row.entryId },
          body: { kindOverride: kind || null, chfValueOverride, ignored },
        }),
      'Override saved. Numbers updated.',
    );
  };

  return (
    <Sheet title={line.title} onClose={onClose}>
      <NoteField entryId={row.entryId} note={line.note ?? ''} onSaved={onNote} />
      <dl className="facts">
        <dt>Time</dt>
        <dd>{/* The bank names the day only, for most bookings. */ row.party && row.time.slice(11, 16) === '00:00' ? formatLongDay(row.time) : formatTime(row.time)}</dd>
        {row.note ? (
          <>
            <dt>Text</dt>
            <dd>{row.note}</dd>
          </>
        ) : null}
        <dt>Account</dt>
        <dd>
          {row.accountName}
          {row.accountName !== row.sourceName ? <span className="muted"> · {row.sourceName}</span> : null}
        </dd>
        <dt>Amount</dt>
        <dd>
          <Value value={row.amount} format="number" currency={currency} symbol={row.symbol} /> {row.symbol}
        </dd>
        {row.symbol === currency ? null : (
          <>
            <dt>Value</dt>
            <dd>
              <Value value={row.value} format="money" currency={currency} />
              {currencyCodesShown() ? null : ` ${currency}`}
            </dd>
          </>
        )}
        <dt>Kind</dt>
        <dd>
          {kindLabel(row)}
          {row.kind === row.originalKind ? null : <span className="muted"> · {kindLabel({ ...row, kind: row.originalKind })} from the source</span>}
        </dd>
        {row.txHash ? (
          <>
            <dt>Tx hash</dt>
            <dd className="mono">{row.txHash}</dd>
          </>
        ) : null}
      </dl>

      {parts.length > 1 ? (
        <div className="sheet-part">
          <h3>Parts</h3>
          <ul className="review-options entry-parts">
            {parts.map((part) => (
              <li key={part.entryId}>
                <button type="button" className="quiet" aria-current={part.entryId === row.entryId ? 'true' : undefined} onClick={() => onShow(part)}>
                  <EntryLine row={part} currency={currency} note={kindLabel(part)} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {row.party && (row.category !== null || row.kind === 'withdrawal') ? <CategoryPick key={row.entryId} row={row} onDone={onDone} /> : null}

      {row.origin === 'manual' ? (
        <div className="sheet-part">
          <h3>Added manually</h3>
          <p className="lead">To edit or delete it, open the form. This changes all its parts at once.</p>
          <div className="buttons">
            <button type="button" className="primary" onClick={() => onEditManual(row.groupId.replace(/^manual:/, ''))}>
              Change or delete entry
            </button>
          </div>
        </div>
      ) : null}

      <form
        className="form sheet-part"
        onSubmit={(event) => {
          event.preventDefault();
          save();
        }}
      >
        <h3>Override</h3>
        <Field label="Kind" htmlFor="override-kind">
          <Select id="override-kind" value={kind} onChange={(event) => setKind(event.target.value as EntryKind | '')}>
            <option value="">Automatic ({KIND_LABELS[row.originalKind]})</option>
            {OVERRIDE_KINDS.map((option) => (
              <option key={option} value={option}>
                {KIND_LABELS[option]}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="Value in CHF"
          htmlFor="override-value"
          error={valueError}
          help={
            valueSetBy ? (
              <span className="sub-warning">
                The {valueSetBy.symbol} {KIND_LABELS[valueSetBy.kind].toLowerCase()} leg already sets the group value to{' '}
                {formatMoney(valueSetBy.override!.chfValueOverride!)} CHF. Change or remove it there.
              </span>
            ) : hidden ? (
              'Amounts are hidden. Show them to change the value.'
            ) : (
              `Sets the value of ${isTrade && shares({ ...row, kind: thisKind }) ? 'the whole trade (all its legs)' : 'this entry'}, always in CHF. Empty = automatic.`
            )
          }
        >
          <input
            id="override-value"
            inputMode="decimal"
            autoComplete="off"
            placeholder={valueSetBy ? 'Set by another leg' : hidden ? 'Hidden' : 'Automatic'}
            // Privacy mode: a stored value shows as dots; editing waits until amounts are shown again.
            value={valueSetBy ? '' : hidden && value ? MASK : value}
            disabled={valueLocked}
            onChange={(event) => setValue(event.target.value)}
          />
        </Field>
        {sameDay.error ? (
          <p className="sub sub-warning">The other legs of this group could not be checked ({sameDay.error.message}), so the CHF value stays as it is.</p>
        ) : null}
        <label className="check">
          <input type="checkbox" checked={ignored} onChange={(event) => setIgnored(event.target.checked)} />
          Ignore this entry (excluded from all numbers)
        </label>
        <ActionNote action={action} />
        <div className="form-actions">
          {/* Saving waits until the other legs are known, so the one-value-per-group check is complete. */}
          <button type="submit" className="primary" disabled={action.busy || sameDay.loading}>
            Save override
          </button>
          {row.override ? (
            <button
              type="button"
              disabled={action.busy}
              onClick={removeOverride}
            >
              Remove override
            </button>
          ) : null}
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>

      {paired?.transfer ? (
        <div className="sheet-part">
          <h3>Transfer</h3>
          <p className="lead">
            {paired.transfer.state === 'confirmed' ? 'You confirmed this as a transfer between your own accounts.' : 'Automatically matched as a transfer between your own accounts.'}
          </p>
          <ul className="review-options">
            {paired.transfer.otherEntryIds.map((otherId) => {
              const other = findRow(otherId);
              const pair = pairOf(row, otherId);
              return (
                <li key={otherId}>
                  {other ? <EntryLine row={other} currency={currency} note={timeOffset(row.time, other.time)} /> : <span className="mono">{otherId}</span>}
                  <div className="buttons">
                    {paired.transfer!.state === 'confirmed' ? (
                      <button type="button" className="small" disabled={action.busy} onClick={() => store(() => apiRequest('deleteTransferLink', { params: pair, body: {} }), 'Transfer unlinked.')}>
                        Unlink
                      </button>
                    ) : (
                      <button
                        type="button"
                        className="small"
                        disabled={action.busy}
                        onClick={() => store(() => apiRequest('setTransferLink', { body: { ...pair, state: 'rejected' } }), 'Pair rejected. It won\'t be matched automatically again.')}
                      >
                        Not a transfer
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      {paired && canPair(paired) ? (
        <ManualPair row={paired} currency={currency} busy={action.busy} onPair={(pairs) => store(() => apiRequest('setTransferGroup', { body: pairs }), 'Transfer paired.')} />
      ) : null}
    </Sheet>
  );
}

const NEW_CATEGORY = '__new';
/** Back to what the app says. */
const AUTOMATIC = '__auto';
const NO_SPENDING = 'own';

/** What the booking was spent on: a pick counts for every booking of the same shop. */
function CategoryPick({ row, onDone }: { row: TransactionRow; onDone(message: string): void }) {
  const { data } = useApi('categories');
  const action = useAction();
  const [name, setName] = useState<string | null>(null);
  const [words, setWords] = useState('');
  const pick = (category: string | null) =>
    action.run(async () => {
      await apiRequest('setCategory', { params: { entryId: row.entryId }, body: { category } });
      onDone(`All transactions with ${row.party!.name} were re-sorted.`);
      return null;
    });
  const write = () =>
    void action.run(async () => {
      onDone(answerText(await apiRequest('answerShop', { params: { entryId: row.entryId }, body: { text: words } })));
      return null;
    });
  const add = () =>
    action.run(async () => {
      const { id } = await apiRequest('addCategory', { body: { name: name ?? '' } });
      await apiRequest('setCategory', { params: { entryId: row.entryId }, body: { category: id } });
      onDone(`All transactions with ${row.party!.name} were re-sorted.`);
      return null;
    });
  return (
    <div className="sheet-part form">
      <Field label="Category" htmlFor="entry-category" help={`Applies to all transactions with ${row.party!.name}`}>
        <Select id="entry-category" value={name === null ? (row.category ?? NO_SPENDING) : NEW_CATEGORY} disabled={action.busy || !data} onChange={(event) => (event.target.value === NEW_CATEGORY ? setName('') : void pick(event.target.value === AUTOMATIC ? null : event.target.value))}>
          {data?.categories.map((category) => (
            <option key={category.id} value={category.id}>
              {category.name}
            </option>
          ))}
          <option value={AUTOMATIC}>Automatic, by name</option>
          <option value={NO_SPENDING}>Not spending, own transfer</option>
          <option value={NEW_CATEGORY}>New category</option>
        </Select>
      </Field>
      {data?.words && row.category !== null && (row.party!.by === 'card' || (row.party!.by === 'twint' && /Einkauf TWINT/.test(row.note ?? ''))) ? (
        <form
          className="form-actions"
          onSubmit={(event) => {
            event.preventDefault();
            write();
          }}
        >
          <input value={words} maxLength={200} placeholder="or describe it" aria-label="Description" onChange={(event) => setWords(event.target.value)} />
          <button type="submit" disabled={action.busy || words.trim() === ''}>
            Send
          </button>
        </form>
      ) : null}
      {name === null ? null : (
        <div className="form-actions">
          <input value={name} maxLength={40} aria-label="New category name" autoFocus onChange={(event) => setName(event.target.value)} />
          <button type="button" className="primary" disabled={action.busy || name.trim() === ''} onClick={add}>
            Add
          </button>
        </div>
      )}
      <ActionNote action={action} />
    </div>
  );
}

/** Kinds a withdrawal has before (withdrawal) and after (transfer_out) it was matched. */
const OUT_KINDS: TransactionRow['kind'][] = ['withdrawal', 'transfer_out'];

/**
 * A withdrawal can be paired also when it is already matched (one withdrawal can pay several deposits, DESIGN.md 2.2);
 * a deposit only while it is unmatched. Ignored entries are left out of every number, so they are never paired.
 */
function canPair(row: TransactionRow): boolean {
  if (row.override?.ignored) return false;
  return isOutgoing(row) ? OUT_KINDS.includes(row.kind) : row.kind === 'deposit';
}

/** Days after the withdrawal in which its deposit is looked for. One more day on the other side covers clock skew. */
const PAIR_WINDOW_DAYS = 30;

interface ManualPairProps {
  row: TransactionRow;
  currency: DisplayCurrency;
  busy: boolean;
  onPair(pairs: SetTransferGroupRequest): void;
}

/**
 * Lists entries of the other direction (same asset, other account, within 30 days) that can be paired with `row`. A
 * withdrawal picks one deposit; a deposit picks one or more withdrawals of one account that paid it together.
 */
function ManualPair({ row, currency, busy, onPair }: ManualPairProps) {
  const outgoing = isOutgoing(row);
  const day = row.time.slice(0, 10);
  const from = addDays(day, outgoing ? -1 : -PAIR_WINDOW_DAYS);
  const to = addDays(day, outgoing ? PAIR_WINDOW_DAYS : 1);
  const otherKind = outgoing ? 'deposit' : 'withdrawal';
  // A deposit's partner may also be a withdrawal that is already matched (kind transfer_out); the query takes one kind,
  // so that is a second request (for a withdrawal its answer is simply not used).
  const lookup = { currency, asset: row.assetId, from, to, limit: 200 };
  const unmatched = useApi('transactions', { query: { ...lookup, kind: otherKind } });
  const matched = useApi('transactions', { query: { ...lookup, kind: 'transfer_out' } });
  const searches = outgoing ? [unmatched] : [unmatched, matched];
  const loading = searches.some((search) => search.loading);
  const error = searches.find((search) => search.error)?.error ?? null;
  const cut = searches.some((search) => search.data && search.data.total > search.data.rows.length);
  const done = searches.every((search) => search.data);
  const [chosen, setChosen] = useState<string[]>([]);
  const toggle = (entryId: string) => setChosen((current) => (current.includes(entryId) ? current.filter((id) => id !== entryId) : [...current, entryId]));
  // The server filters too; checking again keeps the list right whatever it returns.
  const options = searches.flatMap((search) => search.data?.rows ?? []).filter((other) => {
    const otherDay = other.time.slice(0, 10);
    return (
      (outgoing ? other.kind === 'deposit' : OUT_KINDS.includes(other.kind)) &&
      other.assetId === row.assetId &&
      other.accountId !== row.accountId &&
      !other.override?.ignored &&
      otherDay >= from &&
      otherDay <= to
    );
  });

  // The picked side is smaller than the deposit: the rest is booked as money from outside. Said before saving.
  const picked = options.filter((other) => chosen.includes(other.entryId));
  const deposit = outgoing ? picked[0] : row;
  const paying = outgoing ? [row] : picked;
  const short = deposit !== undefined && paying.length > 0 && isLargerAmount(deposit.amount, paying.map((other) => other.amount));

  return (
    <div className="sheet-part">
      <h3>Pair as transfer</h3>
      <p className="lead">
        {row.transfer
          ? 'If this withdrawal also funded another of your deposits, select it.'
          : outgoing
            ? 'If this withdrawal went to one of your own accounts, select the matching deposit.'
            : 'If this deposit came from one of your own accounts, select the matching withdrawal. If it was funded by several withdrawals from one account, select all of them.'}{' '}
        They then count as a transfer, not as money in or out.
      </p>
      {loading ? <p className="muted">Searching for matching entries</p> : null}
      {error ? <p className="error">{error.message}</p> : null}
      {cut ? <p className="muted">Only the first 200 entries in this period were searched. If the match is missing, pair from the other entry.</p> : null}
      {done && options.length === 0 ? (
        <p className="muted">
          No {otherKind} of {row.symbol} in another account within {PAIR_WINDOW_DAYS} days to pair with.
        </p>
      ) : null}
      {options.length > 0 ? (
        <>
          <ul className="review-options pair-options">
            {options.map((other) => (
              <li key={other.entryId}>
                <label className="check pair-choice">
                  {outgoing ? (
                    <input type="radio" name="pair" checked={chosen.includes(other.entryId)} onChange={() => setChosen([other.entryId])} />
                  ) : (
                    <input type="checkbox" checked={chosen.includes(other.entryId)} onChange={() => toggle(other.entryId)} />
                  )}
                  <EntryLine row={other} currency={currency} note={timeOffset(row.time, other.time)} />
                </label>
              </li>
            ))}
          </ul>
          {short ? (
            <p className="sub sub-warning">
              {outgoing ? 'This deposit is larger than the withdrawal.' : paying.length === 1 ? 'This withdrawal is less than the deposit.' : 'Together these withdrawals are less than the deposit.'} The rest counts as an external deposit.
            </p>
          ) : null}
          <div className="form-actions">
            <button
              type="button"
              className="primary"
              disabled={busy || chosen.length === 0}
              onClick={() =>
                onPair(
                  outgoing
                    ? { outEntryIds: [row.entryId], inEntryId: chosen[0]!, state: 'confirmed' }
                    : { outEntryIds: chosen, inEntryId: row.entryId, state: 'confirmed' },
                )
              }
            >
              Pair as transfer
            </button>
          </div>
        </>
      ) : null}
    </div>
  );
}

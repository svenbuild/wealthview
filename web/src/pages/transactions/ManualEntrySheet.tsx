// Side sheet to add a manual entry or change one: time (Swiss time), kind, account (or a new manual account), asset (or
// a new coin by its symbol), quantity, CHF value and a note. Stored like any other entry (see server/src/manual).
import { useState } from 'react';
import { MANUAL_KINDS, utcToSwiss, type ManualAccountRef, type ManualEntryRequest, type ManualKind, type ManualOptionsResponse } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { useApi } from '../../api/useApi';
import { chfValueText, parseChfValue } from '../../components/chfValue';
import { PageState } from '../../components/layout/Page';
import { DayField, FIRST_DAY } from '../../components/layout/Calendar';
import { Select } from '../../components/layout/Select';
import { Sheet } from '../../components/layout/Sheet';
import { ActionNote, ConfirmDelete, Field, FieldErrorsNote, useAction } from '../../components/manage/manage';
import { MASK, useAmountsHidden } from '../../components/privacy';

const MANUAL_KIND_LABELS: Record<ManualKind, string> = {
  income: 'Income (staking, interest, airdrop)',
  buy: 'Buy (paid in CHF)',
  sell: 'Sell (received CHF)',
  deposit: 'Deposit (from outside)',
  withdrawal: 'Withdrawal (to outside)',
  fee: 'Fee',
  transfer: 'Transfer between own accounts',
};

/** Value of the account and asset pickers for "a new one". */
const NEW = '__new';

interface FormState {
  localTime: string;
  kind: ManualKind;
  account: string;
  newAccount: string;
  toAccount: string;
  newToAccount: string;
  asset: string;
  newSymbol: string;
  quantity: string;
  chfValue: string;
  note: string;
}

function initialForm(request: ManualEntryRequest | null): FormState {
  const ref = (value: ManualAccountRef | null | undefined) => (value ? ('id' in value ? value.id : NEW) : '');
  const name = (value: ManualAccountRef | null | undefined) => (value && 'newName' in value ? value.newName : '');
  return {
    localTime: request?.localTime.slice(0, 16) ?? utcToSwiss(Date.now()).slice(0, 16),
    kind: request?.kind ?? 'income',
    account: ref(request?.account),
    newAccount: name(request?.account),
    toAccount: ref(request?.toAccount),
    newToAccount: name(request?.toAccount),
    asset: request ? ('id' in request.asset ? request.asset.id : NEW) : '',
    newSymbol: request && 'newSymbol' in request.asset ? request.asset.newSymbol : '',
    quantity: request?.quantity ?? '',
    chfValue: chfValueText(request?.chfValue),
    note: request?.note ?? '',
  };
}

type Errors = Partial<Record<keyof FormState, string>>;

/** The request of a filled form, or the errors of its fields. */
export function formRequest(form: FormState): { request: ManualEntryRequest } | { errors: Errors } {
  const errors: Errors = {};
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(form.localTime)) errors.localTime = 'Pick a date and time.';
  const accountRef = (value: string, name: string, field: 'account' | 'toAccount', nameField: 'newAccount' | 'newToAccount'): ManualAccountRef | null => {
    if (value === NEW) {
      if (!name.trim()) errors[nameField] = 'Name the new account.';
      return { newName: name.trim() };
    }
    if (!value) errors[field] = 'Pick an account.';
    return { id: value };
  };
  const account = accountRef(form.account, form.newAccount, 'account', 'newAccount');
  const toAccount = form.kind === 'transfer' ? accountRef(form.toAccount, form.newToAccount, 'toAccount', 'newToAccount') : null;
  if (toAccount && form.toAccount === form.account && form.account !== NEW) errors.toAccount = 'Pick another account than the one it leaves.';
  let asset: ManualEntryRequest['asset'] = { id: form.asset };
  if (form.asset === NEW) {
    const symbol = form.newSymbol.trim().toUpperCase();
    if (!/^[A-Z0-9]{2,12}$/.test(symbol)) errors.newSymbol = 'The ticker symbol, e.g. DOT (2 to 12 letters or digits).';
    asset = { newSymbol: symbol };
  } else if (!form.asset) errors.asset = 'Pick an asset.';
  const quantity = form.quantity.trim().replace(/['\s]/g, '');
  if (!/^\d+(\.\d+)?$/.test(quantity) || Number(quantity) <= 0) errors.quantity = 'A number above 0, e.g. 12.5';
  const chfValue = parseChfValue(form.chfValue);
  if (chfValue === undefined) errors.chfValue = 'Enter zero or more, e.g. 1250.50';
  else if ((form.kind === 'buy' || form.kind === 'sell') && !chfValue) errors.chfValue = form.kind === 'buy' ? 'Enter the CHF paid.' : 'Enter the CHF received.';
  if (form.note.length > 500) errors.note = 'At most 500 characters.';
  if (Object.keys(errors).length > 0) return { errors };
  return {
    request: {
      localTime: form.localTime,
      kind: form.kind,
      account: account!,
      ...(toAccount ? { toAccount } : {}),
      asset,
      quantity,
      chfValue: form.kind === 'transfer' ? null : (chfValue ?? null),
      note: form.note.trim() || null,
    },
  };
}

function AccountPicker({ id, value, name, options, error, nameError, label, onChange, onName }: {
  id: string;
  value: string;
  name: string;
  options: ManualOptionsResponse['accounts'];
  error?: string;
  nameError?: string;
  label: string;
  onChange(value: string): void;
  onName(value: string): void;
}) {
  return (
    <>
      <Field label={label} htmlFor={id} error={error}>
        <Select id={id} value={value} onChange={(event) => onChange(event.target.value)}>
          <option value="">Pick an account</option>
          <option value={NEW}>New manual account…</option>
          {options.map((account) => (
            <option key={account.id} value={account.id}>
              {account.manual ? `${account.name} (manual)` : `${account.sourceName} · ${account.name}`}
            </option>
          ))}
        </Select>
      </Field>
      {value === NEW ? (
        <Field label="Name of the new account" htmlFor={`${id}-name`} error={nameError} help="A manual account holds what no source reads, e.g. a paper wallet.">
          <input id={`${id}-name`} value={name} maxLength={60} autoComplete="off" onChange={(event) => onName(event.target.value)} />
        </Field>
      ) : null}
    </>
  );
}

interface ManualEntrySheetProps {
  /** The manual entry to change; null adds a new one. */
  editId: string | null;
  onClose(): void;
  /** A change was stored: the page reloads and shows the message. */
  onDone(message: string): void;
}

export function ManualEntrySheet({ editId, onClose, onDone }: ManualEntrySheetProps) {
  const options = useApi('manualOptions');
  return (
    <Sheet title={editId ? 'Change manual entry' : 'Add entry'} onClose={onClose}>
      <PageState loading={options.loading} error={options.error} />
      {options.data ? (
        editId ? (
          <StoredEntry editId={editId} options={options.data} onClose={onClose} onDone={onDone} />
        ) : (
          <ManualEntryForm editId={null} options={options.data} request={null} onClose={onClose} onDone={onDone} />
        )
      ) : null}
    </Sheet>
  );
}

/** Loads the stored request of a manual entry, then shows the form with it. */
function StoredEntry({ editId, options, onClose, onDone }: ManualEntrySheetProps & { editId: string; options: ManualOptionsResponse }) {
  const stored = useApi('manualEntry', { params: { id: editId } });
  return (
    <>
      <PageState loading={stored.loading} error={stored.error} />
      {stored.data ? <ManualEntryForm editId={editId} options={options} request={stored.data.request} onClose={onClose} onDone={onDone} /> : null}
    </>
  );
}

function ManualEntryForm({ editId, options, request, onClose, onDone }: ManualEntrySheetProps & { options: ManualOptionsResponse; request: ManualEntryRequest | null }) {
  // Amounts typed blind would be saved half-typed: privacy mode locks them (like the CHF value of an override).
  const hidden = useAmountsHidden();
  const [form, setForm] = useState(() => initialForm(request));
  const [errors, setErrors] = useState<Errors>({});
  const [now] = useState(Date.now);
  const action = useAction();
  const set = (changes: Partial<FormState>) => {
    setErrors({});
    setForm((current) => ({ ...current, ...changes }));
  };

  const save = () => {
    const result = formRequest(form);
    if ('errors' in result) {
      setErrors(result.errors);
      return;
    }
    void action.run(async () => {
      if (editId) await apiRequest('updateManualEntry', { params: { id: editId }, body: result.request });
      else await apiRequest('createManualEntry', { body: result.request });
      onDone(editId ? 'Manual entry saved. The numbers are recomputed.' : 'Entry added. The numbers are recomputed.');
      return null;
    });
  };
  const remove = () =>
    action.run(async () => {
      await apiRequest('deleteManualEntry', { params: { id: editId! }, body: {} });
      onDone('Manual entry deleted.');
      return null;
    });

  const valueLabel = form.kind === 'buy' ? 'CHF paid' : form.kind === 'sell' ? 'CHF received' : 'Value in CHF';
  const valueHelp =
    form.kind === 'buy' || form.kind === 'sell'
      ? 'The whole amount, fees included. The CHF count as paid in from outside (buy) or paid out (sell).'
      : form.kind === 'transfer'
        ? null
        : 'Empty = the market price of that day. For income, the value when you received it.';
  const [day = '', time = ''] = form.localTime.split('T');
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <Field label="Kind" htmlFor="manual-kind">
        <Select id="manual-kind" value={form.kind} onChange={(event) => set({ kind: event.target.value as ManualKind })}>
          {MANUAL_KINDS.map((kind) => (
            <option key={kind} value={kind}>
              {MANUAL_KIND_LABELS[kind]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="Date and time (Swiss time)" htmlFor="manual-time" error={errors.localTime}>
        <span className="day-time">
          <DayField id="manual-time" label="Date" value={day} min={FIRST_DAY} max={utcToSwiss(now).slice(0, 10)} onChange={(next) => set({ localTime: `${next}T${time || '12:00'}` })} />
          <input type="time" aria-label="Time" value={time} onChange={(event) => set({ localTime: `${day}T${event.target.value}` })} />
        </span>
      </Field>
      <AccountPicker
        id="manual-account"
        label={form.kind === 'transfer' ? 'From account' : 'Account'}
        value={form.account}
        name={form.newAccount}
        options={options.accounts}
        error={errors.account}
        nameError={errors.newAccount}
        onChange={(account) => set({ account })}
        onName={(newAccount) => set({ newAccount })}
      />
      {form.kind === 'transfer' ? (
        <AccountPicker
          id="manual-to-account"
          label="To account"
          value={form.toAccount}
          name={form.newToAccount}
          options={options.accounts}
          error={errors.toAccount}
          nameError={errors.newToAccount}
          onChange={(toAccount) => set({ toAccount })}
          onName={(newToAccount) => set({ newToAccount })}
        />
      ) : null}
      <Field label="Asset" htmlFor="manual-asset" error={errors.asset}>
        <Select id="manual-asset" value={form.asset} onChange={(event) => set({ asset: event.target.value })}>
          <option value="">Pick an asset</option>
          <option value={NEW}>New coin…</option>
          {options.assets.map((asset) => (
            <option key={asset.id} value={asset.id}>
              {asset.symbol === asset.name ? asset.symbol : `${asset.symbol} · ${asset.name}`}
            </option>
          ))}
        </Select>
      </Field>
      {form.asset === NEW ? (
        <Field label="Coin symbol" htmlFor="manual-symbol" error={errors.newSymbol} help="WealthView looks for its price by itself.">
          <input id="manual-symbol" value={form.newSymbol} maxLength={12} autoComplete="off" autoCapitalize="characters" onChange={(event) => set({ newSymbol: event.target.value })} />
        </Field>
      ) : null}
      <Field label="Quantity" htmlFor="manual-quantity" error={errors.quantity} help={hidden ? 'Amounts are hidden. Show them to enter amounts.' : undefined}>
        <input
          id="manual-quantity"
          inputMode="decimal"
          autoComplete="off"
          placeholder={hidden ? 'Hidden' : 'e.g. 12.5'}
          value={hidden && form.quantity ? MASK : form.quantity}
          disabled={hidden}
          onChange={(event) => set({ quantity: event.target.value })}
        />
      </Field>
      {form.kind === 'transfer' ? null : (
        <Field label={valueLabel} htmlFor="manual-value" error={errors.chfValue} help={valueHelp}>
          <input
            id="manual-value"
            inputMode="decimal"
            autoComplete="off"
            placeholder={hidden ? 'Hidden' : form.kind === 'buy' || form.kind === 'sell' ? 'e.g. 1250.50' : 'Market price'}
            value={hidden && form.chfValue ? MASK : form.chfValue}
            disabled={hidden}
            onChange={(event) => set({ chfValue: event.target.value })}
          />
        </Field>
      )}
      <Field label="Note" htmlFor="manual-note" error={errors.note}>
        <input id="manual-note" value={form.note} maxLength={500} autoComplete="off" placeholder="Optional" onChange={(event) => set({ note: event.target.value })} />
      </Field>
      <FieldErrorsNote errors={errors} />
      <ActionNote action={action} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={action.busy || hidden}>
          {editId ? 'Save entry' : 'Add entry'}
        </button>
        <button type="button" onClick={onClose}>
          Cancel
        </button>
      </div>
      {editId ? (
        <div className="sheet-part">
          <ConfirmDelete label="Delete manual entry" button="Delete entry" busy={action.busy} onDelete={() => void remove()}>
            Delete this manual entry? This cannot be undone.
          </ConfirmDelete>
        </div>
      ) : null}
    </form>
  );
}

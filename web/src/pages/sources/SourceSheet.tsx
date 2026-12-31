// Side sheet to add a source or edit one: name and the connector's fields, then (when editing) test the connection,
// sync now, the accounts it found, and delete.
import { useState, type ComponentType, type ReactNode } from 'react';
import { accountName, type Account, type ConnectorInfo, type SourceDto, type SourceKind, type TestResult, type UpdateSourceRequest } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { Info } from '../../components/Info';
import { Value } from '../../components/Value';
import { Sheet } from '../../components/layout/Sheet';
import { historySettled } from '../../components/layout/WarningStrip';
import { formatTime } from '../../components/format';
import { ActionNote, ConfirmDelete, Field, FieldErrorsNote, StatusLabel, useAction } from '../../components/manage/manage';
import { ConfigFields } from './ConfigFields';
import { RaiffeisenSetup } from './RaiffeisenSetup';
import { FinanzenInvestSetup } from './setup/FinanzenInvest';
import { addedText, type SetupProps } from './setup/kinds';
import { KrakenSetup } from './setup/Kraken';
import { RevolutSetup } from './setup/Revolut';
import { RevolutXSetup } from './setup/RevolutX';
import { WalletSetup } from './setup/Wallet';
import { configChanged, dangerousText, initialValues, splitValues, validateValues, type FieldErrors } from './configValues';

/** "1 account", "3 accounts" (no-break space, so number and word stay together). */
export function accountCount(count: number): string {
  return `${count}\u00a0${count === 1 ? 'account' : 'accounts'}`;
}

/** How each kind is set up. When editing, the stored settings come first. */
const SETUPS: Record<Exclude<SourceKind, 'raiffeisen'>, ComponentType<SetupProps>> = {
  kraken: KrakenSetup,
  revolutx: RevolutXSetup,
  onekey: WalletSetup,
  revolut: RevolutSetup,
  finanzeninvest: FinanzenInvestSetup,
};

export interface SourceSheetProps {
  connectors: ConnectorInfo[];
  /** See SetupProps. */
  returnUrl: string | null;
  /** The source to edit; null adds a new one of `kind`. */
  source: SourceDto | null;
  kind: SourceKind;
  /** The kinds to pick from while adding; none in the first setup, where they are picked already. */
  picker: ReactNode;
  /** One of several sources: where it stands and the way on, instead of what manages a source. */
  flow: ReactNode;
  onClose(): void;
  /** Something was stored: the page reloads, closes the sheet and shows the message. */
  onDone(message: string): void;
  onSync(source: SourceDto): Promise<string>;
  /** A source was made and its setup goes on: the sheet stays and shows it. */
  onCreated(source: SourceDto): void;
  /** An account has another name: the pages load again, the sheet stays open. */
  onRenamed(): void;
}

/** The name of an account on every page, changed in place: saved when the field is left or with Enter. */
function AccountLabel({ account, onRenamed }: { account: Account; onRenamed(): void }) {
  const [label, setLabel] = useState(accountName(account));
  const saving = useAction();
  const save = () => {
    if (label.trim() === accountName(account)) return;
    void saving.run(async () => {
      await apiRequest('renameAccount', { params: { accountId: account.id }, body: { label } });
      if (label.trim() === '') setLabel(account.name);
      onRenamed();
      return null;
    });
  };
  return (
    <>
      <input
        className="account-label"
        aria-label={`Name of ${account.name}`}
        value={label}
        placeholder={account.name}
        maxLength={60}
        autoComplete="off"
        onChange={(event) => setLabel(event.target.value)}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
        }}
      />
      <ActionNote action={saving} />
    </>
  );
}

export function SourceSheet({ connectors, returnUrl, source, kind, picker, flow, onClose, onDone, onSync, onRenamed, onCreated }: SourceSheetProps) {
  const connector = connectors.find((item) => item.kind === kind)!;
  // Its accounts are part of the setup, and its mailbox is tested there.
  const isRaiffeisen = kind === 'raiffeisen';
  const fields = isRaiffeisen ? connector.configFields.filter((field) => !field.key.startsWith('mail')) : connector.configFields;
  const [name, setName] = useState(source?.name ?? connector.displayName);
  const [values, setValues] = useState(() => initialValues(fields, source?.config));
  const [errors, setErrors] = useState<FieldErrors>({});
  // Creating a source can continue in this sheet. Keep its guide open until the user leaves it.
  const [editing] = useState(source !== null && !flow);
  const [expanded, setExpanded] = useState(false);
  const [test, setTest] = useState<TestResult | null>(null);
  const [testing, setTesting] = useState(false);
  const save = useAction();
  const tools = useAction();
  // The setup changed what is stored, an account from a file for example: the fields show it.
  const stored = JSON.stringify([source?.id, source?.config]);
  const [shown, setShown] = useState(stored);
  if (stored !== shown) {
    setShown(stored);
    setName(source?.name ?? connector.displayName);
    setValues(initialValues(fields, source?.config));
  }
  const Setup = kind === 'raiffeisen' ? null : SETUPS[kind];
  const secretStored = source?.hasSecret === true;
  const restartsHistory = source !== null && configChanged(fields, values, source.config);

  /** Optional keys that are stored, by what they are together. */
  const optional = fields.filter((field) => field.removableAs && source?.storedSecrets.includes(field.key));
  const removable = [...new Set(optional.map((field) => field.removableAs!))].map((name) => [name, optional.filter((field) => field.removableAs === name).map((field) => field.key)] as const);

  const submit = () => {
    const found = validateValues(fields, values, secretStored);
    const nameDanger = dangerousText(name, false);
    if (!name.trim()) found.name = 'Required.';
    else if (nameDanger) found.name = nameDanger;
    setErrors(found);
    if (Object.keys(found).length > 0) return;
    const { config, secrets } = splitValues(fields, values);
    void save.run(async () => {
      if (!source) {
        await apiRequest('createSource', { body: { kind, name: name.trim(), config, secrets } });
        onDone(addedText(name.trim(), kind));
        return null;
      }
      const body: UpdateSourceRequest = {};
      if (name.trim() !== source.name) body.name = name.trim();
      // What the form does not show stays as it is.
      if (restartsHistory) body.config = { ...Object.fromEntries(Object.entries(source.config).filter(([key]) => !fields.some((field) => field.key === key))), ...config };
      if (Object.keys(secrets).length > 0) body.secrets = secrets;
      if (Object.keys(body).length === 0) return 'Nothing changed.';
      await apiRequest('updateSource', { params: { sourceId: source.id }, body });
      onDone(`${name.trim()} saved.`);
      return null;
    });
  };

  const accounts = source ? (
              <dl className="facts">
                {source.accounts.map((account) => (
                  <div key={`${account.id} ${accountName(account)}`} className="facts-row">
                    <dt>
                      <AccountLabel account={account} onRenamed={onRenamed} />
                    </dt>
                    <dd>
                      {isRaiffeisen ? (
                        <span className="muted">… {account.externalId.slice(-4)}</span>
                      ) : account.backfillComplete ? (
                        <StatusLabel tone="ok">History complete</StatusLabel>
                      ) : historySettled(source) ? (
                        <StatusLabel tone="problem">History incomplete</StatusLabel>
                      ) : (
                        <StatusLabel tone="busy">Reading the history</StatusLabel>
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
  ) : null;

  const form = (
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <Field label="Name" htmlFor="source-name" error={errors.name}>
          <input
            id="source-name"
            value={name}
            autoComplete="off"
            onChange={(event) => {
              setErrors({});
              setName(event.target.value);
            }}
          />
        </Field>
        <ConfigFields
          fields={fields}
          values={values}
          errors={errors}
          secretStored={source?.storedSecrets ?? []}
          onChange={(next) => {
            // Errors belong to field positions; after a change they are checked again on the next save.
            setErrors({});
            setValues(next);
          }}
        />
        {restartsHistory ? (
          <p className="note">
            Changed wallets or settings: the next sync reads the whole history of this source again. Accounts of removed wallets or addresses are deleted
            with their entries and overrides.
          </p>
        ) : null}
        <FieldErrorsNote errors={errors} />
        <ActionNote action={save} />
        <div className="form-actions">
          <button type="submit" className="primary" disabled={save.busy}>
            {source ? 'Save' : 'Add source'}
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </form>
  );

  const guide = Setup === null ? (
    <RaiffeisenSetup source={source} accounts={editing ? null : accounts} onCreated={onCreated} onChanged={onRenamed} />
  ) : (
    <Setup source={source} returnUrl={returnUrl} onCreated={onCreated} onChanged={onRenamed} onDone={onDone} />
  );

  return (
    <Sheet title={source && !flow ? `Edit ${source.name}` : `Add ${connector.displayName}`} onClose={onClose}>
      {source ? null : picker}
      {editing ? form : guide}
      {flow}
      {flow || (isRaiffeisen && !source) ? null : (
        <details className="sheet-part source-details" open={expanded} onToggle={(event) => setExpanded(event.currentTarget.open)}>
          <summary>{editing ? 'Show setup steps' : source ? 'Name and settings by hand' : 'Enter everything by hand'}</summary>
          {expanded ? (editing ? guide : form) : null}
        </details>
      )}

      {source && !flow ? (
        <>
          <div className="sheet-part">
            <h3>{isRaiffeisen ? 'Sync' : 'Connection'}</h3>
            <div className="buttons">
              {isRaiffeisen ? null : (
              <button
                type="button"
                disabled={tools.busy}
                onClick={() =>
                  tools.run(async () => {
                    setTest(null);
                    setTesting(true);
                    try {
                      setTest(await apiRequest('testSource', { params: { sourceId: source.id }, body: {} }));
                    } finally {
                      setTesting(false);
                    }
                    return null;
                  })
                }
              >
                Test connection
              </button>
              )}
              <button type="button" disabled={tools.busy} onClick={() => tools.run(() => onSync(source))}>
                Sync now
              </button>
              {removable.map(([name, keys]) => (
                <button
                  key={name}
                  type="button"
                  disabled={tools.busy}
                  onClick={() =>
                    tools.run(async () => {
                      await apiRequest('updateSource', { params: { sourceId: source.id }, body: { removeSecrets: keys } });
                      onDone(`${name} removed.`);
                      return null;
                    })
                  }
                >
                  Remove {name}
                </button>
              ))}
            </div>
            {testing ? (
              <p className="note test-result" role="status">
                <StatusLabel tone="busy">Testing the connection</StatusLabel>
                {source.status === 'syncing' ? (
                  <span className="sub">A sync of this source is running. While the source pauses for its rate limit, the test waits too (up to 5 minutes).</span>
                ) : null}
              </p>
            ) : null}
            {test ? (
              <div className={test.ok ? 'note note-ok test-result' : 'note note-problem test-result'} role="status">
                <StatusLabel tone={test.ok ? 'ok' : 'problem'}>{test.ok ? 'Connection works' : 'Connection failed'}</StatusLabel>
                <span className="sub">{test.message}</span>
                {(test.warnings ?? []).map((warning) => (
                  <span key={warning} className="sub sub-warning">
                    {warning}
                  </span>
                ))}
              </div>
            ) : null}
            <ActionNote action={tools} />
          </div>

          {source.accounts.length > 0 && (!isRaiffeisen || editing) ? (
            <div className="sheet-part">
              <div className="with-info">
                <h3>Accounts</h3>
                <Info>Click a name to change it. It is the one every page shows; empty brings back the name of the source.</Info>
              </div>
              {accounts}
              {source.lastOkAt ? <p className="sub">Last successful sync {formatTime(source.lastOkAt)}</p> : null}
            </div>
          ) : null}

          <div className="sheet-part">
            <h3>Delete</h3>
            <ConfirmDelete
              label={`Delete ${source.name}`}
              button="Delete source"
              busy={tools.busy}
              onDelete={() =>
                void tools.run(async () => {
                  await apiRequest('deleteSource', { params: { sourceId: source.id }, body: {} });
                  onDone(`${source.name} deleted.`);
                  return null;
                })
              }
            >
              Delete {source.name} with its {accountCount(source.accounts.length)} and <Value value={source.entriesCount} format="count" /> entries? Overrides of these entries are deleted too.
              This cannot be undone.
            </ConfirmDelete>
          </div>
        </>
      ) : null}
    </Sheet>
  );
}

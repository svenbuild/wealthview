// Raiffeisen in three steps, each of which can wait: the files of the accounts, a mailbox for what comes later, and the
// bank that writes to it. Nothing has to be typed but the address of the mailbox and its password.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { accountName, mailProviderOf, NO_PASSWORD_TEXT, type Account, type SourceDto } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { formatLongDay, formatShortDay } from '../../components/format';
import { ActionNote, Field, StatusLabel, useAction } from '../../components/manage/manage';
import { Value } from '../../components/Value';
import { importAny, importFiles } from '../../components/upload';
import type { SetupProps } from './setup/kinds';
import { CopyButton, DropFiles, OpenPage, Step, Steps } from './setup/Steps';

/** `accounts`: the list of the accounts, to see and to name them. */
export function RaiffeisenSetup({ source, accounts, onCreated, onChanged }: Omit<SetupProps, 'returnUrl' | 'onDone'> & { accounts: ReactNode }) {
  const mailbox = source?.mailbox;
  const connected = Boolean(mailbox?.address);
  // Another service brings the mails: nothing to set up.
  const served = mailbox?.folder === true && !connected;
  return (
    <Steps>
      <Step number={1} title="Import your accounts' CSV files" done={source !== null}>
        <Files source={source} onCreated={onCreated} onChanged={onChanged} />
        {accounts}
      </Step>
      <Step number={2} title="Import new transactions automatically" done={served || (connected && mailbox?.problem !== 'password')} optional={!connected && !served} waits={source === null}>
        {source ? <Mailbox source={source} onChanged={onChanged} /> : null}
      </Step>
      {served ? null : (
        <Step number={3} title="Have the bank email that mailbox" done={Boolean(mailbox?.lastMail)} waits={!connected}>
          {source && connected ? <FirstMail source={source} onChanged={onChanged} /> : null}
        </Step>
      )}
    </Steps>
  );
}

/** With the end of its IBAN, when its name does not say it. */
const withDigits = (account: Account) => {
  const digits = account.externalId.slice(-4);
  return accountName(account).includes(digits) ? accountName(account) : `${accountName(account)} … ${digits}`;
};

function Files({ source, onCreated, onChanged }: Omit<SetupProps, 'returnUrl' | 'onDone'>) {
  const action = useAction();
  const read = (files: File[]) =>
    void action.run(async () => {
      if (source) {
        // Also when one of them fails: the ones before it are stored.
        return await importFiles(source, files).finally(onChanged);
      }
      const [first, ...rest] = files as [File, ...File[]];
      const { sources } = await importAny([first], null);
      const made = sources[0]!;
      try {
        await importAny(rest, null);
      } finally {
        onCreated(made);
        onChanged();
      }
      return null;
    });
  return (
    <>
      {source ? null : (
        <>
          <OpenPage link="raiffeisen">Open E-Banking</OpenPage>
          <p>
            Export each account as a <b>CSV</b> file. WealthView creates the accounts from these files.
          </p>
        </>
      )}
      <DropFiles label="Your accounts' CSV files" text={source ? 'Add more files' : 'Drop files here or choose them'} busy={action.busy} accept=".csv" onFiles={read} />
      <ActionNote action={action} />
    </>
  );
}

const MAIL_KEYS = ['mailAddress', 'mailServer', 'mailPort', 'mailAccounts'];
/** As the server asks for (short ones could not be kept out of its messages). */
const SHORTEST = 8;

/** As it is stored now: a file added on another device may have brought an account since. */
const latestConfig = async ({ id, config }: SourceDto) => (await apiRequest('sources')).sources.find((item) => item.id === id)?.config ?? config;

function Mailbox({ source, onChanged }: { source: SourceDto; onChanged(): void }) {
  const mailbox = source.mailbox!;
  const ended = mailbox.problem === 'password';
  const [editing, setEditing] = useState(false);
  const action = useAction();
  if (mailbox.folder && !mailbox.address && !editing) {
    return (
      <>
        <p>This server already receives the bank's emails from another service. You don't need to connect a mailbox.</p>
        <button type="button" className="quiet" onClick={() => setEditing(true)}>
          Connect one anyway
        </button>
      </>
    );
  }
  if (mailbox.address && !ended && !editing) {
    const remove = () =>
      action.run(async () => {
        const config = Object.fromEntries(Object.entries(await latestConfig(source)).filter(([key]) => !MAIL_KEYS.includes(key)));
        await apiRequest('updateSource', { params: { sourceId: source.id }, body: { config, removeSecrets: ['mailPassword'] } });
        onChanged();
        return 'Mailbox disconnected.';
      });
    return (
      <>
        <p>
          WealthView reads the bank's emails in <b>{mailbox.address}</b>. It changes nothing there and opens no other emails.
        </p>
        {mailbox.problem === 'server' ? <p className="sub sub-warning">{source.lastError}</p> : null}
        <div className="buttons">
          <button type="button" className="small" disabled={action.busy} onClick={() => action.run(async () => (await apiRequest('testSource', { params: { sourceId: source.id }, body: {} })).message)}>
            Test
          </button>
          <button type="button" className="small" onClick={() => setEditing(true)}>
            Change
          </button>
          <button type="button" className="small" disabled={action.busy} onClick={() => void remove()}>
            Remove
          </button>
        </div>
        <ActionNote action={action} />
      </>
    );
  }
  return (
    <>
      {ended ? (
        <p className="note note-problem" role="alert">
          {mailbox.address} no longer accepts the password. Create a new one and enter it here.
        </p>
      ) : null}
      <MailboxForm
        source={source}
        onSaved={() => {
          setEditing(false);
          onChanged();
        }}
      />
    </>
  );
}

function MailboxForm({ source, onSaved }: { source: SourceDto; onSaved(): void }) {
  const text = (key: string) => String(source.config[key] ?? '');
  const [address, setAddress] = useState(text('mailAddress'));
  const [password, setPassword] = useState('');
  const [host, setHost] = useState(text('mailServer'));
  const [port, setPort] = useState(text('mailPort') || '993');
  const action = useAction();
  const provider = mailProviderOf(address);
  const known = provider?.known ?? null;
  const other = provider !== null && !known && !provider.refused;
  const own = known?.password !== 'mail';
  const isReady = provider !== null && !provider.refused && password.trim().length >= SHORTEST && (known !== null || (host.trim() !== '' && Number(port) > 0));
  const save = () =>
    action.run(async () => {
      const kept = Object.fromEntries(Object.entries(await latestConfig(source)).filter(([key]) => !MAIL_KEYS.slice(0, 3).includes(key)));
      const config = { ...kept, mailAddress: address.trim(), ...(known ? {} : { mailServer: host.trim(), mailPort: Number(port) }) };
      await apiRequest('updateSource', { params: { sourceId: source.id }, body: { config, secrets: { mailPassword: password } } });
      onSaved();
      return null;
    });
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <p className="lead">The bank can email you about every transaction. A separate free mailbox just for these emails works best.</p>
      <Field label="Email address" htmlFor="mail-address" error={provider?.refused ? NO_PASSWORD_TEXT : null}>
        <input id="mail-address" type="email" inputMode="email" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="name@example.org" value={address} onChange={(event) => setAddress(event.target.value)} />
      </Field>
      {other ? (
        <div className="mail-server">
          <Field label="Mail server (IMAP)" htmlFor="mail-server" help="You'll find it in your provider's help pages.">
            <input id="mail-server" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="imap.example.org" value={host} onChange={(event) => setHost(event.target.value)} />
          </Field>
          <Field label="Port" htmlFor="mail-port">
            <input id="mail-port" inputMode="numeric" value={port} onChange={(event) => setPort(event.target.value)} />
          </Field>
        </div>
      ) : null}
      <Field
        label="Mailbox password for WealthView"
        htmlFor="mail-password"
        help={
          known ? (
            <>
              {own ? 'Not your normal password. Create one just for WealthView with your email provider: ' : 'The password for this mailbox. '}
              <a href={known.help.url} target="_blank" rel="noreferrer">
                {own ? `create one at ${known.name}` : `${known.name} help`}
              </a>
              . {known.help.text}
            </>
          ) : (
            'If your email provider supports app passwords, create one just for WealthView instead of using your normal password.'
          )
        }
      >
        <input id="mail-password" type="password" autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} />
      </Field>
      <ActionNote action={action} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={!isReady || action.busy}>
          {action.busy ? 'Testing' : 'Test and connect'}
        </button>
      </div>
    </form>
  );
}

/** While the sheet waits for the first mail, the mailbox is looked into this often. */
const LOOK_EVERY_MS = 30_000;
const SYNC_TAKES_MS = 4000;

function FirstMail({ source, onChanged }: { source: SourceDto; onChanged(): void }) {
  const { address, lastMail, waiting, gaps, refused, unread, problem } = source.mailbox!;
  const action = useAction();
  const changed = useRef(onChanged);
  changed.current = onChanged;
  const looks = !lastMail && problem !== 'password';
  useEffect(() => {
    if (!looks) return;
    let late: ReturnType<typeof setTimeout> | undefined;
    const look = () =>
      void apiRequest('syncSource', { params: { sourceId: source.id }, body: {} }).then(
        () => (late = setTimeout(() => changed.current(), SYNC_TAKES_MS)),
        () => {},
      );
    const timer = setInterval(look, LOOK_EVERY_MS);
    return () => {
      clearInterval(timer);
      clearTimeout(late);
    };
  }, [looks, source.id]);
  const nameOf = (iban: string) => source.accounts.find((account) => account.externalId === iban);
  return (
    <>
      {lastMail ? null : (
        <>
        <OpenPage link="raiffeisen">Open E-Banking</OpenPage>
        <ol className="bank-steps">
          <li>
            Open <b>Profil</b>, then <b>Benachrichtigungen</b> in the E-Banking.
          </li>
          <li>
            <b>Neue Benachrichtigung</b>: every account transaction, as an email to <b>{address}</b>. <CopyButton text={address!} label="email address of the mailbox" />
          </li>
          <li>
            Choose <b>Mit Details</b>: amount, text and new balance.
          </li>
          <li>Do the same for each account. The emails must be in German.</li>
        </ol>
        </>
      )}
      <p role="status">
        {lastMail ? (
          <StatusLabel tone="ok">
            Emails are arriving, the last one on {formatShortDay(lastMail.slice(0, 10))}, {lastMail.slice(11)}
          </StatusLabel>
        ) : (
          <StatusLabel tone="busy">Waiting for the first email</StatusLabel>
        )}
      </p>
      {lastMail ? null : <p className="sub">Tip: make a small transfer, for example between two of your accounts, to trigger an email. This page checks every 30 seconds, and WealthView keeps checking after you close it.</p>}
      {waiting.map((item) => (
        <div key={item.key} className="which-account">
          <p>
            Which account is <b>{item.name}</b>? On {formatLongDay(item.day)} it held <Value value={Number(item.balance)} format="money" /> CHF.
          </p>
          <div className="buttons">
            {source.accounts.map((account) => (
              <button
                key={account.id}
                type="button"
                className="small"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    await apiRequest('assignMails', { params: { sourceId: source.id }, body: { key: item.key, iban: account.externalId } });
                    onChanged();
                    return null;
                  })
                }
              >
                {withDigits(account)}
              </button>
            ))}
          </div>
        </div>
      ))}
      <ActionNote action={action} />
      {gaps.map((gap) => {
        const account = nameOf(gap.iban);
        return (
          <p key={`${gap.iban} ${gap.to}`} className="sub sub-warning">
            {account ? accountName(account) : gap.iban}: transactions between {formatLongDay(gap.from)} and {formatLongDay(gap.to)} are missing. Import that account's CSV file above to add them.
          </p>
        );
      })}
      {refused > 0 ? <p className="sub sub-warning">{refused === 1 ? 'One email' : `${refused} emails`} claiming to be from the bank had no valid signature and {refused === 1 ? 'was' : 'were'} ignored. Forwarding can break the signature, so have the bank email this mailbox directly.</p> : null}
      {unread > 0 ? <p className="sub sub-warning">{unread === 1 ? 'One email' : `${unread} emails`} from the bank could not be read. Only German emails are supported, so set E-Banking to German.</p> : null}
    </>
  );
}

// Revolut in two ways: the statements of the app, which need nothing, or the bookings by themselves through Enable Banking,
// which is free for one's own accounts and takes the bank's permission every half year.
import { useState } from 'react';
import { API_ROUTES, type SourceDto } from '@wealthview/shared';
import { apiRequest } from '../../../api/client';
import { formatLongDay } from '../../../components/format';
import { Info } from '../../../components/Info';
import { ActionNote, Field, useAction } from '../../../components/manage/manage';
import { importAny } from '../../../components/upload';
import { leaveForBank } from './bank';
import type { SetupProps } from './kinds';
import { PublicKey } from './PublicKey';
import { CopyRow, DropFiles, OpenPage, Step, Steps } from './Steps';

const LOCAL = 'https://localhost';

/** Where the bank sends the browser back to. Banks take only https; without it the address is pasted by hand. */
export function returnAddress(known: string | null, { protocol, hostname, origin }: Pick<Location, 'protocol' | 'hostname' | 'origin'> = window.location): string {
  return known ?? `${protocol === 'https:' && hostname !== 'localhost' ? origin : LOCAL}${API_ROUTES.bankCallback.path}`;
}

export function RevolutSetup({ source, returnUrl, onCreated, onChanged }: SetupProps) {
  const [automatic, setAutomatic] = useState(false);
  const action = useAction();
  const hasApp = Boolean(source?.config.appId);
  const address = typeof source?.config.returnUrl === 'string' ? source.config.returnUrl : returnAddress(returnUrl);
  const allowed = source?.consent?.validUntil ?? null;
  const read = (files: File[]) =>
    void action.run(async () => {
      const { sources, text } = await importAny(files, source).finally(onChanged);
      if (!source && sources[0]) onCreated(sources[0]);
      return text;
    });
  return (
    <Steps>
      {hasApp ? null : (
        <Step number={1} title="Drop the statements of your account" done={source !== null}>
          {source ? null : (
            <>
              <OpenPage link="revolut">Open Revolut</OpenPage>
              <p>
                In the app or on this page: your account, <b>More</b>, <b>Statement</b>, the longest time, <b>Excel</b>. One file for each currency.
              </p>
            </>
          )}
          <DropFiles label="Statements of Revolut" text={source ? 'Add more files' : 'Drop the files here, or pick them'} busy={action.busy} onFiles={read} />
          <ActionNote action={action} />
        </Step>
      )}
      <Step number={hasApp ? 1 : 2} title="Get new bookings by themselves" optional={!hasApp} done={hasApp}>
        {hasApp ? null : automatic ? (
          <Application source={source} address={address} known={returnUrl !== null} onSaved={(made) => (source ? onChanged() : onCreated(made))} />
        ) : (
          <>
            <p className="lead">
              Through Enable Banking, a licensed service. Free for your own accounts, takes about five minutes.
              <Info>Enable Banking may read bank accounts in Europe for its users. Your bookings go from Revolut through it to WealthView, read-only. Revolut asks for your permission again every 180 days.</Info>
            </p>
            <button type="button" className="small" onClick={() => setAutomatic(true)}>
              Set it up
            </button>
          </>
        )}
      </Step>
      <Step number={hasApp ? 2 : 3} title="Allow the access at Revolut" done={allowed !== null && Date.parse(allowed) > Date.now()} waits={!hasApp}>
        {hasApp && source ? <Allow source={source} address={address} onChanged={onChanged} /> : null}
      </Step>
    </Steps>
  );
}

function Application({ source, address, known, onSaved }: { source: SourceDto | null; address: string; /** The server knows its address itself. */ known: boolean; onSaved(source: SourceDto): void }) {
  const [appId, setAppId] = useState('');
  const action = useAction();
  const page = `${new URL(address).origin}/`;
  const save = () =>
    action.run(async () => {
      const config = { ...source?.config, appId: appId.trim(), ...(known ? {} : { returnUrl: address }) };
      const answer = source
        ? await apiRequest('updateSource', { params: { sourceId: source.id }, body: { config, ownKey: true } })
        : await apiRequest('createSource', { body: { kind: 'revolut', name: 'Revolut', config, secrets: {}, ownKey: true } });
      onSaved(answer.source);
      return null;
    });
  return (
    <>
      <div className="buttons">
        <OpenPage link="enableBankingLogin">Sign in with your mail address</OpenPage>
        <OpenPage link="enableBankingApps">Open API applications</OpenPage>
      </div>
      <p>
        Under <b>Add a new application</b> enter this, then press <b>Register</b>:
      </p>
      <dl className="copy-rows">
        <div className="copy-row">
          <dt>Environment</dt>
          <dd>Production</dd>
        </div>
        <div className="copy-row">
          <dt>Private key</dt>
          <dd>Do not let it make one: give it this public key</dd>
        </div>
      </dl>
      <PublicKey kind="revolut" fileName="wealthview-public.pem" />
      <dl className="copy-rows">
        <CopyRow label="Application name" value="WealthView" />
        <CopyRow label="Allowed redirect URLs" value={address} name="redirect URL" />
        <CopyRow label="Description" value="My own accounts" />
        <div className="copy-row">
          <dt>Email for data protection</dt>
          <dd>Your own</dd>
        </div>
        <CopyRow label="Privacy policy and terms" value={page} name="address for privacy policy and terms">
          {page} <Info>Enable Banking asks for both, but does not look at them while only your own accounts are linked.</Info>
        </CopyRow>
      </dl>
      <p>
        Then press <b>Link accounts</b> at the new application and pick Revolut. Only accounts linked there can be read.
      </p>
      <form
        className="form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <Field label="Application ID" htmlFor="revolut-app" help="It stands at the application, like aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.">
          <input id="revolut-app" autoComplete="off" autoCapitalize="none" spellCheck={false} value={appId} onChange={(event) => setAppId(event.target.value)} />
        </Field>
        <ActionNote action={action} />
        <div className="form-actions">
          <button type="submit" className="primary" disabled={appId.trim() === '' || action.busy}>
            {action.busy ? 'Checking' : 'Check'}
          </button>
        </div>
      </form>
    </>
  );
}

function Allow({ source, address, onChanged }: { source: SourceDto; address: string; onChanged(): void }) {
  const [waiting, setWaiting] = useState(false);
  const [back, setBack] = useState('');
  const action = useAction();
  // The browser cannot come back to WealthView: the page after the bank stays empty.
  const pastes = address.startsWith(`${LOCAL}/`);
  const until = source.consent?.validUntil ?? null;
  const allow = () => {
    // Opened with the tap itself: a browser blocks one that opens later.
    const tab = pastes ? window.open('', '_blank') : null;
    void action
      .run(async () => {
        const { url } = await apiRequest('startConsent', { params: { sourceId: source.id }, body: {} });
        if (tab) {
          tab.opener = null;
          tab.location.href = url;
        } else leaveForBank(url);
        setWaiting(pastes);
        return null;
      })
      .then((ok) => {
        if (!ok) tab?.close();
      });
  };
  const finish = () =>
    action.run(async () => {
      await apiRequest('finishConsent', { body: { address: back } });
      setWaiting(false);
      onChanged();
      return 'Access allowed. The bookings arrive with the sync that runs now.';
    });
  return (
    <>
      {until ? <p>Allowed until {formatLongDay(until)}.</p> : null}
      <button type="button" className={until ? 'small' : 'primary'} disabled={action.busy} onClick={allow}>
        {until ? 'Renew' : 'Allow access'}
      </button>
      {waiting ? (
        <form
          className="form paste-back"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void finish();
          }}
        >
          <Field label="Address of the page after it" htmlFor="revolut-back" help="After you allowed it, a page opens that cannot be shown. That is right: copy its whole address from the address bar.">
            <input id="revolut-back" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={`${LOCAL}/...`} value={back} onChange={(event) => setBack(event.target.value)} />
          </Field>
          <div className="form-actions">
            <button type="submit" className="primary" disabled={back.trim() === '' || action.busy}>
              Finish
            </button>
          </div>
        </form>
      ) : null}
      <ActionNote action={action} />
    </>
  );
}

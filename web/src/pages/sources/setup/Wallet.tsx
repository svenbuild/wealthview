// A wallet: one thing to paste. What it is, the server finds out; a key of a data service is asked only where one is needed.
import { useEffect, useRef, useState } from 'react';
import { LINKS, type RecognizedWallet } from '@wealthview/shared';
import { apiRequest } from '../../../api/client';
import { Info } from '../../../components/Info';
import { ActionNote, Field, StatusLabel, useAction } from '../../../components/manage/manage';
import { dangerousText } from '../configValues';
import { addedText, syncSoon, type SetupProps } from './kinds';
import { ScanButton } from './Scan';
import { OpenPage, Step, Steps } from './Steps';

/** Where each app shows the public key of a Bitcoin account. */
const WHERE: [string, string, keyof typeof LINKS][] = [
  ['Ledger', 'Account, wrench, Advanced', 'ledgerKey'],
  ['Trezor', 'Account, Details, Show public key', 'trezorKey'],
  ['OneKey', 'Name of the account, Edit, three dots, Export public key', 'onekeyKey'],
];

const KEYS = {
  etherscanApiKey: { name: 'Etherscan', link: 'etherscanKeys' },
  blockscoutApiKey: { name: 'Blockscout', link: 'blockscoutKeys' },
} as const;

/** The user has stopped typing. */
const PAUSE_MS = 500;
/** Shorter is neither a key nor an address yet. */
const SHORTEST = 26;

type Lists = Record<string, unknown>;
/** The wallets of both, list by list. */
const joined = (config: Lists, more: Lists): Lists => ({ ...config, ...Object.fromEntries(Object.entries(more).map(([key, items]) => [key, [...((config[key] as unknown[] | undefined) ?? []), ...(items as unknown[])]])) });

export function WalletSetup({ source, onDone }: SetupProps) {
  const [text, setText] = useState('');
  const [found, setFound] = useState<RecognizedWallet[]>([]);
  const [chosen, setChosen] = useState<RecognizedWallet | null>(null);
  const [more, setMore] = useState(false);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const look = useAction();
  const save = useAction();
  const danger = dangerousText(text, false);
  const asked = useRef('');

  const { run } = look;
  useEffect(() => {
    const value = text.trim();
    asked.current = value;
    if (value.length < SHORTEST || danger) return;
    const timer = setTimeout(
      () =>
        void run(async () => {
          const { found: wallets } = await apiRequest('recognizeWallet', { params: { kind: 'onekey' }, body: { text: value } });
          // Something else was pasted meanwhile.
          if (asked.current !== value) return null;
          setFound(wallets);
          setChosen(wallets.length === 1 ? wallets[0]! : null);
          return null;
        }),
      PAUSE_MS,
    );
    return () => clearTimeout(timer);
  }, [text, danger, run]);

  const change = (value: string) => {
    setText(value);
    setFound([]);
    setChosen(null);
    setMore(false);
    look.reset();
  };
  const wallet = more && chosen?.more ? chosen.more : chosen;
  const missing = (wallet?.needs ?? []).filter((key) => !source?.storedSecrets.includes(key)) as (keyof typeof KEYS)[];
  const isReady = wallet !== null && missing.every((key) => (keys[key] ?? '').trim().length >= 8);
  const add = () =>
    save.run(async () => {
      const secrets = Object.fromEntries(missing.map((key) => [key, keys[key]!.trim()]));
      if (source) {
        const stored = (await apiRequest('sources')).sources.find((item) => item.id === source.id) ?? source;
        await apiRequest('updateSource', { params: { sourceId: source.id }, body: { config: joined(stored.config, wallet!.config), ...(missing.length > 0 ? { secrets } : {}) } });
        syncSoon(source.id);
        onDone('Wallet added. Importing its history takes a few minutes.');
      } else {
        await apiRequest('createSource', { body: { kind: 'onekey', name: 'Hardware wallet', config: wallet!.config, secrets } });
        onDone(addedText('Wallet', 'onekey'));
      }
      return null;
    });
  return (
    <Steps>
      <Step number={1} title={source ? 'Paste another public key or address' : 'Paste the public key or address'} done={chosen !== null}>
        <p className="lead">
          Bitcoin: the account's public key. Ethereum and other EVM chains: the address.
          <Info>A public key only reveals an account's balance and history. Nobody can move funds with it. Keep your recovery phrase on paper only. WealthView rejects it.</Info>
        </p>
        <Field label="Public key or address" htmlFor="wallet-text" error={danger}>
          <textarea id="wallet-text" rows={3} autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="xpub..., ypub..., zpub... or 0x..." value={text} onChange={(event) => change(event.target.value)} />
        </Field>
        <ScanButton onText={change} />
        {look.busy ? (
          <p role="status">
            <StatusLabel tone="busy">Identifying</StatusLabel>
          </p>
        ) : null}
        <ActionNote action={look} />
        {chosen ? (
          <p role="status">
            <StatusLabel tone="ok">{chosen.label}</StatusLabel>
          </p>
        ) : null}
        {found.length > 1 ? (
          <fieldset className="wallet-types">
            <legend>{chosen ? 'Different account type?' : 'This account hasn\'t received anything yet. What do its addresses start with?'}</legend>
            {found.map((item) => (
              <button key={item.label} type="button" className="small" aria-pressed={item === chosen} onClick={() => setChosen(item)}>
                {item.label.replace('Bitcoin, ', '')}
              </button>
            ))}
          </fieldset>
        ) : null}
        {text === '' ? (
          <dl className="where">
            {WHERE.map(([name, path, link]) => (
              <div key={name}>
                <dt>
                  <a href={LINKS[link].url} target="_blank" rel="noreferrer">
                    {name}
                  </a>
                </dt>
                <dd>{path}</dd>
              </div>
            ))}
          </dl>
        ) : null}
      </Step>
      {wallet && (missing.length > 0 || chosen?.more) ? (
        <Step number={2} title="Free API key for the data service" done={missing.length === 0}>
          {chosen?.more ? (
            <label className="check">
              <input type="checkbox" className="switch" checked={more} onChange={(event) => setMore(event.target.checked)} />
              Also {chosen.more.label}
            </label>
          ) : null}
          {missing.map((key) => (
            <div key={key} className="service-key">
              <OpenPage link={KEYS[key].link}>Open {KEYS[key].name}</OpenPage>
              <Field label={`${KEYS[key].name} API key`} htmlFor={`wallet-${key}`} help={key === 'etherscanApiKey' ? 'Sign up, press Add, copy the key.' : 'Sign up, open API keys, press Create API key.'}>
                <input id={`wallet-${key}`} type="password" autoComplete="new-password" value={keys[key] ?? ''} onChange={(event) => setKeys({ ...keys, [key]: event.target.value })} />
              </Field>
            </div>
          ))}
        </Step>
      ) : null}
      <li className="setup-end">
        <span />
        <div>
          <ActionNote action={save} />
          <button type="button" className="primary" disabled={!isReady || save.busy} onClick={() => void add()}>
            {save.busy ? 'Checking' : 'Add wallet'}
          </button>
        </div>
      </li>
    </Steps>
  );
}

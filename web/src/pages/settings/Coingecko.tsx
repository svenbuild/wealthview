// The key for CoinGecko: optional, for coins no exchange lists. Offered loudly only when one of the user's coins has no
// price. The key goes to the server once and is never shown again.
import { useState } from 'react';
import { type AssetSettingRow, type CoingeckoSettings, isFuturesPosition } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { ActionNote, Field, StatusLabel, useAction } from '../../components/manage/manage';
import { SettingRow } from './Groups';

const KEYS_AT = 'https://www.coingecko.com/en/developers/dashboard';
const INFO = 'Not needed: the exchanges, the ECB and Yahoo Finance give their prices without a key. A free one of CoinGecko (Demo plan) adds coins the exchanges do not list. CoinGecko then sees which coins are asked for, never amounts.';
const SHOWN = 3;

/** "LEO, GT and 2 more" */
function named(rows: AssetSettingRow[]): string {
  const names = rows.slice(0, SHOWN).map((row) => row.symbol);
  const more = rows.length - names.length;
  const last = more > 0 ? `${more} more` : names.pop()!;
  return names.length > 0 ? `${names.join(', ')} and ${last}` : last;
}

export function CoingeckoKey({ stored, assets, demo }: { stored: CoingeckoSettings; assets: AssetSettingRow[]; demo: boolean }) {
  const [state, setState] = useState(stored.state);
  const [isOpen, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const action = useAction();
  const waiting = assets.filter((row) => row.kind === 'crypto' && row.unpriced && !row.hidden && !isFuturesPosition(row.assetId));
  const save = () =>
    action.run(async () => {
      setState((await apiRequest('updateCoingecko', { body: { key: key.trim() } })).state);
      setKey('');
      setOpen(false);
      return 'It works. The prices arrive in a few minutes.';
    });
  const remove = () =>
    action.run(async () => {
      setState((await apiRequest('removeCoingecko', { body: {} })).state);
      return 'The key is removed.';
    });
  const sub = state === 'on' ? <StatusLabel tone="ok">On, powered by CoinGecko</StatusLabel> : state === 'off' ? (waiting.length > 0 ? `May have a price for ${named(waiting)}` : 'Optional') : null;
  return (
    <>
      <SettingRow label="CoinGecko key" info={INFO} sub={sub}>
        {state === 'server' ? (
          <span className="muted">Set up on this server</span>
        ) : state === 'on' ? (
          <button type="button" className="small" disabled={action.busy} onClick={() => void remove()}>
            Remove
          </button>
        ) : isOpen ? null : (
          <button type="button" className={waiting.length > 0 ? 'small primary' : 'small'} disabled={demo} onClick={() => setOpen(true)}>
            Add key
          </button>
        )}
      </SettingRow>
      {isOpen && state === 'off' ? (
        <form
          className="form ai-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <Field
            label="Key"
            htmlFor="coingecko-key"
            help={
              <a href={KEYS_AT} target="_blank" rel="noreferrer">
                Make a free one at CoinGecko
              </a>
            }
          >
            <input id="coingecko-key" type="password" autoComplete="new-password" autoFocus value={key} onChange={(event) => setKey(event.target.value)} />
          </Field>
          <div className="form-actions">
            <button type="submit" className="primary" disabled={action.busy || key.trim() === ''}>
              {action.busy ? 'Testing' : 'Test and save'}
            </button>
          </div>
        </form>
      ) : null}
      <ActionNote action={action} />
    </>
  );
}

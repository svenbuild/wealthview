import { useState } from 'react';
import { Info } from '../../../components/Info';
import { KeyForm, StoredKey } from './Key';
import type { SetupProps } from './kinds';
import { OpenPage, Step, Steps } from './Steps';

/** As Kraken names them where a key is made. */
const RIGHTS = [
  ['Funds', 'Query'],
  ['Orders & trades', 'Query closed orders & trades'],
  ['Data', 'Query ledger entries'],
];

export function KrakenSetup({ source, onDone }: SetupProps) {
  const [replacing, setReplacing] = useState(false);
  const [futures, setFutures] = useState(false);
  const stored = source !== null && source.storedSecrets.includes('apiKey') && !replacing;
  const hasFutures = source?.storedSecrets.includes('futuresKey') === true;
  return (
    <Steps>
      <Step number={1} title="Create a read-only key" done={stored}>
        {stored ? null : (
          <>
            <OpenPage link="krakenKeys">Open Kraken's API keys</OpenPage>
            <p>
              Press <b>Create API key</b>, select only these three permissions, then <b>Generate key</b>.
              <Info>WealthView rejects keys that can trade or withdraw. In Kraken you can also restrict the key to your server's IP address.</Info>
            </p>
            <dl className="rights">
              {RIGHTS.map(([group, right]) => (
                <div key={right}>
                  <dt>{group}</dt>
                  <dd>{right}</dd>
                </div>
              ))}
            </dl>
          </>
        )}
      </Step>
      <Step number={2} title="Paste both parts of the key" done={stored}>
        {stored ? (
          <StoredKey onReplace={() => setReplacing(true)}>The key is stored encrypted.</StoredKey>
        ) : (
          <KeyForm inputs={[{ key: 'apiKey', label: 'API key' }, { key: 'apiSecret', label: 'Private key' }]} kind="kraken" name="Kraken" source={source} onSaved={(_source, message) => onDone(message)} />
        )}
      </Step>
      <Step number={3} title="Open futures positions" optional={!hasFutures} done={hasFutures && !futures} waits={source === null}>
        {source === null ? null : futures ? (
          <>
            <OpenPage link="krakenKeys">Open Kraken's API keys</OpenPage>
            <p>
              Futures need a separate key. At the bottom, under <b>Futures trading API</b>, create one with General API <b>Read only</b> and Withdrawal API <b>No access</b>.
            </p>
            <KeyForm inputs={[{ key: 'futuresKey', label: 'Futures: public key' }, { key: 'futuresSecret', label: 'Futures: private key' }]} kind="kraken" name="Kraken" source={source} onSaved={(_source, message) => onDone(message)} />
          </>
        ) : hasFutures ? (
          <StoredKey onReplace={() => setFutures(true)}>The futures key is stored encrypted.</StoredKey>
        ) : (
          <button type="button" className="small" onClick={() => setFutures(true)}>
            Add futures key
          </button>
        )}
      </Step>
    </Steps>
  );
}

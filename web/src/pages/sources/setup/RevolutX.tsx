import { useState } from 'react';
import { Info } from '../../../components/Info';
import { KeyForm, StoredKey } from './Key';
import type { SetupProps } from './kinds';
import { PublicKey } from './PublicKey';
import { OpenPage, Step, Steps } from './Steps';

export function RevolutXSetup({ source, onDone }: SetupProps) {
  const [replacing, setReplacing] = useState(false);
  const stored = source !== null && source.storedSecrets.includes('apiKey') && !replacing;
  return (
    <Steps>
      <Step number={1} title="Give Revolut X this public key" done={stored}>
        {stored ? null : (
          <>
            <PublicKey kind="revolutx" />
            <OpenPage link="revolutX">Open Revolut X</OpenPage>
            <p>
              Open <b>Profile</b>, then <b>API keys</b>, and make a key with the public key above. Let it only read.
              <Info>WealthView made a pair of keys. The private one stays here, stored encrypted. Revolut X does not say what a key may do, so WealthView cannot check that it only reads.</Info>
            </p>
          </>
        )}
      </Step>
      <Step number={2} title="Paste the API key it shows" done={stored}>
        {stored ? (
          <StoredKey onReplace={() => setReplacing(true)}>The key is stored encrypted.</StoredKey>
        ) : (
          <KeyForm inputs={[{ key: 'apiKey', label: 'API key' }]} kind="revolutx" name="Revolut X" source={source} ownKey onSaved={(_source, message) => onDone(message)} />
        )}
      </Step>
    </Steps>
  );
}

// The master key has to be copied once, by hand: it opens every stored key, so the app itself never shows it.
import { useState } from 'react';
import { apiRequest } from '../../api/client';
import { ActionNote, StatusLabel, useAction } from '../../components/manage/manage';
import { SettingRow } from './Groups';
import { CopyButton } from './TwoFactor';

const COMMAND = 'docker exec wealthview cat /data/master.key';
const WHY = 'It opens the stored API keys, the two-factor login and your papers for the taxes. No backup holds it. If the server breaks and the key is gone, they are lost; your bookings are not.';

export function MasterKey({ stored }: { stored: boolean }) {
  const [copied, setCopied] = useState(stored);
  const action = useAction();
  const confirm = () =>
    void action.run(async () => {
      await apiRequest('setMasterKeyCopied');
      setCopied(true);
      return null;
    });
  return (
    <div id="master-key">
      <SettingRow label="Master key" info={WHY} sub={<StatusLabel tone={copied ? 'ok' : 'problem'}>{copied ? 'You have a copy' : 'No copy yet'}</StatusLabel>}>
        {copied ? null : (
          <button type="button" disabled={action.busy} onClick={confirm}>
            I have a copy
          </button>
        )}
      </SettingRow>
      {copied ? null : (
        <>
          <p className="sub">On the server. Put what it shows into your password manager.</p>
          <div className="copy-line">
            <code>{COMMAND}</code>
            <CopyButton text={COMMAND} label="Copy" done="Copied" />
          </div>
        </>
      )}
      <ActionNote action={action} />
    </div>
  );
}

// The master key has to be copied once, by hand: it opens every stored key, so the app itself never shows it.
import { useState } from 'react';
import { apiRequest } from '../../api/client';
import { ActionNote, StatusLabel, useAction } from '../../components/manage/manage';
import { SettingRow } from './Groups';
import { CopyButton } from './TwoFactor';

const COMMAND = 'docker exec wealthview cat /data/master.key';
const WHY = 'It decrypts your stored API keys, two-factor login and tax documents. Backups don\'t include it. If the server fails and the key is gone, those are lost, but your transactions are not.';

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
      <SettingRow label="Master key" info={WHY} sub={<StatusLabel tone={copied ? 'ok' : 'problem'}>{copied ? 'Backed up' : 'Not backed up yet'}</StatusLabel>}>
        {copied ? null : (
          <button type="button" disabled={action.busy} onClick={confirm}>
            I have a copy
          </button>
        )}
      </SettingRow>
      {copied ? null : (
        <>
          <p className="sub">Run this on the server and save the output in your password manager.</p>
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

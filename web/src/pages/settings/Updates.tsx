// Newer versions of WealthView: what is new and how to get it. Looking for them can be switched off; installing is one command on the
// server, never a button here: the right to replace a container is the right to everything on that computer (docs/UPDATE.md).
import { useState } from 'react';
import type { VersionCheck } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { ActionNote, StatusLabel, useAction } from '../../components/manage/manage';
import { SettingRow, SettingsGroup } from './Groups';
import { CopyButton } from './TwoFactor';

const COMMAND = 'docker compose pull && docker compose up -d';

export function UpdatesSection({ stored, version, sourceUrl }: { stored: VersionCheck; version: string; sourceUrl: string }) {
  const [updates, setUpdates] = useState(stored);
  const action = useAction();
  const { check, beta, newer } = updates;
  if (check === null) return null;
  const choose = (change: { check?: boolean; beta?: boolean }) =>
    void action.run(async () => {
      setUpdates(await apiRequest('setUpdates', { body: change }));
      return null;
    });
  return (
    <SettingsGroup title="Updates" id="updates">
      <SettingRow
        label={newer ? `Version ${newer.version} is there` : `Version ${version}`}
        sub={newer ? newer.security ? <StatusLabel tone="problem">It closes a security hole</StatusLabel> : `You have ${version}` : check ? 'The newest one' : null}
      >
        {newer ? (
          <a className="button" href={newer.url} target="_blank" rel="noreferrer">
            All changes
          </a>
        ) : null}
      </SettingRow>
      {newer ? (
        <div className="update-news">
          {newer.notes.length > 0 ? (
            <ul>
              {newer.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
          <p className="sub">
            On the server, in the folder of WealthView. A backup is made by itself.{' '}
            <a href={`${sourceUrl.replace(/\/$/, '')}/blob/main/docs/UPDATE.md`} target="_blank" rel="noreferrer">
              Other ways, and how to go back
            </a>
          </p>
          <div className="copy-line">
            <code>{COMMAND}</code>
            <CopyButton text={COMMAND} label="Copy" done="Copied" />
          </div>
        </div>
      ) : null}
      <SettingRow label="Look for new versions" info="Once a day, where the source code of WealthView is (GitHub). Nothing about you or your data is sent.">
        <input type="checkbox" className="switch" checked={check} disabled={action.busy} aria-label="Look for new versions" onChange={(event) => choose({ check: event.target.checked })} />
      </SettingRow>
      {check ? (
        <SettingRow label="Also test versions" info="Versions that are still being tried out. They can have faults.">
          <input type="checkbox" className="switch" checked={beta} disabled={action.busy} aria-label="Also test versions" onChange={(event) => choose({ beta: event.target.checked })} />
        </SettingRow>
      ) : null}
      <ActionNote action={action} />
    </SettingsGroup>
  );
}

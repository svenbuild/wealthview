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
        label={newer ? `Version ${newer.version} is available` : `Version ${version}`}
        sub={newer ? newer.security ? <StatusLabel tone="problem">Fixes a security issue</StatusLabel> : `You have ${version}` : check ? 'Up to date' : null}
      >
        {newer ? (
          <a className="button" href={newer.url} target="_blank" rel="noreferrer">
            Release notes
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
            Run this on the server in the WealthView folder. A backup is made automatically.{' '}
            <a href={`${sourceUrl.replace(/\/$/, '')}/blob/main/docs/UPDATE.md`} target="_blank" rel="noreferrer">
              Other ways to update, and how to roll back
            </a>
          </p>
          <div className="copy-line">
            <code>{COMMAND}</code>
            <CopyButton text={COMMAND} label="Copy" done="Copied" />
          </div>
        </div>
      ) : null}
      <SettingRow label="Check for new versions" info="Checks WealthView's GitHub page once a day. Nothing about you or your data is sent.">
        <input type="checkbox" className="switch" checked={check} disabled={action.busy} aria-label="Check for new versions" onChange={(event) => choose({ check: event.target.checked })} />
      </SettingRow>
      {check ? (
        <SettingRow label="Include test versions" info="Versions that are still being tested. They may have bugs.">
          <input type="checkbox" className="switch" checked={beta} disabled={action.busy} aria-label="Include test versions" onChange={(event) => choose({ beta: event.target.checked })} />
        </SettingRow>
      ) : null}
      <ActionNote action={action} />
    </SettingsGroup>
  );
}

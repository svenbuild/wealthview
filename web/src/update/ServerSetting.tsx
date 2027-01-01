// Settings row with the server the Android app opens; only inside an app that can go to another one.
import { SettingRow } from '../pages/settings/Groups';
import { changeServer, useChosenServer } from './server';

export function ServerSetting() {
  const host = useChosenServer();
  if (!host) return null;
  return (
    <SettingRow label="Server" sub={host} info="If you switch servers, this phone forgets your login and the numbers from this one. Nothing changes on the server.">
      <button type="button" onClick={() => void changeServer()}>
        Change
      </button>
    </SettingRow>
  );
}

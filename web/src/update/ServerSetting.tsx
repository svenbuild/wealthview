// Settings row with the server the Android app opens; only inside an app that can go to another one.
import { SettingRow } from '../pages/settings/Groups';
import { changeServer, useChosenServer } from './server';

export function ServerSetting() {
  const host = useChosenServer();
  if (!host) return null;
  return (
    <SettingRow label="Server" sub={host} info="Another server: this phone forgets the login and the numbers of this one. On the server nothing changes.">
      <button type="button" onClick={() => void changeServer()}>
        Change
      </button>
    </SettingRow>
  );
}

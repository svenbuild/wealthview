// Settings row that puts the net worth on the phone's home screen; only inside an Android app that has the widget.
import { useEffect, useState } from 'react';
import { StatusLabel } from '../components/manage/manage';
import { SettingRow } from '../pages/settings/Groups';
import { addWidget, widgetState, type WidgetState } from './homeWidget';

export function WidgetSetting() {
  const [state, setState] = useState<WidgetState | null>(null);
  useEffect(() => {
    let active = true;
    let later = 0;
    const read = () => void widgetState().then((now) => active && setState(now));
    // Back from Android's question or the home screen, where the widget may have been added or removed; asked again a
    // moment later, because Android closes its question before the widget is placed.
    const readTwice = () => {
      read();
      window.clearTimeout(later);
      later = window.setTimeout(read, 1000);
    };
    read();
    document.addEventListener('visibilitychange', readTwice);
    window.addEventListener('focus', readTwice);
    return () => {
      active = false;
      window.clearTimeout(later);
      document.removeEventListener('visibilitychange', readTwice);
      window.removeEventListener('focus', readTwice);
    };
  }, []);
  if (!state || (!state.placed && !state.canAdd)) return null;
  return (
    <SettingRow label="Home screen widget" sub="Shows your net worth and today's change without opening the app. The eye icon hides the amounts here too.">
      {state.placed ? (
        <StatusLabel tone="ok">Added</StatusLabel>
      ) : (
        <button type="button" onClick={() => void addWidget()}>
          Add
        </button>
      )}
    </SettingRow>
  );
}

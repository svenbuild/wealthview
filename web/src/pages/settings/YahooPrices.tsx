// Prices of funds and shares from Yahoo Finance: on until the user switches them off; then no request goes there.
import { useState } from 'react';
import type { YahooSettings } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { ActionNote, useAction } from '../../components/manage/manage';
import { SettingRow } from './Groups';

const LABEL = 'Prices from Yahoo Finance';
const INFO = 'For funds and shares. Yahoo\'s terms don\'t allow automated queries without its permission, so you use this at your own risk, and it may stop working at any time. WealthView then keeps the last known prices.';

export function YahooPrices({ stored }: { stored: YahooSettings }) {
  const [on, setOn] = useState(stored.on);
  const action = useAction();
  const choose = (value: boolean) =>
    void action.run(async () => {
      setOn((await apiRequest('setYahoo', { body: { on: value } })).on);
      return null;
    });
  return (
    <>
      <SettingRow label={LABEL} info={INFO} sub={on ? null : 'Off. Funds and shares keep their last known price'}>
        <input type="checkbox" className="switch" checked={on} disabled={action.busy} aria-label={LABEL} onChange={(event) => choose(event.target.checked)} />
      </SettingRow>
      <ActionNote action={action} />
    </>
  );
}

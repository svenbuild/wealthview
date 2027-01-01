// By hand, for what no source reads: what, how much and since when. What was paid and where it lies can be added.
import { useState } from 'react';
import { utcToSwiss } from '@wealthview/shared';
import { apiRequest } from '../../../api/client';
import { parseChfValue } from '../../../components/chfValue';
import { DayField, FIRST_DAY } from '../../../components/layout/Calendar';
import { ActionNote, Field, useAction } from '../../../components/manage/manage';

const SYMBOL = /^[A-Z0-9]{2,12}$/;
const QUANTITY = /^\d+(\.\d+)?$/;

export function ManualSetup({ onDone }: { onDone(message: string): void }) {
  const [today] = useState(() => utcToSwiss(Date.now()).slice(0, 10));
  const [symbol, setSymbol] = useState('');
  const [quantity, setQuantity] = useState('');
  const [day, setDay] = useState(today);
  const [paid, setPaid] = useState('');
  const [place, setPlace] = useState('');
  const action = useAction();
  const asset = symbol.trim().toUpperCase();
  const amount = quantity.trim().replace(/['’\s]/g, '').replace(',', '.');
  const chf = parseChfValue(paid);
  const isBought = asset !== 'CHF' && Boolean(chf);
  const isReady = SYMBOL.test(asset) && QUANTITY.test(amount) && Number(amount) > 0 && chf !== undefined;
  const save = () =>
    action.run(async () => {
      await apiRequest('createManualEntry', {
        body: {
          localTime: `${day}T00:00`,
          kind: isBought ? 'buy' : 'deposit',
          account: { newName: place.trim() || 'By hand' },
          asset: { newSymbol: asset },
          quantity: amount,
          chfValue: isBought ? chf! : null,
          note: null,
        },
      });
      onDone(`${asset} added. To add more entries, go to Transactions, Add entry.`);
      return null;
    });
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        void save();
      }}
    >
      <Field label="What" htmlFor="own-symbol" help="A currency or coin code such as CHF, EUR or BTC. WealthView finds the price automatically.">
        <input id="own-symbol" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={12} placeholder="CHF" value={symbol} onChange={(event) => setSymbol(event.target.value)} />
      </Field>
      <Field label="How much" htmlFor="own-quantity">
        <input id="own-quantity" inputMode="decimal" autoComplete="off" placeholder="1500" value={quantity} onChange={(event) => setQuantity(event.target.value)} />
      </Field>
      <Field label="Since" htmlFor="own-day">
        <DayField id="own-day" label="Since" value={day} min={FIRST_DAY} max={today} onChange={setDay} />
      </Field>
      {asset === 'CHF' ? null : (
        <Field label="Paid in CHF (optional)" htmlFor="own-paid" error={chf === undefined ? 'Enter zero or more, e.g. 1250.50' : null}>
          <input id="own-paid" inputMode="decimal" autoComplete="off" placeholder="That day's price" value={paid} onChange={(event) => setPaid(event.target.value)} />
        </Field>
      )}
      <Field label="Location (optional)" htmlFor="own-place">
        <input id="own-place" autoComplete="off" maxLength={60} placeholder="By hand" value={place} onChange={(event) => setPlace(event.target.value)} />
      </Field>
      <ActionNote action={action} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={!isReady || action.busy}>
          Add
        </button>
      </div>
    </form>
  );
}

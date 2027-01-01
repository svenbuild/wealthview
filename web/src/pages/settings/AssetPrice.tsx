// Price source of one asset in Settings: where its price comes from (found automatically, mapped by the user, or none,
// with the reason) and the inline form that maps (or remaps) it to a CoinGecko id.
import { useState } from 'react';
import { COINGECKO_ID, type AssetSettingRow } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { StatusLabel, useAction } from '../../components/manage/manage';

/** The fields a save of the price mapping changes. */
export type PriceFields = Pick<AssetSettingRow, 'coingeckoId' | 'unpriced' | 'priceOrigin' | 'priceSources' | 'priceNote'>;

interface AssetPriceProps {
  row: AssetSettingRow;
  onSaved(row: AssetSettingRow): void;
}

/**
 * The muted lines under an asset's name: "Automatic: Binance SUIUSDT, Kraken SUIUSD", "Manual: CoinGecko bitcoin" or
 * "No price source found", and the server's note (why there is none, or which candidate was left out).
 */
export function PriceOrigin({ row }: { row: AssetSettingRow }) {
  const sources = row.priceSources.length > 0 ? row.priceSources.join(', ') : row.coingeckoId ? `CoinGecko ${row.coingeckoId}` : '';
  const line =
    row.priceOrigin === 'manual' ? `Manual: ${sources}` : row.priceOrigin === 'auto' && sources ? `Automatic: ${sources}` : 'No price source found';
  return (
    <>
      <span className="setting-sub price-origin">{line}</span>
      {row.priceNote ? <span className={row.unpriced ? 'setting-sub sub-warning' : 'setting-sub'}>{row.priceNote}</span> : null}
    </>
  );
}

export function AssetPrice({ row, onSaved }: AssetPriceProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(row.coingeckoId ?? '');
  const [invalid, setInvalid] = useState(false);
  const action = useAction();

  // A saved id whose price is still being fetched counts as mapped.
  const mapNeeded = row.unpriced && !row.coingeckoId;
  if (!editing) {
    return (
      <span className="price-source">
        {mapNeeded ? <StatusLabel tone="problem">Unpriced</StatusLabel> : row.unpriced ? <span className="sub-warning">No price yet</span> : null}
        <button
          type="button"
          className={mapNeeded ? 'small primary' : 'small'}
          aria-label={`${mapNeeded ? 'Map' : 'Change'} price of ${row.symbol}`}
          onClick={() => {
            setText(row.coingeckoId ?? '');
            setInvalid(false);
            action.reset();
            setEditing(true);
          }}
        >
          {mapNeeded ? 'Map' : 'Change'}
        </button>
      </span>
    );
  }

  const save = () => {
    const id = text.trim().toLowerCase();
    if (id !== '' && !COINGECKO_ID.test(id)) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void action.run(async () => {
      onSaved(await apiRequest('updateAssetSettings', { params: { assetId: row.assetId }, body: { coingeckoId: id || null } }));
      setEditing(false);
      return null;
    });
  };

  return (
    <form
      className="price-form"
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <input
        aria-label={`CoinGecko id of ${row.symbol}`}
        aria-invalid={invalid || undefined}
        value={text}
        placeholder="e.g. bitcoin"
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
        autoFocus
        onChange={(event) => setText(event.target.value)}
      />
      <button type="submit" className="small primary" disabled={action.busy}>
        Save
      </button>
      <button type="button" className="small" onClick={() => setEditing(false)}>
        Cancel
      </button>
      {invalid ? <span className="field-error">Use the ID from the CoinGecko page address, e.g. usd-coin.</span> : null}
      {action.error ? <span className="field-error">{action.error}</span> : null}
    </form>
  );
}

// Settings (DESIGN.md 5) as grouped rows: display (currency, privacy), price sources of coins, funds and shares (unpriced first,
// where each price comes from, a coin mapped to a CoinGecko id), the filter (hidden sources and assets), automatic sync per source, security, two-factor login, backup and versions.
import { Fragment, useEffect, useState } from 'react';
import { useLocation } from 'react-router';
import { isFuturesPosition, type AssetSettingRow, type SettingsResponse } from '@wealthview/shared';
import { version as webVersion } from '../../../../package.json';
import { apiRequest } from '../../api/client';
import { useCurrency } from '../../api/currency';
import { useApi } from '../../api/useApi';
import { AssetIcon } from '../../components/AssetIcon';
import { SourceLogo } from '../../components/SourceLogo';
import { formatTime } from '../../components/format';
import { PageHeader, PageState } from '../../components/layout/Page';
import { Select } from '../../components/layout/Select';
import { CurrencyToggle, MIXED_NOTE } from '../../components/layout/Toggles';
import { ShortList } from '../../components/list/List';
import { ActionNote, intervalLabel, ManagePage, StatusLabel, useAction } from '../../components/manage/manage';
import { setAmountsHidden, useAmountsHidden } from '../../components/privacy';
import { isAndroidShell } from '../../update/apkUpdater';
import { ServerSetting } from '../../update/ServerSetting';
import { ShellVersion } from '../../update/ShellVersion';
import { WidgetSetting } from '../../update/WidgetSetting';
import { AiSection } from './Ai';
import { CoingeckoKey } from './Coingecko';
import { AssetPrice, PriceOrigin, type PriceFields } from './AssetPrice';
import { SettingRow, SettingsGroup } from './Groups';
import { LookSection } from './Look';
import { MasterKey } from './MasterKey';
import { PhoneSection } from './Phone';
import './settings.css';
import { SecuritySection } from './Security';
import { TwoFactorSection } from './TwoFactor';
import { UpdatesSection } from './Updates';
import { YahooPrices } from './YahooPrices';

type SourceSetting = SettingsResponse['sources'][number];

const SYNC_INTERVALS = [15, 30, 60, 180, 360, 720, 1440];
/** Rows of a long asset group before "Show all". */
const ASSET_ROWS = 8;

export default function SettingsPage() {
  const { mode, setMode } = useCurrency();
  const { data, loading, error } = useApi('settings');
  const hidden = useAmountsHidden();
  const { hash } = useLocation();
  const assetAction = useAction();
  const syncAction = useAction();
  // Fields changed on this page, laid over the loaded rows. Each save touches only its own fields, so two saves of
  // one row never undo each other; the controls of a section wait while one of its saves runs.
  const [assetChanges, setAssetChanges] = useState<Record<string, Partial<AssetSettingRow>>>({});
  const [sourceChanges, setSourceChanges] = useState<Record<string, Partial<SourceSetting>>>({});
  const changeAsset = (assetId: string, change: Partial<AssetSettingRow>) =>
    setAssetChanges((changes) => ({ ...changes, [assetId]: { ...changes[assetId], ...change } }));
  const changeSource = (sourceId: string, change: Partial<SourceSetting>) =>
    setSourceChanges((changes) => ({ ...changes, [sourceId]: { ...changes[sourceId], ...change } }));

  // A link to a group (#prices from the warnings) scrolls to it once the page is there.
  const ready = data !== null;
  useEffect(() => {
    if (ready && hash) document.getElementById(hash.slice(1))?.scrollIntoView({ block: 'start' });
  }, [ready, hash]);

  // Unpriced assets first (as loaded, so a row does not jump away once it is mapped).
  const assets = (data?.assets ?? [])
    .toSorted((a, b) => Number(b.unpriced) - Number(a.unpriced))
    .map((row) => ({ ...row, ...assetChanges[row.assetId] }));
  const securities = assets.filter((row) => row.kind === 'fund' || row.kind === 'stock');
  const priced = [
    { title: 'Coins', rows: assets.filter((row) => row.kind === 'crypto') },
    { title: 'Funds and shares', rows: securities },
  ].filter(({ rows }) => rows.length > 0);
  const sources = (data?.sources ?? []).map((row) => ({ ...row, ...sourceChanges[row.sourceId] }));
  const unpriced = assets.filter((row) => row.unpriced).length;

  const setHidden = (row: AssetSettingRow, hide: boolean) => {
    changeAsset(row.assetId, { hidden: hide });
    void assetAction
      .run(async () => {
        const saved = await apiRequest('updateAssetSettings', { params: { assetId: row.assetId }, body: { hidden: hide } });
        changeAsset(row.assetId, { hidden: saved.hidden });
        return `${row.symbol} is ${hide ? 'hidden' : 'shown again'}.`;
      })
      .then((ok) => {
        if (!ok) changeAsset(row.assetId, { hidden: row.hidden });
      });
  };

  const setSourceHidden = (row: SourceSetting, hide: boolean) => {
    changeSource(row.sourceId, { hidden: hide });
    void assetAction
      .run(async () => {
        await apiRequest('updateSourceSettings', { params: { sourceId: row.sourceId }, body: { hidden: hide } });
        return `${row.name} is ${hide ? 'hidden' : 'included again'}.`;
      })
      .then((ok) => {
        if (!ok) changeSource(row.sourceId, { hidden: row.hidden });
      });
  };

  const updateSource = (row: SourceSetting, change: Pick<Partial<SourceSetting>, 'syncIntervalMin' | 'enabled'>, message: string) => {
    const before = { syncIntervalMin: row.syncIntervalMin, enabled: row.enabled };
    changeSource(row.sourceId, change);
    void syncAction
      .run(async () => {
        const { source } = await apiRequest('updateSource', { params: { sourceId: row.sourceId }, body: change });
        changeSource(row.sourceId, 'enabled' in change ? { enabled: source.enabled } : { syncIntervalMin: source.syncIntervalMin });
        return message;
      })
      .then((ok) => {
        if (!ok) changeSource(row.sourceId, 'enabled' in change ? { enabled: before.enabled } : { syncIntervalMin: before.syncIntervalMin });
      });
  };

  return (
    <ManagePage>
      <PageHeader title="Settings" />
      <div className="settings">
        <div>
        <LookSection />
        <SettingsGroup title="Display">
          <SettingRow label="Currency" info={`Every page shows money in this currency. ${MIXED_NOTE}.`}>
            <CurrencyToggle value={mode} onChange={setMode} note={false} />
          </SettingRow>
          <SettingRow label="Hide amounts" info="Shows dots instead of amounts when others can see your screen. Same as the eye icon at the top of every page.">
            <input type="checkbox" className="switch" checked={hidden} aria-label="Hide amounts" onChange={(event) => setAmountsHidden(event.target.checked)} />
          </SettingRow>
          <WidgetSetting />
          <ServerSetting />
        </SettingsGroup>

        <PageState loading={loading} error={error} />
        {data ? (
          <>
            <SettingsGroup
              title="Price sources"
              id="prices"
              note={
                unpriced > 0 ? (
                  <span className="negative">
                    {unpriced} {unpriced === 1 ? 'asset has' : 'assets have'} no price, so {unpriced === 1 ? 'its' : 'their'} value is left out.
                  </span>
                ) : null
              }
              info="Prices are found automatically: coins on exchanges, funds and shares by ISIN. To choose a coin's price source yourself, enter its CoinGecko ID, the last part of its CoinGecko page address (e.g. bitcoin)."
            >
              {priced.length === 0 ? <p className="empty">No assets yet.</p> : null}
              {priced.map(({ title, rows }) => (
                <Fragment key={title}>
                  {priced.length > 1 ? <h3 className="settings-subhead">{title}</h3> : null}
                  <ShortList
                    rows={rows}
                    rowKey={(row) => row.assetId}
                    limit={ASSET_ROWS}
                    render={(row) => (
                      <div className="asset-setting" data-asset={row.symbol}>
                        <AssetIcon symbol={row.symbol} />
                        <span className="setting-text">
                          <span className="setting-label">{row.symbol}</span>
                          {row.name === row.symbol ? null : <span className="setting-sub">{row.name}</span>}
                          <PriceOrigin row={row} />
                        </span>
                        {row.kind === 'crypto' && !isFuturesPosition(row.assetId) ? <AssetPrice row={row} onSaved={(saved) => changeAsset(saved.assetId, priceFields(saved))} /> : null}
                      </div>
                    )}
                  />
                </Fragment>
              ))}
              <YahooPrices stored={data.yahoo} />
              <CoingeckoKey stored={data.coingecko} assets={data.assets} demo={data.about.demo} />
            </SettingsGroup>
          </>
        ) : null}
        </div>

        <div>
        {data ? (
          <>
            <SettingsGroup
              title="Filter"
              id="filter"
              info="Hidden sources and assets are excluded from all numbers and charts. They keep syncing and are still included in the tax report."
            >
              <ActionNote action={assetAction} />
              <h3 className="settings-subhead">Sources</h3>
              {sources.length === 0 ? <p className="empty">No sources yet.</p> : null}
              {sources.map((row) => (
                <SettingRow key={row.sourceId} icon={<SourceLogo kind={row.kind} size={32} sourceId={row.sourceId} />} label={row.name}>
                  <HideSwitch name={row.name} hidden={row.hidden} busy={assetAction.busy} onChange={(hide) => setSourceHidden(row, hide)} />
                </SettingRow>
              ))}
              <h3 className="settings-subhead">Assets</h3>
              <ShortList
                rows={assets.toSorted((a, b) => Number(b.hidden) - Number(a.hidden))}
                rowKey={(row) => row.assetId}
                limit={ASSET_ROWS}
                render={(row) => (
                  <SettingRow icon={<AssetIcon symbol={row.symbol} />} label={row.symbol} sub={row.name === row.symbol ? null : row.name}>
                    <HideSwitch name={row.symbol} hidden={row.hidden} busy={assetAction.busy} onChange={(hide) => setHidden(row, hide)} />
                  </SettingRow>
                )}
              />
            </SettingsGroup>

            <SettingsGroup title="Automatic sync" info="How often each source syncs. To sync right away, go to Sources.">
              <ActionNote action={syncAction} />
              {sources.length === 0 ? <p className="empty">No sources yet.</p> : null}
              {sources.map((row) => (
                <SettingRow key={row.sourceId} label={row.name} sub={row.enabled ? `Every ${intervalLabel(row.syncIntervalMin)}` : 'Off, manual sync only'}>
                  <Select
                    inline
                    aria-label={`Sync interval of ${row.name}`}
                    value={row.syncIntervalMin}
                    disabled={syncAction.busy || !row.enabled}
                    onChange={(event) => {
                      const minutes = Number(event.target.value);
                      updateSource(row, { syncIntervalMin: minutes }, `${row.name} syncs every ${intervalLabel(minutes)}.`);
                    }}
                  >
                    {[...new Set([...SYNC_INTERVALS.filter((minutes) => minutes >= row.minSyncIntervalMin), row.syncIntervalMin])]
                      .sort((a, b) => a - b)
                      .map((minutes) => (
                        <option key={minutes} value={minutes}>
                          {intervalLabel(minutes)}
                        </option>
                      ))}
                  </Select>
                  <input
                    type="checkbox"
                    className="switch"
                    checked={row.enabled}
                    disabled={syncAction.busy}
                    aria-label={`Automatic sync of ${row.name}`}
                    onChange={(event) => updateSource(row, { enabled: event.target.checked }, `Automatic sync of ${row.name} is ${event.target.checked ? 'on' : 'off'}.`)}
                  />
                </SettingRow>
              ))}
            </SettingsGroup>
          </>
        ) : null}

        <SecuritySection />
        <TwoFactorSection />
        <PhoneSection />

        {data ? (
          <>
            <SettingsGroup title="Backup">
              <dl className="facts">
                <dt>Status</dt>
                <dd>
                  {data.backup.lastError ? (
                    <StatusLabel tone="problem">{data.backup.lastError}</StatusLabel>
                  ) : data.backup.lastBackupAt ? (
                    <StatusLabel tone="ok">OK</StatusLabel>
                  ) : (
                    <StatusLabel tone="off">{data.about.demo ? 'Off in the demo' : 'No backup yet'}</StatusLabel>
                  )}
                </dd>
                <dt>Last backup</dt>
                <dd>{data.backup.lastBackupAt ? formatTime(data.backup.lastBackupAt) : 'Never'}</dd>
                {data.backup.lastFile ? (
                  <>
                    <dt>File</dt>
                    <dd className="mono">{data.backup.lastFile}</dd>
                    <dt>Copies kept</dt>
                    <dd>{data.backup.count === 1 ? '1 nightly copy' : `${data.backup.count} nightly copies`}</dd>
                  </>
                ) : null}
              </dl>
              {data.masterKey ? <MasterKey stored={data.masterKey.copied} /> : null}
            </SettingsGroup>
          </>
        ) : null}
        </div>

        <div>
        {data ? <UpdatesSection stored={data.updates} version={data.about.version} sourceUrl={data.about.sourceUrl} /> : null}
        {data ? <AiSection stored={data.ai} demo={data.about.demo} /> : null}
        {data ? (
            <SettingsGroup title="About">
              <dl className="facts">
                <dt>Server</dt>
                <dd>
                  {data.about.version}
                  {data.about.demo ? <span className="muted">, demo data</span> : null}
                </dd>
                <dt>Web app</dt>
                <dd>{webVersion}</dd>
                {/* Only inside the Android app: a browser (also on the phone's home screen) has no shell. */}
                {isAndroidShell() ? (
                  <>
                    <dt>Android app</dt>
                    <dd>
                      <ShellVersion />
                    </dd>
                  </>
                ) : null}
                <dt>Source code</dt>
                <dd>
                  <a href={data.about.sourceUrl} target="_blank" rel="noreferrer">
                    WealthView
                  </a>
                  , free software under the AGPL 3.0
                </dd>
                <dt>Prices</dt>
                <dd>Coins: Binance, Kraken, Revolut X and CoinGecko. Funds and shares: Yahoo Finance</dd>
                <dt>Exchange rates</dt>
                <dd>ECB reference rates via Frankfurter</dd>
                <dt>Logos</dt>
                <dd>Coin logos belong to their projects, powered by CoinGecko. Source, fund and share logos belong to their companies</dd>
              </dl>
            </SettingsGroup>
        ) : null}
        </div>
      </div>
    </ManagePage>
  );
}

/** The switch that hides a source or an asset. */
function HideSwitch({ name, hidden, busy, onChange }: { name: string; hidden: boolean; busy: boolean; onChange(hide: boolean): void }) {
  return <input type="checkbox" className="switch" checked={hidden} disabled={busy} aria-label={`Hide ${name}`} onChange={(event) => onChange(event.target.checked)} />;
}

/** What a saved price mapping changes on its row. */
function priceFields(row: AssetSettingRow): PriceFields {
  return { coingeckoId: row.coingeckoId, unpriced: row.unpriced, priceOrigin: row.priceOrigin, priceSources: row.priceSources, priceNote: row.priceNote };
}

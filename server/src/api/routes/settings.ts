// Settings: display mode, asset mappings and hidden assets, sync intervals, backup status, about.
import type { FastifyPluginAsync } from 'fastify';
import { COINGECKO_ID, currenciesOf, DISPLAY_CURRENCY_SETTING, isDisplayMode, type AssetSettingRow, type Asset, type SettingsResponse } from '@wealthview/shared';
import { aiSettings, removeAi, setUpAi, testAi } from '../../ai/index';
import { getBackupStatus } from '../../backup/index';
import { getAsset, listAssets, setAssetSettings } from '../../db/repo/assets';
import { firstEntryDayByAsset } from '../../db/repo/entries';
import { clearPrices, pricedAssetIds } from '../../db/repo/prices';
import { setSetting } from '../../db/repo/settings';
import { hiddenSourceIds, listSources, setSourceHidden } from '../../db/repo/sources';
import { mappingWithoutKeyNote, priceSourceKey, priceSourceLabels, resolvePriceRef } from '../../prices/assets';
import { coingeckoKeyOrNull, coingeckoSettings, removeCoingeckoKey, setCoingeckoKey } from '../../prices/key';
import { isYahooOff, setYahooOff } from '../../prices/yahoo';
import { RequestError } from '../../sync/index';
import { updateSettings } from '../../updates/index';
import { KEY_COPIED_SETTING, ownMasterKey } from '../../secrets/copied';
import { minSyncIntervalOf } from './sources';
import { defineRoute, savedMode } from '../define';
import type { ApiDeps } from '../index';
import { sourceOr404, useErrorAnswers } from './errors';

export const settingsRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  useErrorAnswers(app);
  const { db } = deps;

  /** Assets with at least one stored price; CHF is the base and always priced. */
  const pricedAssets = () => pricedAssetIds(db).add('CHF');
  const assetRow = (asset: Asset, priced: Set<string>): AssetSettingRow => {
    const manual = asset.kind !== 'fiat' && asset.priceRef !== null;
    const coingeckoUsable = coingeckoKeyOrNull(deps) !== null;
    const priceSources = priceSourceLabels(asset, coingeckoUsable);
    return {
      assetId: asset.id,
      symbol: asset.symbol,
      name: asset.name,
      kind: asset.kind,
      coingeckoId: asset.priceRef?.coingeckoId ?? null,
      unpriced: !priced.has(asset.id),
      hidden: asset.hidden,
      priceOrigin: resolvePriceRef(asset) === null && priceSources.length === 0 ? 'none' : manual ? 'manual' : 'auto',
      priceSources,
      priceNote: manual ? mappingWithoutKeyNote(asset, coingeckoUsable) : (asset.autoPrice?.note ?? null),
    };
  };
  const settings = (): SettingsResponse => {
    const priced = pricedAssets();
    const used = firstEntryDayByAsset(db);
    const hiddenSources = hiddenSourceIds(db);
    return {
      ai: aiSettings(deps),
      updates: updateSettings(deps),
      coingecko: coingeckoSettings(deps),
      yahoo: { on: !isYahooOff(db) },
      displayMode: savedMode(db),
      displayCurrency: currenciesOf(savedMode(db)).currency,
      // Only assets that occur in an entry (and CHF, the base): a code that no entry uses any more (CHF.HOLD after Kraken
      // mapped it to CHF) has nothing to price or hide.
      assets: listAssets(db)
        .filter((asset) => asset.id === 'CHF' || used.has(asset.id))
        .map((asset) => assetRow(asset, priced)),
      sources: listSources(db).map((source) => ({
        sourceId: source.id,
        name: source.name,
        kind: source.kind,
        syncIntervalMin: source.syncIntervalMin,
        minSyncIntervalMin: minSyncIntervalOf(deps.connectors[source.kind]),
        enabled: source.enabled,
        hidden: hiddenSources.has(source.id),
      })),
      backup: getBackupStatus(deps.config),
      masterKey: ownMasterKey(db, deps.config),
      about: { version: deps.config.version, demo: deps.config.demo, sourceUrl: deps.config.sourceUrl },
    };
  };

  /** Recomputes; when that fails, `putBack` undoes the change and the error goes on. */
  const recomputeOr = (putBack: () => void) =>
    deps.sync.recompute().catch((error: unknown) => {
      putBack();
      throw error;
    });

  defineRoute(app, 'settings', async () => settings());

  defineRoute(app, 'setMasterKeyCopied', async () => {
    setSetting(db, KEY_COPIED_SETTING, '1');
    return { ok: true };
  });
  defineRoute(app, 'setUpdates', async (request) => {
    const chosen = deps.updates.choose(request.body ?? {});
    await deps.updates.refresh();
    return chosen.check ? updateSettings(deps) : chosen;
  });
  defineRoute(app, 'updateAi', async (request) => setUpAi(deps, request.body ?? {}));
  defineRoute(app, 'testAi', async () => testAi(deps));
  defineRoute(app, 'removeAi', async () => removeAi(deps));

  defineRoute(app, 'setYahoo', async (request) => {
    const on = request.body?.on;
    if (typeof on !== 'boolean') throw new RequestError(400, 'Only on or off');
    setYahooOff(db, !on);
    if (on) {
      // The days without prices are asked for now, and the depots worked out with them.
      void deps.sync.refreshAndRecompute();
      for (const source of listSources(db)) if (source.enabled && deps.connectors[source.kind].followsBanks) void deps.sync.syncNow(source.id);
    }
    return { on };
  });
  defineRoute(app, 'updateCoingecko', async (request) => {
    const answer = await setCoingeckoKey(deps, request.body?.key);
    // What had no price is looked for again now.
    void deps.sync.refreshAndRecompute();
    return answer;
  });
  defineRoute(app, 'removeCoingecko', async () => removeCoingeckoKey(deps));

  defineRoute(app, 'updateSettings', async (request) => {
    const mode = request.body?.displayMode ?? request.body?.displayCurrency;
    if (!isDisplayMode(mode)) throw new RequestError(400, 'Unknown display mode');
    setSetting(db, DISPLAY_CURRENCY_SETTING, mode);
    return settings();
  });

  defineRoute(app, 'updateAssetSettings', async (request) => {
    const asset = getAsset(db, request.params.assetId);
    if (!asset) throw new RequestError(404, 'Unknown asset');
    const { coingeckoId, hidden } = request.body ?? {};
    if (coingeckoId !== undefined && coingeckoId !== null && (typeof coingeckoId !== 'string' || coingeckoId.length > 100 || !COINGECKO_ID.test(coingeckoId))) {
      throw new RequestError(400, 'coingeckoId must be a CoinGecko coin id (lower case letters, digits and dashes)');
    }
    if (hidden !== undefined && typeof hidden !== 'boolean') throw new RequestError(400, 'hidden must be true or false');
    const mappingChanged = coingeckoId !== undefined && coingeckoId !== (asset.priceRef?.coingeckoId ?? null);
    if (mappingChanged) {
      const { coingeckoId: _old, ...rest } = asset.priceRef ?? {};
      const priceRef = coingeckoId === null ? rest : { ...rest, coingeckoId };
      setAssetSettings(db, asset.id, { priceRef: Object.keys(priceRef).length > 0 ? priceRef : null });
    }
    if (hidden !== undefined) setAssetSettings(db, asset.id, { hidden });
    // New price source: the prices of the old one go now (also for a hidden asset, which the price service skips) and
    // the stored history is recomputed at once, so past days and today agree (no false loss while new prices load).
    // Then the new prices are fetched and everything recomputed in the background (the answer does not wait for the
    // providers). An asset shown again gets its prices the same way. The demo keeps its fixed prices (it never
    // fetches any). A failed recompute here is only logged: the change is saved and the refresh recomputes again.
    const sourceChanged = !deps.config.demo && mappingChanged && priceSourceKey(getAsset(db, asset.id)!) !== priceSourceKey(asset);
    if (sourceChanged) clearPrices(db, asset.id);
    // Hiding or showing leaves the asset out of the statistics or brings it back: recomputed at once. A failed
    // recompute puts the flag back, so the filter never claims what the numbers do not show.
    if (hidden !== undefined) {
      await recomputeOr(() => setAssetSettings(db, asset.id, { hidden: asset.hidden }));
    }
    else if (sourceChanged) await deps.sync.recompute().catch((error: unknown) => request.log.error({ err: error }, 'Recompute failed'));
    if (mappingChanged || (hidden === false && asset.hidden)) void deps.sync.refreshAndRecompute();
    return assetRow(getAsset(db, asset.id)!, pricedAssets());
  });

  defineRoute(app, 'updateSourceSettings', async (request) => {
    const source = sourceOr404(db, request.params.sourceId);
    const hidden = request.body?.hidden;
    if (typeof hidden !== 'boolean') throw new RequestError(400, 'hidden must be true or false');
    const before = hiddenSourceIds(db).has(source.id);
    setSourceHidden(db, source.id, hidden);
    // Like a hidden asset: a failed recompute puts the flag back.
    await recomputeOr(() => setSourceHidden(db, source.id, before));
    return settings();
  });
};

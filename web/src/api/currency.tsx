// Display mode (CHF, USD or MIXED: prices in USD, the user's money in CHF) of the signed-in app. Remembered on the
// server (setting display_currency) and known from the app's start answer (api/boot.tsx) before any page renders, so
// pages never fetch CHF first and then USD. A `?currency=USD` (or `MIXED`) URL parameter overrides it for that view
// without saving (used for links and screenshots).
import { createContext, useCallback, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router';
import { currenciesOf, DEFAULT_MODE, isDisplayMode, type DisplayCurrency, type DisplayMode } from '@wealthview/shared';
import { setCurrencyCodes } from '../components/format';
import { apiRequest } from './client';
import { francMode, modeOf, rememberFrancMode, rememberMode } from './displayQuery';

interface CurrencyState {
  mode: DisplayMode;
  /** Currency of the user's amounts. */
  currency: DisplayCurrency;
  /** Currency of market prices per unit (differs from `currency` only in the mixed mode). */
  priceCurrency: DisplayCurrency;
  setMode(mode: DisplayMode): void;
  /** The other currency, and back: USD, or the franc mode used last (CHF or Mixed). */
  switchCurrency(): void;
  /** The last pick could not be saved on the server. */
  saveFailed: boolean;
}

const CurrencyContext = createContext<CurrencyState>({ mode: DEFAULT_MODE, ...currenciesOf(DEFAULT_MODE), setMode: () => {}, switchCurrency: () => {}, saveFailed: false });

/** `initial`: the mode saved on the server. */
export function CurrencyProvider({ initial, children }: { initial: DisplayMode; children: ReactNode }) {
  const [searchParams, setSearchParams] = useSearchParams();
  const fromUrl = searchParams.get('currency');
  const [saved, setSaved] = useState(initial);
  const [saveFailed, setSaveFailed] = useState(false);
  // Saves run one after another, so the server ends with the last pick.
  const saving = useRef<Promise<void>>(Promise.resolve());

  const setMode = useCallback(
    (mode: DisplayMode) => {
      setSaved(mode);
      rememberMode(mode);
      rememberFrancMode(mode);
      if (isDisplayMode(fromUrl)) {
        setSearchParams(
          (params) => {
            params.delete('currency');
            return params;
          },
          { replace: true },
        );
      }
      saving.current = saving.current.then(() =>
        apiRequest('updateSettings', { body: { displayMode: mode } }).then(
          () => setSaveFailed(false),
          () => setSaveFailed(true),
        ),
      );
    },
    [fromUrl, setSearchParams],
  );

  const mode = modeOf(searchParams, saved);
  const switchCurrency = useCallback(() => {
    // The mode in use counts, also one saved on another device.
    rememberFrancMode(mode);
    setMode(mode === 'USD' ? francMode() : 'USD');
  }, [mode, setMode]);
  const value = useMemo(() => ({ mode, ...currenciesOf(mode), setMode, switchCurrency, saveFailed }), [mode, setMode, switchCurrency, saveFailed]);
  // Set while rendering, before any page below formats a number: two currencies on screen need their codes.
  setCurrencyCodes(value.currency !== value.priceCurrency);
  return <CurrencyContext.Provider value={value}>{children}</CurrencyContext.Provider>;
}

export function useCurrency(): CurrencyState {
  return useContext(CurrencyContext);
}

// Privacy mode: one switch for the whole app that hides every amount (money, quantities of assets) behind dots, so
// nobody looking at the screen can read them. Percentages, prices per unit, dates and counts stay visible.
// The formatters in format.ts read the switch, so no page can print an amount while it is on; components re-render
// through useAmountsHidden(). The choice is kept per device.
import { deviceSwitch } from './deviceSwitch';

/** Always the same number of dots, so the length never tells the size of an amount. */
export const MASK = '••••••';

const STORAGE_KEY = 'wealthview.hideAmounts';
const hideAmounts = deviceSwitch(STORAGE_KEY);

// Hide on every open screen. Showing amounts again must be an explicit choice on the screen that reveals them.
globalThis.addEventListener?.('storage', (event) => {
  if (event.key === STORAGE_KEY && event.newValue === '1') hideAmounts.set(true);
});

/** True while amounts are hidden (read by the formatters). */
export const amountsHidden = hideAmounts.get;
export const setAmountsHidden = hideAmounts.set;
/** The switch as React state: a component that formats amounts itself re-renders when it flips. */
export const useAmountsHidden = hideAmounts.use;

// Media query state for layouts CSS alone cannot switch (a transposed table, the phone menu).
import { useCallback, useSyncExternalStore } from 'react';

const NARROW_QUERY = '(max-width: 640px)';
/** Up to this width the side menu folds into the top bar (same as ui.css). */
export const MENU_QUERY = '(max-width: 900px)';

export function useMedia(query: string): boolean {
  const subscribe = useCallback(
    (onChange: () => void) => {
      const media = window.matchMedia(query);
      media.addEventListener('change', onChange);
      return () => media.removeEventListener('change', onChange);
    },
    [query],
  );
  return useSyncExternalStore(
    subscribe,
    () => window.matchMedia(query).matches,
    () => false,
  );
}

/** From here on a page has two columns (same as ui.css). */
export const COLUMNS_QUERY = '(min-width: 1101px)';
/** Room for more: higher charts, a list in two columns under the chart (same as ui.css). */
export const WIDE_QUERY = '(min-width: 1500px)';

/** The height of a page's large chart: on a wide screen it is higher too. */
export function useChartHeight(phone: number, normal: number): number {
  const narrow = useNarrow();
  const wide = useMedia(WIDE_QUERY);
  return narrow ? phone : wide ? normal + 180 : normal;
}

/** True on phone-sized screens. */
export function useNarrow(): boolean {
  return useMedia(NARROW_QUERY);
}

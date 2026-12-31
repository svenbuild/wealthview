// Query of the analytics routes from the URL (?range=, ?from=, ?to=), the currencies of the display mode and the view.
import { useSearchParams } from 'react-router';
import { viewQuery, type RangeKey, type RangeQuery } from '@wealthview/shared';
import { useCurrency } from './currency';
import { feeMode, feeQuery, rangeQueryOf } from './displayQuery';
import { useViews } from './views';

export function useRangeQuery(): { query: RangeQuery & { range: RangeKey }; setRange(range: RangeKey): void } {
  const [searchParams, setSearchParams] = useSearchParams();
  const { view } = useViews();
  const mode = feeMode.use();
  const query = { ...rangeQueryOf(searchParams, useCurrency()), ...viewQuery(view), ...feeQuery(mode) };
  const setRange = (next: RangeKey) =>
    // In place of the range before: "back" leaves the page instead of going through every range looked at.
    setSearchParams(
      (params) => {
        params.set('range', next);
        return params;
      },
      { replace: true },
    );
  return { query, setRange };
}

// Transactions (DESIGN.md 5): the transfer review as one attention card on top, then the operations as a list
// grouped by day (what it was, where, amount and price), filters (a sheet on phones), paging, CSV export and the entry editor.
// Filters, page and the open entry live in the URL.
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { BANK_KINDS, INVESTED, viewQuery, type EntryKind, type TransactionRow, type SourceKind } from '@wealthview/shared';
import { apiUrl } from '../../api/client';
import { operationsQuery } from '../../api/displayQuery';
import { useCurrency } from '../../api/currency';
import { useApi } from '../../api/useApi';
import { useViews } from '../../api/views';
import { Counted } from '../../components/Counted';
import { formatCount } from '../../components/format';
import { Icon } from '../../components/layout/icons';
import { PageHeader, PageState } from '../../components/layout/Page';
import { Sheet } from '../../components/layout/Sheet';
import { ManagePage, Notice, useKeptApi, useStackedTables } from '../../components/manage/manage';
import { FILTER_KEYS, FilterForm, filterQuery, readFilters, type FilterKey } from './Filters';
import { BANK_KIND_LABELS, KIND_LABELS } from './kinds';
import { EntrySheets, OperationList, Pager } from './OperationList';
import { TransferReview } from './TransferReview';

export default function TransactionsPage() {
  const { currency } = useCurrency();
  const [params, setParams] = useSearchParams();
  const filters = readFilters(params);
  const { view, groups } = useViews();
  const listed = { ...filterQuery(filters), ...viewQuery(view) };
  if (params.get('swissDays') === '1') listed.swissDays = '1';
  const offset = Math.max(0, Math.floor(Number(params.get('offset')) || 0));
  const list = useKeptApi('operations', { query: operationsQuery(currency, listed, offset) });
  // Kept while another filter loads, so the choice does not empty itself.
  const [kinds, setKinds] = useState<EntryKind[]>([]);
  if (list.data && list.data.kinds !== kinds) setKinds(list.data.kinds);
  const review = useKeptApi('transferReview', { query: { currency } });
  const sources = useApi('sources');
  const settings = useApi('settings');
  const withBank = groups.includes('bank') && (view.group ?? 'bank') === 'bank';
  const categories = useApi('categories');
  // Whose bookings the list can hold.
  const isIn = (kind: SourceKind) => view.group === null || (view.group === 'crypto' ? !BANK_KINDS.has(kind) : view.group === 'bank' ? BANK_KINDS.has(kind) && kind !== 'finanzeninvest' : kind === 'raiffeisen' || kind === 'finanzeninvest');
  const counted = (sources.data?.sources ?? []).filter((source) => (filters.source ? source.id === filters.source : isIn(source.kind) && !view.without.includes(`source:${source.id}`))).map(({ id, name, kind }) => ({ name, kind, sourceId: id }));
  const phone = useStackedTables();
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);

  const update = (changes: Record<string, string | null>) =>
    setParams((current) => {
      const next = new URLSearchParams(current);
      for (const [key, value] of Object.entries(changes)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      return next;
    });

  const changeFilter = (key: FilterKey, value: string, also: Partial<Record<FilterKey, null>> = {}) => {
    const changes: Record<string, string | null> = { ...also, [key]: value || null, offset: null };
    // Calendar selections follow the list headings. Links from analytics keep their UTC ranges.
    if (key === 'from' || key === 'to') changes.swissDays = value || filters[key === 'from' ? 'to' : 'from'] ? '1' : null;
    // An account of another source would give an empty list.
    if (key === 'source' && value && filters.account) {
      const source = sources.data?.sources.find((item) => item.id === value);
      if (!source?.accounts.some((account) => account.id === filters.account)) changes.account = null;
    }
    update(changes);
  };
  const resetFilters = () => update({ ...emptyFilters(), offset: null });
  const reload = () => {
    list.reload();
    review.reload();
  };
  const done = (message: string) => {
    setNotice(message);
    reload();
  };

  const operations = list.data?.operations ?? [];
  const rows = operations.flatMap((operation) => operation.rows);
  const reviewRows = review.data
    ? [...review.data.candidates.flatMap((item) => [item.out, ...item.options, ...(item.group ?? [])]), ...review.data.links.flatMap((item) => [item.out, item.in])]
    : [];
  const active = Object.keys(filters).length;
  const open = (row: TransactionRow) => {
    setNotice(null);
    update({ entry: row.entryId });
  };

  const total = list.data?.total ?? 0;
  const pageEnd = Math.min(offset + operations.length, total);
  const filterForm = (
    <FilterForm
      filters={filters}
      sources={sources.data?.sources ?? []}
      assets={settings.data?.assets ?? []}
      kinds={kinds}
      categories={categories.data && (withBank || filters.category) ? [...categories.data.categories, { id: INVESTED, name: 'Invested', own: false }] : []}
      kindLabels={view.group === 'bank' ? BANK_KIND_LABELS : KIND_LABELS}
      onChange={changeFilter}
    />
  );
  return (
    <ManagePage>
      <Counted items={counted} />
      <PageHeader
        title="Transactions"
        description={list.data ? `${formatCount(total)} ${total === 1 ? 'transaction' : 'transactions'}${active > 0 ? ' match the filters' : ''}` : null}
        info="A purchase, its payment and its fees are shown as one line. The same goes for a day's rewards and for transfers between your accounts. Transactions of 0.00, such as card checks, appear only in the CSV export, which lists every entry."
      >
        {phone ? (
          <button type="button" className="icon-button" aria-haspopup="dialog" onClick={() => setFiltersOpen(true)}>
            <Icon name="Filter" size={18} />
            <span>Filters{active > 0 ? ` (${active})` : ''}</span>
          </button>
        ) : null}
        <button type="button" className="icon-button label-on-wide" onClick={() => update({ add: 'entry', manual: null, entry: null })}>
          <Icon name="Plus" size={18} />
          <span>Add entry</span>
        </button>
        <a className="button icon-button label-on-wide" href={apiUrl('transactionsCsv', { query: { currency, ...listed } })} download="transactions.csv">
          <Icon name="Download" size={18} />
          <span>Export CSV</span>
        </a>
      </PageHeader>
      <Notice text={notice} />
      {review.error ? <p className="note note-problem">Transfer review could not be loaded: {review.error.message}</p> : null}
      {review.data ? (
        <TransferReview data={review.data} onChanged={reload} onShowEntries={(account, asset) => update({ ...emptyFilters(), account, asset, offset: null })} onOpenEntry={open} />
      ) : null}

      <section className="card entries in-columns">
        {phone ? null : filterForm}
        <div className="table-bar">
          <span className="muted">
            {list.data
              ? total === 0
                ? 'No transactions'
                : rows.length === 0
                  ? `No transactions on this page (${total} in total)`
                  : `${offset + 1}–${pageEnd} of ${formatCount(total)}`
              : ''}
            {list.data && active > 0 ? ' match the filters' : ''}
            {list.data ? `, values in ${currency}` : ''}
          </span>
          {active > 0 ? (
            <button type="button" className="quiet" onClick={resetFilters}>
              Reset filters
            </button>
          ) : null}
        </div>
        <PageState loading={list.loading} error={list.error} />
        {list.data && rows.length === 0 ? <p className="empty">{active > 0 ? 'No transactions match the filters.' : Object.keys(viewQuery(view)).length > 0 ? 'No transactions in this view.' : 'No transactions yet. They appear after the first sync of a source.'}</p> : null}
        <OperationList operations={operations} currency={currency} onOpen={open} />
        <Pager total={total} offset={offset} onPage={(next) => update({ offset: next })} />
      </section>

      {phone && filtersOpen ? (
        <Sheet
          title="Filters"
          onClose={() => setFiltersOpen(false)}
          actions={
            <>
              <button type="button" className="primary" onClick={() => setFiltersOpen(false)}>
                Show {formatCount(total)}
              </button>
              {active > 0 ? (
                <button type="button" onClick={resetFilters}>
                  Reset filters
                </button>
              ) : null}
            </>
          }
        >
          {filterForm}
        </Sheet>
      ) : null}

      {/* A form starts from what the server says now, never from a list kept from before. */}
      <EntrySheets operations={list.confirmed ? operations : []} others={reviewRows} currency={currency} onDone={done} onNote={(problem) => (problem ? setNotice(problem) : reload())} />
    </ManagePage>
  );
}

/** Every filter key set to null (for update()). */
function emptyFilters(): Record<string, null> {
  return Object.fromEntries([...FILTER_KEYS, 'swissDays'].map((key) => [key, null]));
}

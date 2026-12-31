// Filter bar of the transactions page. The filters live in the URL (?source=&account=&asset=&kind=&from=&to=&q=),
// so a filtered view survives a reload and can be linked (e.g. from reconciliation).
import { useState, type InputHTMLAttributes } from 'react';
import { accountName, utcToSwiss, type AssetSettingRow, type EntryKind, type SourceDto, type SpendingCategory, type TransactionsQuery } from '@wealthview/shared';
import { DayField, FIRST_DAY } from '../../components/layout/Calendar';
import { Select } from '../../components/layout/Select';
import { Field } from '../../components/manage/manage';
import { isEntryKind } from './kinds';

export const FILTER_KEYS = ['source', 'account', 'asset', 'kind', 'category', 'from', 'to', 'q'] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];
export type Filters = Partial<Record<FilterKey, string>>;

export function readFilters(params: URLSearchParams): Filters {
  const filters: Filters = {};
  for (const key of FILTER_KEYS) {
    const value = params.get(key);
    if (value) filters[key] = value;
  }
  if (!isEntryKind(filters.kind ?? null)) delete filters.kind;
  return filters;
}

/** The filter part of the transactions query (also used for the CSV export). */
export function filterQuery(filters: Filters): TransactionsQuery {
  const { kind = null, ...rest } = filters;
  return { ...rest, kind: isEntryKind(kind) ? kind : undefined };
}

/**
 * Applied with Enter or when leaving the field; the key resets the text when the filters are reset. Enter is handled
 * here: the day fields of the filters keep the browser from submitting the form by itself.
 */
export function SearchInput({ value, onSearch, ...field }: { value: string; onSearch(text: string): void } & Pick<InputHTMLAttributes<HTMLInputElement>, 'id' | 'name' | 'placeholder' | 'aria-label'>) {
  const search = (text: string) => {
    if (text.trim() !== value) onSearch(text.trim());
  };
  return (
    <input
      key={value}
      type="search"
      defaultValue={value}
      autoComplete="off"
      onKeyDown={(event) => {
        if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
        event.preventDefault();
        search(event.currentTarget.value);
      }}
      onBlur={(event) => search(event.target.value)}
      {...field}
    />
  );
}

interface FilterBarProps {
  filters: Filters;
  sources: SourceDto[];
  assets: AssetSettingRow[];
  /** The kinds that occur, and their names. */
  kinds: EntryKind[];
  kindLabels: Record<EntryKind, string>;
  /** Of money spent; empty without a bank. */
  categories: SpendingCategory[];
  /** `also`: another filter that no longer fits. */
  onChange(key: FilterKey, value: string, also?: Partial<Record<FilterKey, null>>): void;
}

/** The filter fields: inline above the entries on wide screens, in a sheet on phones (the page decides). */
export function FilterForm({ filters, sources, assets, kinds, kindLabels, categories, onChange }: FilterBarProps) {
  const [today] = useState(() => utcToSwiss(Date.now()).slice(0, 10));
  const accounts = sources.filter((source) => !filters.source || source.id === filters.source).flatMap((source) => source.accounts);
  const select = (key: FilterKey, label: string, options: { value: string; label: string }[]) => (
    <Field label={label} htmlFor={`filter-${key}`}>
      <Select id={`filter-${key}`} value={filters[key] ?? ''} onChange={(event) => onChange(key, event.target.value)}>
        <option value="">All</option>
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </Select>
    </Field>
  );
  // One that is set stays to be seen and unset.
  const chosen = filters.kind as EntryKind | undefined;
  const kindOptions = chosen && !kinds.includes(chosen) ? [...kinds, chosen] : kinds;
  return (
    <form
      className="filters"
      role="search"
      onSubmit={(event) => {
        event.preventDefault();
        const input = event.currentTarget.elements.namedItem('q') as HTMLInputElement;
        onChange('q', input.value.trim());
      }}
    >
      {select('source', 'Source', sources.map((source) => ({ value: source.id, label: source.name })))}
      {select('account', 'Account', accounts.map((account) => ({ value: account.id, label: accountName(account) })))}
      {select('asset', 'Asset', assets.map((asset) => ({ value: asset.assetId, label: asset.symbol })))}
      {select('kind', 'Kind', kindOptions.map((kind) => ({ value: kind, label: kindLabels[kind] })))}
      {categories.length > 0 ? select('category', 'Spent on', categories.map((category) => ({ value: category.id, label: category.name }))) : null}
      <Field label="From" htmlFor="filter-from">
        <DayField id="filter-from" label="From" value={filters.from ?? ''} min={FIRST_DAY} max={today} onChange={(day) => (day > (filters.to ?? today) ? onChange('from', day, { to: null }) : onChange('from', day))} />
      </Field>
      <Field label="To" htmlFor="filter-to">
        <DayField id="filter-to" label="To" value={filters.to ?? ''} min={FIRST_DAY} max={today} onChange={(day) => (day !== '' && day < (filters.from ?? '') ? onChange('to', day, { from: null }) : onChange('to', day))} />
      </Field>
      <div className="filters-search">
        <Field label="Search" htmlFor="filter-q">
          <SearchInput id="filter-q" name="q" value={filters.q ?? ''} placeholder="Asset, note, tx hash or id" onSearch={(text) => onChange('q', text)} />
        </Field>
      </div>
    </form>
  );
}

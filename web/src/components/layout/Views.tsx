// The views above the numbers: All, the fixed groups that hold something, the saved ones, and a selection that is not
// saved yet. One tap changes what every page counts; a tap on the open one saves, renames or deletes it. Always one
// line, which moves sideways when it is too long.
import { useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { useLocation, useSearchParams } from 'react-router';
import { MAX_VIEW_NAME, sameView, viewQuery, type ViewFilter } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { askAhead } from '../../api/early';
import { useRangeQuery } from '../../api/query';
import { ALL_VIEW, GROUP_NAMES, useViews, viewName } from '../../api/views';
import { ActionNote, ConfirmDelete, Field, useAction } from '../manage/manage';
import { Icon } from './icons';
import { Sheet } from './Sheet';

interface Pill {
  key: string;
  name: string;
  view: ViewFilter;
}

/** The view shown now, when it is neither "All" nor a fixed group: `saved` under a name, or a selection of now. */
function useOwnView() {
  const { view, labels, saved } = useViews();
  const known = saved.find((item) => sameView(item, view)) ?? null;
  const own = known !== null || view.without.length > 0;
  return { own, known, name: viewName(view, saved, (item) => labels[item] ?? item.slice(item.indexOf(':') + 1)) };
}

/** True when the shown view is a selection worth a name of its own. */
export function useUnsavedView(): boolean {
  const { own, known } = useOwnView();
  return own && known === null;
}

export function ViewBar() {
  const { view, groups, saved, show } = useViews();
  const { own, known, name } = useOwnView();
  const { pathname } = useLocation();
  // No bank counts on this page.
  const investing = pathname === '/investments';
  const [params, setParams] = useSearchParams();
  const { query } = useRangeQuery();
  const [editing, setEditing] = useState(false);
  const row = useRef<HTMLDivElement>(null);
  const picked = JSON.stringify(viewQuery(view));
  // The open one stays in sight, without moving the page.
  useEffect(() => {
    const pill = row.current?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!row.current || !pill) return;
    const { scrollLeft, clientWidth } = row.current;
    if (pill.offsetLeft < scrollLeft || pill.offsetLeft + pill.offsetWidth > scrollLeft + clientWidth) row.current.scrollLeft = pill.offsetLeft - 32;
  }, [picked, saved]);
  if (groups.length === 0) return null;

  const pills: Pill[] = [
    { key: 'all', name: 'All', view: ALL_VIEW },
    ...groups.filter((group) => !investing || group !== 'bank').map((group) => ({ key: group, name: GROUP_NAMES[group], view: { group, without: [] } })),
    ...saved.map((item) => ({ key: item.id, name: item.name, view: { group: item.group, without: item.without } })),
    ...(own && !known ? [{ key: 'now', name, view }] : []),
  ];
  const open = (next: ViewFilter) => {
    show(next);
    // The page of a longer list may not exist in this one.
    if (params.has('offset')) {
      setParams(
        (current) => {
          current.delete('offset');
          return current;
        },
        { replace: true },
      );
    }
  };
  // The start page's numbers are on their way as the finger comes down.
  const aim = (next: ViewFilter) => {
    const { group: _group, without: _without, ...range } = query;
    if (pathname === '/' || investing) askAhead(investing ? 'investments' : 'overview', { query: { ...range, ...viewQuery(next) } });
  };
  return (
    <>
      <div className="views" role="group" aria-label="View" ref={row}>
        {pills.map((pill) => {
          const active = sameView(pill.view, investing && view.group === 'bank' ? ALL_VIEW : view);
          const mine = active && own;
          return (
            <button
              key={pill.key}
              type="button"
              aria-pressed={active}
              aria-label={mine ? `${pill.name}: ${known ? 'rename or delete' : 'save'}` : undefined}
              onPointerDown={active ? undefined : () => aim(pill.view)}
              onClick={mine ? () => setEditing(true) : () => open(pill.view)}
            >
              {pill.name}
              {mine ? known ? <Icon name="Edit" size={14} /> : <em>Save</em> : null}
            </button>
          );
        })}
      </div>
      {editing ? <ViewSheet onClose={() => setEditing(false)} /> : null}
    </>
  );
}

/** Gives the shown selection a name, or renames or deletes the shown saved view. `onDone`: it was saved or deleted. */
export function ViewSheet({ onClose, onDone = onClose }: { onClose(): void; onDone?(): void }) {
  const { view: shown, show, setViews } = useViews();
  // What it was opened for, whatever is shown meanwhile.
  const [view] = useState(shown);
  const [{ known, name: before }] = useState(useOwnView());
  const [name, setName] = useState(before.slice(0, MAX_VIEW_NAME));
  const action = useAction();
  const id = useId();
  const save = (event: FormEvent) => {
    event.preventDefault();
    void action
      .run(async () => {
        setViews(known ? await apiRequest('renameView', { params: { viewId: known.id }, body: { name } }) : await apiRequest('saveView', { body: { name, ...view } }));
        return null;
      })
      .then((done) => done && onDone());
  };
  const remove = () =>
    void action
      .run(async () => {
        setViews(await apiRequest('deleteView', { params: { viewId: known!.id }, body: {} }));
        show(ALL_VIEW);
        return null;
      })
      .then((done) => done && onDone());
  return (
    <Sheet
      title={known ? 'Edit view' : 'Save view'}
      variant="dialog"
      onClose={onClose}
      actions={
        <>
          <button type="submit" form={id} className="primary" disabled={action.busy || name.trim() === ''}>
            Save
          </button>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
        </>
      }
    >
      <form id={id} onSubmit={save}>
        <Field label="Name" htmlFor={`${id}-name`} help={known ? undefined : 'It appears next to All on every device.'}>
          <input id={`${id}-name`} value={name} maxLength={MAX_VIEW_NAME} onChange={(event) => setName(event.target.value)} />
        </Field>
      </form>
      <ActionNote action={action} />
      {known ? (
        <ConfirmDelete label={`Delete ${before}`} button="Delete view" busy={action.busy} onDelete={remove}>
          This only deletes the view. Your assets and sources stay as they are.
        </ConfirmDelete>
      ) : null}
    </Sheet>
  );
}

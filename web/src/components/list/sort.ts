// Sorting of the asset lists (overview, investments), and the glide of rows to their new places.
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { CHANGE_MS, motionOff } from '../motion';

/** Sorted copy by `value`; unknown values (no price) always last. */
export function sortRows<T>(rows: readonly T[], value: (row: T) => number | string | null, descending = true): T[] {
  return [...rows].sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if (left === null || right === null) return left === right ? 0 : left === null ? 1 : -1;
    const order = left < right ? -1 : left > right ? 1 : 0;
    return descending ? -order : order;
  });
}

/** The rows of `list` (children with a `data-row` key) glide when a new order moves them. */
export function useRowGlide(list: RefObject<HTMLElement | null>): void {
  const places = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const before = places.current;
    places.current = new Map();
    const top = list.current?.offsetTop ?? 0;
    for (const row of list.current?.querySelectorAll<HTMLElement>(':scope > [data-row]') ?? []) {
      const place = row.offsetTop - top;
      const from = before.get(row.dataset.row!);
      places.current.set(row.dataset.row!, place);
      if (from !== undefined && from !== place && !motionOff()) row.animate([{ transform: `translateY(${from - place}px)` }, { transform: 'none' }], { duration: CHANGE_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
    }
  });
}

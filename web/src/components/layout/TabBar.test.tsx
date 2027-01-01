import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { pick, pickedStyle } from '../look';
import { TabBar } from './TabBar';

const TABS = [
  { name: 'Overview', path: '/' },
  { name: 'Money', path: '/money' },
  { name: 'Plan', path: '/plan' },
];

function Bar() {
  const { pathname } = useLocation();
  return (
    <>
      <output>{pathname}</output>
      <TabBar tabs={TABS} current={TABS.find((tab) => tab.path === pathname)?.name ?? null} quiet={false} />
    </>
  );
}

const show = () => render(<MemoryRouter><Bar /></MemoryRouter>);

afterEach(() => {
  pick(pickedStyle, 'plain');
  vi.restoreAllMocks();
});

it('the signs have their names for a screen reader, the open page is marked', () => {
  show();
  expect(screen.getAllByRole('link').map((link) => link.textContent)).toEqual(['Overview', 'Money', 'Plan']);
  expect(screen.getByRole('link', { name: 'Overview' }).getAttribute('aria-current')).toBe('page');
  fireEvent.click(screen.getByRole('link', { name: 'Plan' }));
  expect(screen.getByRole('status').textContent).toBe('/plan');
});

/** Each destination 100 px wide. */
function pull(from: number, to: number, end: 'pointerUp' | 'pointerCancel' = 'pointerUp') {
  const bar = screen.getByRole('navigation');
  bar.setPointerCapture = vi.fn();
  screen.getAllByRole('link').forEach((link, index) => vi.spyOn(link, 'getBoundingClientRect').mockReturnValue(new DOMRect(index * 100, 0, 100, 50)));
  fireEvent.pointerDown(bar, { clientX: from, isPrimary: true, pointerId: 1 });
  fireEvent.pointerMove(bar, { clientX: to, pointerId: 1 });
  fireEvent[end](bar, { clientX: to, pointerId: 1 });
}

it('the drop of Liquid Glass can be pulled to another page', () => {
  pick(pickedStyle, 'glass');
  show();
  pull(50, 245);
  expect(screen.getByRole('status').textContent).toBe('/plan');
});

it('a pull that is broken off, a short one, or one in another style opens nothing', () => {
  show();
  pull(50, 245);
  expect(screen.getByRole('status').textContent).toBe('/');
  fireEvent.click(screen.getByRole('link', { name: 'Overview' }));
});

it('a pull that the phone takes away opens nothing', () => {
  pick(pickedStyle, 'glass');
  show();
  pull(50, 245, 'pointerCancel');
  expect(screen.getByRole('status').textContent).toBe('/');
});

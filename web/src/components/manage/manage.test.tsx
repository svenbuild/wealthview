import { act, fireEvent, render, screen } from '@testing-library/react';
import { lazy, Suspense, type ReactNode } from 'react';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { expect, it } from 'vitest';
import { useLateParams } from './manage';

/** Page /a whose late save closes the sheet `edit`, and page /b whose script arrives with `arrive`. */
function renderPages() {
  let save = () => {};
  let arrive = () => {};
  function PageA() {
    const changeLate = useLateParams();
    const { search } = useLocation();
    // The save keeps the function of the render it was started in.
    const close = () =>
      changeLate((current) => {
        if (current.get('edit') !== '1') return null;
        current.delete('edit');
        return current;
      });
    return (
      <>
        <button type="button" onClick={() => (save = close)}>
          Save
        </button>
        <Link to="/a?edit=1&q=btc">Search</Link>
        <Link to="/a?edit=2">Other</Link>
        <Link to="/b">B</Link>
        <p>A{search}</p>
      </>
    );
  }
  const PageB = lazy(() => new Promise<{ default: () => ReactNode }>((resolve) => (arrive = () => resolve({ default: () => <Link to="/a?edit=1">Page B</Link> }))));
  render(
    <MemoryRouter initialEntries={['/a?edit=1']}>
      <Suspense>
        <Routes>
          <Route path="/a" element={<PageA />} />
          <Route path="/b" element={<PageB />} />
        </Routes>
      </Suspense>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Save' }));
  const go = (name: string) => fireEvent.click(screen.getByRole('link', { name }));
  return { go, save: () => act(() => save()), arrive: () => act(async () => arrive()) };
}

it('a late save does not bring the user back while the next page still loads', async () => {
  const { go, save, arrive } = renderPages();
  go('B');
  expect(screen.getByText('A?edit=1')).toBeTruthy();
  save();
  await arrive();
  expect(screen.getByText('Page B')).toBeTruthy();
});

it('a late save does not bring the user back once the next page is there', async () => {
  const { go, save, arrive } = renderPages();
  go('B');
  await arrive();
  save();
  expect(screen.getByText('Page B')).toBeTruthy();
});

it('a late save leaves a new form alone that was opened after coming back to the page', async () => {
  const { go, save, arrive } = renderPages();
  go('B');
  await arrive();
  go('Page B');
  save();
  expect(screen.getByText('A?edit=1')).toBeTruthy();
});

it('a late save changes the parameters the page has by then, and only its own sheet', () => {
  const { go, save } = renderPages();
  go('Other');
  save();
  expect(screen.getByText('A?edit=2')).toBeTruthy();
  go('Search');
  save();
  expect(screen.getByText('A?q=btc')).toBeTruthy();
});

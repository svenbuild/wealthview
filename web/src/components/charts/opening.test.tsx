// The line draws itself once, when the app opens (a file of its own: only the first chart of an app does it).
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { renderApp, stubApi } from '../testing';

it('draws the line from the left when the app opens, and gives it a new shape for another range', async () => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }));
  stubApi();
  const { container } = await renderApp('/');
  const chart = () => container.querySelector<HTMLElement>('.hero-chart .chart-canvas')!;
  await waitFor(() => expect(chart().dataset.opening).toBe(''));
  fireEvent.click(screen.getByRole('button', { name: /^1Y/ }));
  await waitFor(() => expect(chart().dataset.opening).toBeUndefined());
});

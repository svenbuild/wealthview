// The user's own logo: picked on the page of an asset, seen at once, and taken back.
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { setServerLogos } from './logos';
import { callsOf, renderApp, stubApi } from './testing';

afterEach(() => setServerLogos({}));

const PICKED = '/api/logos/picked/asset%3ABTC?v=5';
const picture = (size = 10, name = 'logo.png') => new File([new Uint8Array(size)], name, { type: 'image/png' });

it('changes the logo of an asset with one pick, shows it at once, and resets it', async () => {
  const calls = stubApi((call) => (call.name === 'pickLogo' ? { logos: { 'PICKED:BTC': PICKED } } : call.name === 'dropLogo' ? { logos: {} } : undefined));
  const { container } = await renderApp('/assets/BTC');
  const button = await screen.findByRole('button', { name: 'Change logo of BTC' });
  fireEvent.click(button);
  const sheet = within(await screen.findByRole('dialog'));
  expect(sheet.queryByRole('button', { name: /Reset/ })).toBeNull();
  fireEvent.change(sheet.getByLabelText(/Change logo/), { target: { files: [picture()] } });
  await waitFor(() => expect(container.querySelector<HTMLImageElement>('.asset-head img')!.getAttribute('src')).toBe(`${PICKED}&size=64`));
  expect(callsOf(calls, 'pickLogo')[0]!.body).toMatchObject({ target: 'asset:BTC' });
  fireEvent.click(await sheet.findByRole('button', { name: /Reset/ }));
  await waitFor(() => expect(container.querySelector<HTMLImageElement>('.asset-head img')!.getAttribute('src')).toContain('/coins/'));
});

it('says it when a picture is too large, and what the server says about a bad one', async () => {
  stubApi((call) => {
    if (call.name === 'pickLogo') return new Response(JSON.stringify({ error: 'bad_request', message: 'This picture cannot be read' }), { status: 400, headers: { 'content-type': 'application/json' } });
    return undefined;
  });
  await renderApp('/assets/BTC');
  fireEvent.click(await screen.findByRole('button', { name: 'Change logo of BTC' }));
  const sheet = within(await screen.findByRole('dialog'));
  fireEvent.change(sheet.getByLabelText(/Change logo/), { target: { files: [picture(5 * 1024 * 1024 + 1)] } });
  expect(await sheet.findByText(/larger than 5 MB/)).toBeTruthy();
  fireEvent.change(sheet.getByLabelText(/Change logo/), { target: { files: [picture()] } });
  expect(await sheet.findByText(/cannot be read/)).toBeTruthy();
});

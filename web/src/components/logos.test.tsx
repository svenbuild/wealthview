import { act, fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AssetIcon } from './AssetIcon';
import { assetLogos } from './coins';
import { loadServerLogos, setServerLogos } from './logos';
import { SourceLogo, sourceLogo } from './SourceLogo';
import { mockFetch } from './testing';

describe('coin logos', () => {
  it('takes the server logo first, then the bundled official one, then the open CC0 set, else none', () => {
    const server = { APT: '/api/logos/other-token', DASH: '/api/logos/dash', PEPE: '' };
    // The server knows the held coin's CoinGecko id: a token that only shares the ticker gets its own logo, and no
    // bundled logo of the other coin stands in when it does not load.
    expect(assetLogos('APT', 32, server)).toEqual(['/api/logos/other-token.64.webp']);
    expect(assetLogos('APT', 32)).toEqual([expect.stringMatching(/^\/coins\/official\/apt\.64\.webp\?v=\w+$/)]);
    expect(assetLogos('eth', 32)).toEqual([expect.stringMatching(/official\/eth\.64\.webp/), expect.stringMatching(/^\/coins\/cc0\/eth\.svg\?v=\w+$/)]);
    expect(assetLogos('DASH', 32, server)).toEqual(['/api/logos/dash.64.webp']);
    expect(assetLogos('DASH', 32)).toEqual([expect.stringMatching(/cc0\/dash\.svg/)]);
    expect(assetLogos('MOON', 32)).toEqual([]);
    // Two different held coins share PEPE: no logo at all, so neither shows the other's.
    expect(assetLogos('PEPE', 32, server)).toEqual([]);
    // Fiat keeps its sign circle although the CC0 set has a USD icon.
    expect(assetLogos('USD', 32)).toEqual([]);
    expect(assetLogos('PLN', 32)).toEqual([]);
  });

  it('takes the smallest logo file that fills the icon on the screen', () => {
    const sizes = (ratio: number) => {
      vi.stubGlobal('devicePixelRatio', ratio);
      return [18, 32, 44].map((size) => /\.(\d+)\.webp/.exec(assetLogos('BTC', size)[0]!)![1]);
    };
    expect(sizes(1)).toEqual(['64', '64', '64']);
    expect(sizes(2)).toEqual(['64', '64', '128']);
    // A phone: the small icons of the overview stay small files.
    expect(sizes(3)).toEqual(['64', '128', '128']);
  });

  it('shows the next logo when one does not load, and the letter circle after the last', () => {
    const { container } = render(<AssetIcon symbol="ETH" />);
    const first = container.querySelector('img')!.getAttribute('src');
    expect(first).toMatch(/official/);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('img')!.getAttribute('src')).toMatch(/cc0/);
    fireEvent.error(container.querySelector('img')!);
    expect(container.querySelector('.asset-icon-letters')!.textContent).toBe('E');
  });

  it('shows a letter circle without a logo, and switches to the server logo once its list is loaded', async () => {
    vi.stubGlobal('fetch', vi.fn(mockFetch({ logos: () => ({ logos: { MOON: '/api/logos/moon-token' } }) })));
    const { container } = render(<AssetIcon symbol="MOON" />);
    expect(container.querySelector('.asset-icon-letters')!.textContent).toBe('M');
    await act(() => loadServerLogos(Date.now() + 3_600_000));
    expect(container.querySelector('img')!.getAttribute('src')).toBe('/api/logos/moon-token.64.webp');
  });
});

describe('source logos', () => {
  it('shows the logo the operator has put on the server before its own', () => {
    const { container } = render(<SourceLogo kind="kraken" />);
    act(() => setServerLogos({ 'OWN:KRAKEN': '/api/logos/own/kraken.svg?v=1' }));
    expect(container.querySelector('img')!.getAttribute('src')).toBe('/api/logos/own/kraken.svg?v=1');
    act(() => setServerLogos({}));
  });

  it('shows the official mark of each source kind and a type icon otherwise', () => {
    for (const kind of ['kraken', 'revolutx', 'onekey'] as const) expect(sourceLogo(kind), kind).not.toBeNull();
    const { container } = render(
      <>
        <SourceLogo kind="kraken" />
        <SourceLogo kind={null} size={14} />
      </>,
    );
    const [kraken, none] = container.querySelectorAll('.source-logo');
    expect(kraken!.querySelector('img')!.getAttribute('src')).toMatch(/kraken.*\.svg/);
    expect(none!.className).toBe('source-logo small source-logo-generic');
    expect(none!.querySelector('svg')).not.toBeNull();
  });
});

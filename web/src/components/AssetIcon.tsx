// Asset logo: a picture the user picked, else the coin's logo (see assetLogos; the next one when a file does not load), or a circle in the asset's
// color with its first letter (fiat: its sign). A fund or share: the logo of who issues it, else an icon of its kind.
import { useState, type CSSProperties } from 'react';
import { assetColor, assetLogos, isFiat } from './coins';
import { Badge, BADGE_FROM } from './Badge';
import { contractOf, markOf } from './issuers';
import { Icon, type IconName } from './layout/icons';
import { pickedLogoUrl, useServerLogos } from './logos';

const FIAT_SIGNS: Record<string, string> = { CHF: 'Fr', USD: '$', EUR: '€', GBP: '£', JPY: '¥' };

interface AssetIconProps {
  symbol: string;
  /** Diameter in pixels. */
  size?: number;
  /** Only logos bundled with the app (chain marks: a user's price mapping must not change them). */
  bundledOnly?: boolean;
}

export function AssetIcon({ symbol, size = 32, bundledOnly = false }: AssetIconProps) {
  const serverLogos = useServerLogos();
  // Logos that failed to load (a cached file gone, a broken image): the next one is shown.
  const [failed, setFailed] = useState<string[]>([]);
  const picked = bundledOnly ? undefined : pickedLogoUrl(serverLogos[`PICKED:${symbol.toUpperCase()}`], size);
  if (picked && !failed.includes(picked)) {
    return (
      <span className="asset-icon" style={{ '--asset': assetColor(symbol), '--icon-size': `${size}px` } as CSSProperties} aria-hidden="true">
        <img src={picked} alt="" width={size} height={size} onError={() => setFailed((urls) => [...urls, picked])} />
      </span>
    );
  }
  const contract = bundledOnly ? null : contractOf(symbol);
  if (contract) {
    return (
      <span className="contract-icon">
        <AssetIcon symbol={contract} size={size} />
        {size >= BADGE_FROM ? <Badge name="Futures" /> : null}
      </span>
    );
  }
  const mark = bundledOnly ? null : markOf(symbol);
  if (mark) {
    return (
      <span className={mark.logo ? 'asset-icon asset-mark' : 'asset-icon asset-mark source-logo-generic'} style={{ '--asset': assetColor(symbol), '--icon-size': `${size}px` } as CSSProperties} aria-hidden="true">
        {mark.logo ? <img src={mark.logo} alt="" width={size} height={size} /> : <Icon name={mark.kind === 'fund' ? 'Fund' : 'Stock'} size={Math.round(size * 0.6)} />}
        {mark.gold && size >= BADGE_FROM ? <Badge name="Gold" /> : null}
      </span>
    );
  }
  const logos = assetLogos(symbol, size, bundledOnly ? {} : serverLogos);
  const logo = logos.find((url) => !failed.includes(url));
  const style = { '--asset': assetColor(symbol), '--icon-size': `${size}px` } as CSSProperties;
  if (logo) {
    return (
      <span className="asset-icon" style={style} aria-hidden="true">
        <img src={logo} alt="" width={size} height={size} onError={() => setFailed((urls) => [...urls, logo])} />
      </span>
    );
  }
  const upper = symbol.toUpperCase();
  const letters = isFiat(upper) ? (FIAT_SIGNS[upper] ?? upper.slice(0, 1)) : upper.slice(0, 1);
  return (
    <span className="asset-icon asset-icon-letters" style={style} aria-hidden="true">
      {letters}
    </span>
  );
}

/** A round sign in the place of an asset's logo, for what money did. */
export function WayIcon({ name, size = 32 }: { name: IconName; size?: number }) {
  return (
    <span className="asset-icon source-logo-generic" style={{ '--icon-size': `${size}px` } as CSSProperties} aria-hidden="true">
      <Icon name={name} size={Math.round(size * 0.6)} />
    </span>
  );
}

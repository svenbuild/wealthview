// Logo of a source or an account: a picture the user picked, else one of the operator (server/src/logos/own.ts), else the provider's official app icon (assets/sources, where
// they come from is in the README there), else its letters in its color; without a kind a line icon.
import type { CSSProperties } from 'react';
import type { SourceKind } from '@wealthview/shared';
import { accountBadge, Badge, BADGE_FROM } from './Badge';
import { brandColor } from './coins';
import { Icon } from './layout/icons';
import { pickedLogoUrl, serverLogoOf, useServerLogos } from './logos';

// Separate files, loaded only where a source is shown.
const LOGOS = import.meta.glob<string>('../assets/sources/*.{svg,webp}', { eager: true, query: '?no-inline', import: 'default' });

/** The letters of each kind, where there is no logo. */
const LETTERS: Record<SourceKind, string> = { kraken: 'K', revolutx: 'RX', onekey: '1K', revolut: 'R', raiffeisen: 'Ra', finanzeninvest: 'FI' };

/** Address of the logo of a source kind, null when there is none. */
export const sourceLogo = (kind: string): string | null => serverLogoOf(`own:${kind}`) ?? LOGOS[`../assets/sources/${kind}.svg`] ?? LOGOS[`../assets/sources/${kind}.webp`] ?? null;

interface SourceLogoProps {
  /** 'bank': all banks together. Null: no source (the transit account between two sources), shown as a wallet. */
  kind: SourceKind | 'bank' | null;
  /** Edge length in pixels. */
  size?: number;
  /** Name of the account it stands for: a small sign for its use. */
  account?: string;
  /** Ids, for a picture the user picked. */
  accountId?: string;
  sourceId?: string;
}

/** The picture picked for an account (or its source), or for a source. */
export const pickedSourceLogo = ({ accountId, sourceId }: { accountId?: string; sourceId?: string }, size: number) => pickedLogoUrl(serverLogoOf(accountId ? `account:${accountId}` : `source:${sourceId}`), size);

export function SourceLogo({ kind, size = 40, account, accountId, sourceId }: SourceLogoProps) {
  useServerLogos();
  const badge = account && size >= BADGE_FROM ? accountBadge(account) : null;
  const style = { '--logo-size': `${size}px` } as CSSProperties;
  // Small logos get the small corner, so they stay squares with round corners.
  const name = size < 28 ? 'source-logo small' : 'source-logo';
  const logo = pickedSourceLogo({ accountId, sourceId }, size) ?? (kind ? sourceLogo(kind) : null);
  if (logo) {
    return (
      <span className={name} style={style} aria-hidden="true">
        <img src={logo} alt="" width={size} height={size} />
        {badge ? <Badge name={badge} /> : null}
      </span>
    );
  }
  if (kind && kind !== 'bank') {
    return (
      <span className={`${name} source-logo-letters`} style={{ ...style, '--asset': brandColor(kind) } as CSSProperties} data-letters={LETTERS[kind]} aria-hidden="true">
        {badge ? <Badge name={badge} /> : null}
      </span>
    );
  }
  return (
    <span className={`${name} source-logo-generic`} style={style} aria-hidden="true">
      <Icon name={kind === 'bank' ? 'Bank' : 'Wallet'} size={Math.round(size * 0.6)} />
    </span>
  );
}

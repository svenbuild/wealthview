// A small sign in the corner of a logo, which tells rows with the same logo apart.
import { Icon, type IconName } from './layout/icons';

/** Smaller logos have no room for one. */
export const BADGE_FROM = 28;

export function Badge({ name }: { name: IconName }) {
  return (
    <span className={name === 'Gold' ? 'logo-badge gold' : 'logo-badge'}>
      <Icon name={name} size={11} />
    </span>
  );
}

/** What an account is for, by its name. */
export function accountBadge(name: string): IconName | null {
  if (/futures/i.test(name)) return 'Futures';
  if (/gemeinsam|shared|joint/i.test(name)) return 'Shared';
  if (/fonds|fund/i.test(name)) return 'Fund';
  if (/spar|saving/i.test(name)) return 'Savings';
  return /privat|lohn|alltag|salary|current/i.test(name) ? 'Daily' : null;
}

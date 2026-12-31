// Small inline flag next to a value: stale price, incomplete history, hidden asset.

/** Why the P/L of an asset is marked as incomplete. */
export const INCOMPLETE = 'P/L is incomplete: missing history, an oversold account or an unvalued trade';

interface MarkerProps {
  label: string;
  /** Longer explanation (tooltip). */
  title?: string;
  tone?: 'warning' | 'muted';
}

export function Marker({ label, title, tone = 'warning' }: MarkerProps) {
  return (
    <span className={`marker marker-${tone}`} title={title}>
      {label}
    </span>
  );
}

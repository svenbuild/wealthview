// One small grey line on top of a page: the logos of what its numbers count. A tap, or the mouse on it, names them.
import { sourceLogo, SourceLogo } from './SourceLogo';
import type { SourceKind } from '@wealthview/shared';
import { Info } from './Info';

export interface CountedItem {
  name: string;
  kind: SourceKind | null;
}

const MOST = 6;

export function Counted({ items }: { items: CountedItem[] }) {
  // Two accounts of one bank have one logo.
  const logos = items.filter((item, index) => items.findIndex((other) => (sourceLogo(other.kind ?? '') ? other.kind === item.kind : other.name === item.name)) === index);
  if (items.length === 0) return null;
  const names = [...new Set(items.map((item) => item.name))].join(', ');
  return (
    <p className="counted">
      <Info
        label={`Counts ${names}`}
        face={
          <>
            {logos.slice(0, MOST).map((item) => (
              <SourceLogo key={item.name} kind={item.kind} size={16} />
            ))}
            {logos.length > MOST ? <span>+{logos.length - MOST}</span> : null}
          </>
        }
      >
        Counts {names}
      </Info>
    </p>
  );
}

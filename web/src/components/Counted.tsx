// One small grey line on top of a page: the logos of what its numbers count. A tap, or the mouse on it, names them.
import { useServerLogos } from './logos';
import { pickedSourceLogo, sourceLogo, SourceLogo } from './SourceLogo';
import type { SourceKind } from '@wealthview/shared';
import { Info } from './Info';

export interface CountedItem {
  name: string;
  kind: SourceKind | null;
  /** Ids, for a picture the user picked. */
  accountId?: string;
  sourceId?: string;
}

const MOST = 6;

export function Counted({ items }: { items: CountedItem[] }) {
  useServerLogos();
  // Two accounts of one bank have one logo.
  const faceOf = (item: CountedItem) => pickedSourceLogo(item, 16)?.replace(/^.*\/|&.*$/g, '') ?? (sourceLogo(item.kind ?? '') ? item.kind : item.name);
  const logos = items.filter((item, index) => items.findIndex((other) => faceOf(other) === faceOf(item)) === index);
  if (items.length === 0) return null;
  const names = [...new Set(items.map((item) => item.name))].join(', ');
  return (
    <p className="counted">
      <Info
        label={`Includes ${names}`}
        face={
          <>
            {logos.slice(0, MOST).map((item) => (
              <SourceLogo key={item.name} kind={item.kind} size={16} accountId={item.accountId} sourceId={item.sourceId} />
            ))}
            {logos.length > MOST ? <span>+{logos.length - MOST}</span> : null}
          </>
        }
      >
        Includes {names}
      </Info>
    </p>
  );
}

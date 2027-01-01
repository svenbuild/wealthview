// The first page of a new WealthView: what do you have? One answer or several, then their setups one after the other. A
// file answers it by itself.
import { useState } from 'react';
import type { ConnectorInfo } from '@wealthview/shared';
import { useBoot } from '../../../api/boot';
import { apiRequest } from '../../../api/client';
import { ActionNote, useAction } from '../../../components/manage/manage';
import { SourceLogo } from '../../../components/SourceLogo';
import { WHAT, type SetupKind } from './kinds';
import { DropFiles } from './Steps';

const nameOf = (kind: SetupKind, connectors: ConnectorInfo[]) => connectors.find((item) => item.kind === kind)?.displayName ?? 'Manual entry';
export const kindsOf = (connectors: ConnectorInfo[]): SetupKind[] => [...connectors.map((item) => item.kind), 'manual'];

/** The kinds in the sheet that adds one source. */
export function KindPicker({ connectors, kind, onKind }: { connectors: ConnectorInfo[]; kind: SetupKind; onKind(kind: SetupKind): void }) {
  return (
    <div className="seg kind-picker" role="group" aria-label="Kind">
      {kindsOf(connectors).map((item) => (
        <button key={item} type="button" aria-pressed={item === kind} onClick={() => onKind(item)}>
          <SourceLogo kind={item === 'manual' ? null : item} size={20} />
          {nameOf(item, connectors)}
        </button>
      ))}
    </div>
  );
}

interface ChooseProps {
  connectors: ConnectorInfo[];
  onStart(kinds: SetupKind[]): void;
  reading: boolean;
  onFiles(files: File[]): void;
}

export function Choose({ connectors, onStart, reading, onFiles }: ChooseProps) {
  const [picked, setPicked] = useState<SetupKind[]>([]);
  const look = useAction();
  const { demo } = useBoot();
  const openDemo = () =>
    look.run(async () => {
      await apiRequest('startDemo', { body: {} });
      window.location.assign('/');
      return null;
    });
  return (
    <section className="choose" aria-labelledby="choose-title">
      <h2 id="choose-title">What do you have?</h2>
      <p className="lead">Pick everything that applies. WealthView guides you through them one by one, and you can skip any of them.</p>
      <div className="choose-kinds">
        {kindsOf(connectors).map((kind) => (
          <button key={kind} type="button" aria-pressed={picked.includes(kind)} onClick={() => setPicked(picked.includes(kind) ? picked.filter((item) => item !== kind) : [...picked, kind])}>
            <SourceLogo kind={kind === 'manual' ? null : kind} size={36} />
            <span>
              <b>{nameOf(kind, connectors)}</b>
              <small>{WHAT[kind]}</small>
            </span>
          </button>
        ))}
      </div>
      <div className="buttons">
        <button type="button" className="primary" disabled={picked.length === 0} onClick={() => onStart(kindsOf(connectors).filter((kind) => picked.includes(kind)))}>
          {picked.length > 1 ? `Set up these ${picked.length}` : 'Set up'}
        </button>
        {demo ? null : (
          <button type="button" className="quiet" disabled={look.busy} onClick={() => void openDemo()}>
            {look.busy ? 'Preparing the demo' : 'Try the demo first'}
          </button>
        )}
      </div>
      <ActionNote action={look} />
      <DropFiles label="Files from a bank or broker" text="Or drop files from your bank or broker here" busy={reading} onFiles={onFiles} />
    </section>
  );
}

// Building blocks of the settings page: a titled card of rows, and one row (label and muted line, control on the right).
import type { ReactNode } from 'react';
import { Info } from '../../components/Info';

interface SettingsGroupProps {
  title: string;
  /** Anchor for links from elsewhere (the warnings link to #prices). */
  id?: string;
  /** One short line under the title: a state, or what to do. */
  note?: ReactNode;
  /** Explains the settings, behind an "i". */
  info?: ReactNode;
  children: ReactNode;
}

/** A titled card of setting rows. */
export function SettingsGroup({ title, id, note, info, children }: SettingsGroupProps) {
  return (
    <section className="card settings-group" id={id} aria-labelledby={id ? `${id}-title` : undefined}>
      <div className="with-info">
        <h2 id={id ? `${id}-title` : undefined}>{title}</h2>
        {info ? <Info>{info}</Info> : null}
      </div>
      {note ? <p className="card-note">{note}</p> : null}
      {children}
    </section>
  );
}

interface SettingRowProps {
  label: ReactNode;
  sub?: ReactNode;
  /** Explains the setting, behind an "i". */
  info?: ReactNode;
  icon?: ReactNode;
  /** On a phone the control goes under the text (a wide button). */
  stacked?: boolean;
  /** The control on the right (switch, select, button). */
  children?: ReactNode;
}

/** Label (and a muted line) on the left, its control on the right. */
export function SettingRow({ label, sub, info, icon, stacked, children }: SettingRowProps) {
  return (
    <div className={['setting-row', icon && 'with-icon', stacked && 'stacked'].filter(Boolean).join(' ')}>
      {icon}
      <span className="setting-text">
        <span className="setting-label">
          {label}
          {info ? <Info>{info}</Info> : null}
        </span>
        {sub ? <span className="setting-sub">{sub}</span> : null}
      </span>
      {children ? <span className="setting-control">{children}</span> : null}
    </div>
  );
}

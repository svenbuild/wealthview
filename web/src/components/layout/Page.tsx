// Page building blocks: header, section (a card), loading and error states.
import type { ReactNode } from 'react';
import { unreachable } from '../../api/client';
import { Info } from '../Info';

interface PageHeaderProps {
  title: string;
  /** Controls on the right (range selector, actions). */
  children?: ReactNode;
  /** Small line below the title. */
  description?: ReactNode;
  /** Explains the page (e.g. the time the numbers refer to), behind an "i". */
  info?: ReactNode;
}

export function PageHeader({ title, children, description, info }: PageHeaderProps) {
  return (
    <header className="page-head">
      <div className="page-title">
        <div className="with-info">
          <h1>{title}</h1>
          {info ? <Info>{info}</Info> : null}
        </div>
        {description ? <p className="page-description">{description}</p> : null}
      </div>
      {children ? <div className="page-controls">{children}</div> : null}
    </header>
  );
}

interface SectionProps {
  title: string;
  children: ReactNode;
  /** Controls or a number on the right of the heading. */
  aside?: ReactNode;
  /** Explains what the card shows, behind an "i". */
  info?: ReactNode;
  /** Extra class (grid placement). */
  className?: string;
}

/** A titled card. */
export function Section({ title, children, aside, info, className }: SectionProps) {
  return (
    <section className={`card ${className ?? ''}`.trim()}>
      <div className="block-head">
        <div className="with-info">
          <h2>{title}</h2>
          {info ? <Info>{info}</Info> : null}
        </div>
        {aside ? <div className="block-aside">{aside}</div> : null}
      </div>
      {children}
    </section>
  );
}

/**
 * A page with numbers: on wide screens the hero card on the left with the cards marked
 * `side` beside it, every other card below in full width. One column on phones.
 */
export function TabPage({ children }: { children: ReactNode }) {
  return <div className="tab-page">{children}</div>;
}

interface PageStateProps {
  loading: boolean;
  error: Error | null;
  /** The page draws its own placeholders: loading shows nothing visible. */
  quiet?: boolean;
}

/**
 * A placeholder card while loading, or the error; renders nothing once data is there. `data-loading` lets the
 * screenshot script and the tests wait.
 */
export function PageState({ loading, error, quiet = false }: PageStateProps) {
  if (loading) {
    return quiet ? (
      <span className="visually-hidden" data-loading="true">
        Loading
      </span>
    ) : (
      <div className="card page-loading" data-loading="true">
        <span className="visually-hidden">Loading</span>
        <div className="skeleton skeleton-big" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-block" />
      </div>
    );
  }
  // Away is no error of the page: it goes on by itself.
  if (error) return <p className={unreachable(error) ? 'card muted' : 'card error'} role="status">{error.message}</p>;
  return null;
}

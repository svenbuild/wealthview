// Loading everything again, in one move: the round arrow at the top, or pulling the page down with a finger.
import { useRef, type ReactNode } from 'react';
import { isRestarting, RESTARTING } from '../../api/client';
import { refreshAll, useRefreshState } from '../../api/refresh';
import { Notice } from '../manage/manage';
import { place, useDrag } from './drag';
import { Icon } from './icons';

export function RefreshButton() {
  const { busy } = useRefreshState();
  return (
    <button type="button" className={busy ? 'top-button spinning' : 'top-button'} aria-label={busy ? 'Loading everything again' : 'Load everything again'} title="Load everything again" aria-busy={busy} onClick={() => void refreshAll()}>
      <Icon name="Sync" size={20} />
    </button>
  );
}

/** What the last run ended with, for a few seconds at the bottom of the screen. */
export function RefreshNote() {
  return <Notice text={useRefreshState().result} />;
}

/** Stays above the page while its numbers are not fresh ones. */
export function OldNumbers() {
  const { old, busy } = useRefreshState();
  if (!old) return null;
  return (
    <div className="alerts" role="status">
      <div className="alert">
        <span className="alert-main">
          <i className="warning-dot" aria-hidden="true" />
          <span className="alert-title">{isRestarting() ? `${RESTARTING}. Last known numbers` : 'No connection, last known numbers'}</span>
        </span>
        <button type="button" className="alert-action" disabled={busy} onClick={() => void refreshAll()}>
          Retry
        </button>
      </div>
    </div>
  );
}

/** Pulled this far, letting go loads everything again. */
const FAR_PX = 72;
/** The page gives way less the further it is pulled. */
const give = (distance: number) => 110 * (1 - Math.exp(-distance / 150));

/** The page's content follows the finger down, under an arrow that turns with the pull; the arrow at the top then spins. */
export function PullToRefresh({ children }: { children: ReactNode }) {
  const page = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLSpanElement>(null);
  const show = (distance: number, settle = false) => {
    const pulled = give(distance);
    place(page.current, pulled ? `translateY(${pulled}px)` : '', settle);
    if (!arrow.current) return;
    place(arrow.current, `translateY(${pulled}px) rotate(${distance * 2.4}deg)`, settle);
    arrow.current.style.opacity = String(Math.min(1, pulled / give(FAR_PX)));
    arrow.current.classList.toggle('ready', distance >= FAR_PX);
  };
  useDrag(null, {
    axis: 'down',
    starts: (target) => window.scrollY <= 0 && !target.closest('[role="dialog"], .sheet-backdrop, .chart-canvas.move'),
    move: (distance) => show(distance),
    end: (distance) => {
      show(0, true);
      if (distance >= FAR_PX) void refreshAll();
    },
  });
  return (
    <>
      <span className="pull-arrow" ref={arrow} aria-hidden="true">
        <Icon name="Sync" size={20} />
      </span>
      <div className="pull-page" ref={page}>
        {children}
      </div>
    </>
  );
}

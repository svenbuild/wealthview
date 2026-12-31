// The one overlay of the app: every editor, picker, menu and confirmation opens in it. Phones: a bottom sheet over
// the page (handle, rounded top, scrolls inside, actions at the bottom above the gesture bar). Wide screens: a side
// panel on the right, or a centred dialog for short questions (variant "dialog"). Same header (title, round close
// button), same spacing, same button order (main action first), same focus handling: focus moves in, Tab stays
// inside, Escape, a tap beside it or (phones) dragging it down closes it, and focus returns to the button that opened
// it. It leaves the way it came.
import { useCallback, useEffect, useId, useRef, type ReactNode } from 'react';
import { motionOff, SETTLE_MS } from '../motion';
import { place, useDrag } from './drag';
import { Icon } from './icons';
import { MENU_QUERY, useMedia } from './useNarrow';

const FOCUSABLE = 'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

interface SheetProps {
  title: string;
  onClose(): void;
  children: ReactNode;
  /** Buttons at the bottom, the main action first. */
  actions?: ReactNode;
  /** panel (default): side panel on wide screens. dialog: a small centred box (confirmations, short pickers). */
  variant?: 'panel' | 'dialog';
  /** Extra class of the sheet box. */
  className?: string;
  /** Element id of the sheet box (for aria-controls of the button that opens it). */
  id?: string;
  /**
   * Where focus goes once the sheet is closed. Default: the element that had focus when it opened, which is not the
   * button that opened it in browsers that do not focus a tapped button (iOS Safari): such callers name the button.
   */
  returnFocus?(): HTMLElement | null;
}

export function Sheet({ title, onClose, children, actions, variant = 'panel', className, id, returnFocus }: SheetProps) {
  const titleId = useId();
  const panel = useRef<HTMLElement>(null);
  const backdrop = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  const focusTarget = useRef(returnFocus);
  useEffect(() => {
    close.current = onClose;
    focusTarget.current = returnFocus;
  });
  const leaving = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Slides out, then closes. */
  const leave = useCallback(() => {
    if (leaving.current !== null) return;
    if (motionOff()) {
      close.current();
      return;
    }
    backdrop.current?.classList.add('leaving');
    leaving.current = setTimeout(() => close.current(), SETTLE_MS - 40);
  }, []);
  // Gone meanwhile (another page was opened): nothing left to close.
  useEffect(() => () => clearTimeout(leaving.current ?? undefined), []);
  const phone = useMedia(MENU_QUERY);
  useDrag(
    panel,
    {
      axis: 'down',
      // Its content scrolls first: only a sheet at its top moves. A field keeps its own gestures.
      starts: (target) => !target.closest('input, select, textarea') && (target.closest('.sheet-body')?.scrollTop ?? 0) <= 0,
      move: (distance) => place(panel.current, `translateY(${distance}px)`),
      end: (distance, flick) => {
        if (distance > 110 || (flick && distance > 24)) {
          place(panel.current, 'translateY(100%)', true);
          leave();
        } else place(panel.current, '', true);
      },
    },
    phone,
  );
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = panel.current;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') leave();
      // Tab stays inside the sheet (it is modal).
      if (event.key !== 'Tab' || !panel.current) return;
      const focusable = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((element) => !element.hasAttribute('disabled'));
      const first = focusable[0];
      const last = focusable.at(-1);
      if (!first || !last) return;
      if (event.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };
    // Safety net: focus that still leaves the sheet (e.g. past a radio group) is pulled back in.
    const onFocus = (event: FocusEvent) => {
      if (panel.current && event.target instanceof Node && !panel.current.contains(event.target)) panel.current.focus();
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocus);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    panel.current?.focus();
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocus);
      document.body.style.overflow = overflow;
      // Back to the button that opened the sheet, if it is still there (never to the page body or into the sheet).
      const target = focusTarget.current?.() ?? opener;
      if (target?.isConnected && target !== document.body && !box?.contains(target)) target.focus();
    };
  }, [leave]);
  return (
    <div
      ref={backdrop}
      className={`sheet-backdrop sheet-${variant}`}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) leave();
      }}
    >
      <aside className={`sheet ${className ?? ''}`.trim()} id={id} role="dialog" aria-modal="true" aria-labelledby={titleId} ref={panel} tabIndex={-1}>
        <header className="sheet-head">
          <h2 id={titleId}>{title}</h2>
          <button type="button" className="round-button" aria-label="Close" onClick={leave}>
            <Icon name="Close" size={18} />
          </button>
        </header>
        <div className="sheet-body">{children}</div>
        {actions ? <footer className="sheet-actions">{actions}</footer> : null}
      </aside>
    </div>
  );
}

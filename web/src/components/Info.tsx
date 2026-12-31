// A small "i" after a label with the explanation behind it: the mouse over it or a tap shows it, so no page has to
// explain its numbers in the open. Anything the user has to act on stays on the page.
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

/** Room to the edge of the window and to the "i". */
const GAP = 8;

export function Info({ children, label = 'Explanation', face = 'i' }: { children: ReactNode; label?: string; /** What stands there instead of the "i". */ face?: ReactNode }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const tip = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (!open || !button.current || !tip.current) return;
    const at = button.current.getBoundingClientRect();
    const { width, height } = tip.current.getBoundingClientRect();
    const { clientWidth, clientHeight } = document.documentElement;
    const below = at.bottom + GAP;
    tip.current.style.left = `${Math.max(GAP, Math.min(at.left - GAP, clientWidth - width - GAP))}px`;
    tip.current.style.top = `${below + height > clientHeight ? Math.max(GAP, at.top - GAP - height) : below}px`;
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event.type === 'pointerdown' && button.current?.contains(event.target as Node)) return;
      if (event instanceof KeyboardEvent && event.key !== 'Escape') return;
      setOpen(false);
    };
    const events = ['pointerdown', 'scroll', 'keydown'];
    for (const name of events) window.addEventListener(name, close, true);
    return () => {
      for (const name of events) window.removeEventListener(name, close, true);
    };
  }, [open]);
  const isMouse = (event: { pointerType?: string }) => event.pointerType === 'mouse';
  return (
    <>
      <button
        ref={button}
        type="button"
        className={face === 'i' ? 'info' : 'info-face'}
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onPointerEnter={(event) => isMouse(event) && setOpen(true)}
        onPointerLeave={(event) => isMouse(event) && setOpen(false)}
        // The mouse has opened it already: a click with it must not close it again.
        onClick={(event) => setOpen(isMouse(event.nativeEvent as PointerEvent) || !open)}
      >
        {face}
      </button>
      {open
        ? createPortal(
            <span ref={tip} id={id} role="tooltip" className="info-tip">
              {children}
            </span>,
            document.querySelector('.app') ?? document.body,
          )
        : null}
    </>
  );
}

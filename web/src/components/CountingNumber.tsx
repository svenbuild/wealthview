// A number that counts from the value it showed to its new one, also into another currency. It is written straight into
// the page (no React render per frame). The first value shows at once, or counts up from `from`.
import { useLayoutEffect, useRef } from 'react';
import { animate, CHANGE_MS, motionOff, OPENING_MS } from './motion';

interface CountingNumberProps {
  value: number;
  /** Must be a stable function: a new one is a new way to write the number (currency, privacy mode). */
  text(value: number): string;
  className?: string;
  /** The value follows a finger on the chart: shown at once. */
  instant?: boolean;
  /** Where the first count starts (the opening of the app). */
  from?: number;
}

export function CountingNumber({ value, text, className, instant = false, from }: CountingNumberProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const shown = useRef(from ?? value);
  const first = useRef(from !== undefined);
  useLayoutEffect(() => {
    const element = ref.current!;
    const start = shown.current;
    const show = (next: number) => {
      shown.current = next;
      element.textContent = text(next);
    };
    // From a gain to a loss at once: on the way, the amount and its percent would pass zero at different moments.
    if (start === value || start * value < 0 || instant || motionOff()) {
      show(value);
      return;
    }
    show(start);
    const duration = first.current ? OPENING_MS : CHANGE_MS;
    first.current = false;
    return animate(duration, (share) => show(share === 1 ? value : start + (value - start) * share));
  }, [value, text, instant]);
  return (
    <span className={className} ref={ref}>
      {text(value)}
    </span>
  );
}

// Motion of the app in one place: how long things move, when they do not (the system asks for less motion, the page is
// in the background), and the small helpers the moving parts share. Nothing ever waits for a motion: the numbers and
// pages behind it are there from the start.

/** A number counts, a line takes its new shape. */
export const CHANGE_MS = 500;
/** The first chart after the app was opened draws itself. */
export const OPENING_MS = 900;
/** A sheet or a page dragged by a finger moves on by itself. */
export const SETTLE_MS = 240;

export function motionOff(): boolean {
  return document.hidden || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const easeOut = (share: number) => 1 - (1 - share) ** 3;

/** Calls `frame` with 0 to 1 (eased) over `ms`; returns a stop. `done` runs after the last frame, not after a stop. */
export function animate(ms: number, frame: (share: number) => void, done?: () => void): () => void {
  let start: number | null = null;
  let handle = requestAnimationFrame(function step(now) {
    start ??= now;
    const share = Math.min(1, (now - start) / ms);
    frame(easeOut(share));
    if (share < 1) handle = requestAnimationFrame(step);
    else done?.();
  });
  return () => cancelAnimationFrame(handle);
}

const played = new Set<string>();

/** True the first time since the app was opened: what moves on opening stays still on every later visit. */
export function firstTime(name: string): boolean {
  if (played.has(name)) return false;
  played.add(name);
  return !motionOff();
}

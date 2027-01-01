/** Real glass for a pane (refract.ts); its script is loaded only where the style is picked. Returns the way to take it off. */
export function throughGlass(pane: HTMLElement): () => void {
  let stop: (() => void) | null = null;
  let gone = false;
  void import('./refract').then(
    ({ refract }) => {
      if (!gone) stop = refract(pane);
    },
    // Without it the glass is blurred only.
    () => {},
  );
  return () => {
    gone = true;
    stop?.();
  };
}

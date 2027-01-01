// The sign of WealthView in the accent color (the same drawing as assets/logo.svg, the master of the app icons).
const SHAPE =
  'M0.6 6.0A4 4 0 0 1 4.1 0.0L93.8 0.0A4 4 0 0 1 97.3 2.0L166.9 126.0L246.9 8.4A4 4 0 0 1 253.6 8.5L416.3 263.5A4 4 0 0 1 412.9 269.7L328.6 269.7A4 4 0 0 1 325.2 267.8L249.3 145.2L161.5 269.5A6 6 0 0 1 151.4 269.0Z M266.5 6.2A4 4 0 0 1 269.9 0.0L355.2 0.0A4 4 0 0 1 358.6 1.9L435.5 130.4L508.0 2.0A4 4 0 0 1 511.4 0.0L590.6 0.0A4 4 0 0 1 594.1 6.0L442.3 265.2A6 6 0 0 1 432.1 265.4Z';

export function Mark({ className }: { className: string }) {
  return (
    <svg className={`logo-mark ${className}`} viewBox="0 0 595 271" aria-hidden="true">
      <path d={SHAPE} />
    </svg>
  );
}

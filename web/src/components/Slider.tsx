// An amount or a strength to slide: a bar with the browser's own range input on it.
import './slider.css';

/** Each stop is as far from the next one, so small amounts are as easy to hit as large ones. A typed amount stays as it is until the thumb moves. */
export function Slider({ label, stops, value, unit = ' CHF', onChange }: { label: string; stops: number[]; value: number; unit?: string; onChange(amount: number): void }) {
  const last = stops.length - 1;
  const at = stops.reduce((best, stop, index) => (Math.abs(stop - value) < Math.abs(stops[best]! - value) ? index : best), 0);
  return (
    <div className="slider">
      <i style={{ width: `${(at / last) * 100}%` }} />
      <input type="range" min={0} max={last} step={1} value={at} aria-label={`Slide: ${label}`} aria-valuetext={`${value}${unit}`} onChange={(event) => onChange(stops[Number(event.target.value)]!)} />
    </div>
  );
}

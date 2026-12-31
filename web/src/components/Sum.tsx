// A sum anybody can check: what adds up to the big number above it, line by line.
import type { DisplayCurrency } from '@wealthview/shared';
import type { ReactNode } from 'react';
import { Info } from './Info';
import { Value } from './Value';

export interface SumLine {
  label: string;
  /** As it stands in the sum: `minus` says that it is taken off. */
  value: number;
  minus?: boolean;
  info?: ReactNode;
  /** Small, under the label. */
  sub?: ReactNode;
  /** After its number, where the page does not say it otherwise. */
  unit?: ReactNode;
  /** Its color in the bar over the sum. */
  color?: string;
}

/** `total`: what it adds up to, as the last line. */
export function Sum({ lines, currency, total }: { lines: SumLine[]; currency: DisplayCurrency; total?: SumLine }) {
  return (
    <dl className="sum">
      {(total ? [...lines, total] : lines).map(({ label, value, minus = false, info, sub, unit, color }, index) => (
        <div key={label} className={index === lines.length ? 'sum-total' : undefined}>
          <dt>
            <span aria-hidden="true">{index === lines.length ? '=' : minus ? '-' : index > 0 ? '+' : ''}</span>
            {minus ? <span className="visually-hidden">less </span> : null}
            {color ? <i style={{ background: color }} /> : null}
            {label}
            {info ? <Info>{info}</Info> : null}
            {sub ? <small>{sub}</small> : null}
          </dt>
          <dd>
            <Value value={value} format="money" currency={currency} />
            {unit}
          </dd>
        </div>
      ))}
    </dl>
  );
}

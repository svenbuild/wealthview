// A native select drawn like the other fields: same height, border and corners, with a chevron. The open list is the
// browser's too, drawn in the app's look where it can be (styles/controls.css): keyboard and screen readers just work.
import type { KeyboardEvent, SelectHTMLAttributes } from 'react';
import { Icon } from './icons';

interface SelectProps extends SelectHTMLAttributes<HTMLSelectElement> {
  /** As wide as its content (sort and asset pickers in a card head) instead of the full row. */
  inline?: boolean;
}

/** Escape closes the open list only, not the sheet it is in. */
const keepSheet = (event: KeyboardEvent<HTMLSelectElement>) => {
  if (event.key === 'Escape' && CSS.supports?.('selector(:open)') && event.currentTarget.matches(':open')) event.stopPropagation();
};

export function Select({ inline = false, children, ...props }: SelectProps) {
  return (
    <span className={inline ? 'select inline' : 'select'}>
      <select onKeyDown={keepSheet} {...props}>
        {children}
      </select>
      <Icon name="Chevron" size={16} />
    </span>
  );
}

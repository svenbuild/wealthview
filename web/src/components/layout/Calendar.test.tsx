import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { Calendar, DayField, RangeSheet, readDay } from './Calendar';
import { Sheet } from './Sheet';

const day = (name: string) => screen.getByRole<HTMLButtonElement>('button', { name });
const sheet = (from = '2026-03-01', to = '2026-12-31') => {
  const onApply = vi.fn();
  render(<RangeSheet from={from} to={to} min="2024-05-10" max="2026-12-31" onApply={onApply} onClose={() => {}} returnFocus={() => null} />);
  return onApply;
};

describe('calendar', () => {
  it('reads days the way they are typed', () => {
    expect(['31.12.2026', '31/12/26', '31122026', '5 3', '2026-02-28', '30.2.2026', 'soon', ''].map((text) => readDay(text, '2025-01-01'))).toEqual(['2026-12-31', '2026-12-31', '2026-12-31', '2025-03-05', '2026-02-28', null, null, null]);
  });

  it('takes two taps in any order as a range, and says that the second is missing', () => {
    const onApply = sheet();
    fireEvent.click(day('20 Dec 2026'));
    expect(screen.getByRole('button', { name: 'Pick the last day' })).toHaveProperty('disabled', true);
    fireEvent.click(day('5 Dec 2026'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith('2026-12-05', '2026-12-20');
  });

  it('takes typed days one after the other, without mixing them with the days before', () => {
    const onApply = sheet('2026-05-01', '2026-05-31');
    const type = (name: string, value: string) => {
      const field = screen.getByRole('textbox', { name });
      fireEvent.change(field, { target: { value } });
      fireEvent.blur(field);
    };
    type('From', '1.6.2026');
    expect(screen.getByRole('button', { name: 'Pick the last day' })).toHaveProperty('disabled', true);
    type('To', '31.6.2026');
    // No day: it stays there, marked, and nothing can be applied.
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'To' }).value).toBe('31.6.2026');
    expect(screen.getByRole('textbox', { name: 'To' }).getAttribute('aria-invalid')).toBe('true');
    type('To', '30062026');
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith('2026-06-01', '2026-06-30');
  });

  it('moves only the end whose field was touched', () => {
    const onApply = sheet();
    fireEvent.focus(screen.getByRole('textbox', { name: 'To' }));
    fireEvent.click(day('12 Dec 2026'));
    fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
    expect(onApply).toHaveBeenCalledWith('2026-03-01', '2026-12-12');
  });

  it('starts within the data when the days on screen come from another view', () => {
    sheet('2020-01-01', '2024-06-30');
    expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'From' }).value).toBe('10.05.2024');
  });

  it('takes a whole year and the last month with one tap, never beyond the data', () => {
    const onApply = sheet();
    const quick = (name: string) => {
      fireEvent.click(screen.getByRole('group', { name: 'Quick ranges' }).querySelector(`button:nth-child(${['Last month', '2026', '2025', '2024'].indexOf(name) + 1})`)!);
      fireEvent.click(screen.getByRole('button', { name: 'Apply' }));
      return onApply.mock.lastCall;
    };
    expect(quick('2025')).toEqual(['2025-01-01', '2025-12-31']);
    expect(quick('2024')).toEqual(['2024-05-10', '2024-12-31']);
    expect(quick('Last month')).toEqual(['2026-11-01', '2026-11-30']);
  });

  it('starts weeks on Monday, blocks days outside of the data and moves by keys', () => {
    const onPick = vi.fn();
    render(<Calendar from="2026-12-10" to="2026-12-10" min="2026-11-05" max="2026-12-15" onPick={onPick} />);
    // 1 December 2026 is a Tuesday.
    expect(day('1 Dec 2026').style.gridColumnStart).toBe('2');
    expect(day('16 Dec 2026').disabled).toBe(true);
    expect(screen.getByRole('button', { name: 'Month after' })).toHaveProperty('disabled', true);
    fireEvent.keyDown(day('10 Dec 2026'), { key: 'ArrowDown' });
    expect(document.activeElement).toBe(day('15 Dec 2026'));
    fireEvent.keyDown(day('15 Dec 2026'), { key: 'PageUp' });
    expect(document.activeElement).toBe(day('15 Nov 2026'));
    expect(day('4 Nov 2026').disabled).toBe(true);
  });

  it('closes alone with Escape when it belongs to a form, and refuses a day that is not possible', () => {
    const onClose = vi.fn();
    const onChange = vi.fn();
    render(
      <Sheet title="Entry" onClose={onClose}>
        <DayField id="day" label="Date" value="2026-12-10" min="2026-01-01" max="2026-12-31" onChange={onChange} />
      </Sheet>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Pick Date' }));
    fireEvent.keyDown(day('10 Dec 2026'), { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: 'Date' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Entry' })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
    const field = document.querySelector<HTMLInputElement>('#day')!;
    fireEvent.change(field, { target: { value: '1.2.2027' } });
    fireEvent.blur(field);
    expect(onChange).toHaveBeenLastCalledWith('');
    expect(field.value).toBe('1.2.2027');
  });
});

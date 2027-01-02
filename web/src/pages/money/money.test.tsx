import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { MoneyResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { wholeMonth } from './index';
import { callsOf, renderApp, stubApi } from '../../components/testing';

const month = (name: string, income: number, out: number, changes: Partial<MoneyResponse['monthly'][number]> = {}) => ({ month: name, in: income, out, invested: 0, returned: 0, interest: 0, fees: 0, ...changes });
const months = Array.from({ length: 14 }, (_, index) => `${index < 11 ? 2025 : 2026}-${String(index < 11 ? index + 2 : index - 10).padStart(2, '0')}`);
const data: MoneyResponse = {
  ...mockResponse('money'),
  monthly: months.map((name, index) => (index === 13 ? month(name, 2000, 1500, { invested: 300, fees: 5 }) : index === 12 ? month(name, 1000, 1200, { interest: 3, returned: 400, invested: 100 }) : month(name, 100, 50))),
  spending: [{ month: '2026-03', category: 'food', value: 900 }, { month: '2026-03', category: 'transport', value: 600 }, { month: '2026-02', category: 'food', value: 1200 }],
};
const answer = () => stubApi((call) => (call.name === 'money' ? data : undefined));
const lines = (container: HTMLElement) => [...container.querySelectorAll('.sum > div')].map((line) => [line.querySelector('dt')!.textContent!.replace(/^-less |^\+/, ''), line.querySelector('dd')!.textContent]);
const left = (container: HTMLElement) => container.querySelector('.hero-value .num')!.textContent;

describe('money page', () => {
  it('starts with this month: what is left over, and the sum that leads to it', async () => {
    answer();
    const { container } = await renderApp('/money');
    expect(left(container)).toBe('+195.00');
    expect(lines(container)).toEqual([['In', "2'000.00"], ['Spent', "1'500.00"], ['Invested', '300.00'], ['Bank fees', '5.00']]);
    // What was invested went out like the rest, and leads to its bookings.
    const invested = screen.getByRole('link', { name: 'Invested' });
    expect(invested.getAttribute('href')).toBe('/transactions?category=invested&from=2026-03-01&to=2026-03-31');
    expect(invested.closest('.bar-item')!.textContent).toContain('16.7%');
  });

  it('shows another month after a tap on its bar, with the arrows too, a year at a time', async () => {
    answer();
    const { container } = await renderApp('/money');
    const bars = () => [...container.querySelectorAll<HTMLElement>('.month-bars button')];
    await waitFor(() => expect(bars()).toHaveLength(12));
    fireEvent.click(bars().at(-2)!);
    await waitFor(() => expect(left(container)).toBe('+103.00'));
    expect(lines(container)).toEqual([['In', "1'000.00"], ['From investments', '400.00'], ['Interest', '3.00'], ['Spent', "1'200.00"], ['Invested', '100.00']]);
    expect(bars().at(-2)!.getAttribute('aria-pressed')).toBe('true');
    for (let step = 0; step < 12; step++) fireEvent.click(screen.getByRole('button', { name: 'Previous month' }));
    await waitFor(() => expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Previous month' }).disabled).toBe(true));
    expect(bars().some((bar) => bar.getAttribute('aria-pressed') === 'true')).toBe(true);
  });

  it('shows every month with numbers that add up to what stands as left over', async () => {
    answer();
    const { container } = await renderApp('/money');
    const whole = (text: string) => Number(text.replace(/[^-\d]/g, ''));
    const bars = [...container.querySelectorAll<HTMLElement>('.month-bars button')];
    for (const bar of bars) {
      const [income, out, total] = [...bar.querySelectorAll('.num')].map((number) => whole(number.textContent!)) as [number, number, number];
      expect(income - out).toBe(total);
    }
    expect(bars.at(-1)!.querySelector('b')!.textContent).toBe('+195');
    expect(left(container)).toBe('+195.00');
    expect(bars.at(-2)!.getAttribute('aria-label')).toBe("Feb 2026: in 1'403, out 1'300, left 103");
    // Rappen: the three still add up.
    expect(wholeMonth({ in: 10.4, out: 4.6, invested: 0, returned: 0, interest: 0.3, fees: 0.3 })).toEqual({ in: 11, out: 5, left: 6 });
  });

  it('leads from a category to its bookings of that month', async () => {
    answer();
    await renderApp('/money?month=2026-02');
    expect(screen.getByRole('link', { name: 'Food and drink' }).getAttribute('href')).toBe('/transactions?category=food&from=2026-02-01&to=2026-02-28');
  });

  it('shows those bookings also when another view was picked before', async () => {
    const calls = stubApi((call) => (call.name === 'money' ? data : undefined));
    const { container } = await renderApp('/');
    const nav = (name: string) => fireEvent.click(screen.getAllByRole('link', { name })[0]!);
    const pressed = () => container.querySelector('.views [aria-pressed="true"]')?.textContent;
    fireEvent.click(screen.getByRole('button', { name: 'Crypto' }));
    await waitFor(() => expect(pressed()).toBe('Crypto'));
    nav('Transactions');
    await waitFor(() => expect(callsOf(calls, 'operations').at(-1)?.query.get('group')).toBe('crypto'));
    nav('Money');
    const before = callsOf(calls, 'operations').length;
    fireEvent.click(await screen.findByRole('link', { name: 'Food and drink' }));
    await waitFor(() => expect(callsOf(calls, 'operations').length).toBeGreaterThan(before));
    const asked = callsOf(calls, 'operations').slice(before).map((call) => [call.query.get('category'), call.query.get('group')]);
    expect(asked).toEqual(asked.map(() => ['food', null]));
    expect(pressed()).toBe('All');
    // Picked there by hand, the filter that empties the list stays in sight.
    fireEvent.click(screen.getByRole('button', { name: 'Crypto' }));
    await waitFor(() => expect(callsOf(calls, 'operations').at(-1)!.query.get('group')).toBe('crypto'));
    expect(await screen.findByRole('combobox', { name: 'Spent on' })).toBeTruthy();
  });

  it('asks what the shops are the app does not know: a category, or words', async () => {
    const shops = [{ entryId: 'a', name: 'Praxis Neu', day: '2026-03-02', amount: 85, text: null }, { entryId: 'b', name: 'Laden Xy', day: '2026-03-01', amount: 40, text: 'Geschenk' }];
    const calls = stubApi((call) => (call.name === 'money' ? data : call.name === 'unknownShops' ? { shops, categories: data.categories, words: true } : call.name === 'answerShop' ? { name: 'Praxis Neu', category: { id: 'own1', name: 'Health', own: true } } : undefined));
    await renderApp('/money?shop=b');
    const sheet = within(await screen.findByRole('dialog', { name: 'What kind of shops are these?' }));
    expect(sheet.getAllByRole('listitem').map((item) => item.querySelector('b')!.textContent)).toEqual(['Laden Xy', 'Praxis Neu']);
    fireEvent.change(sheet.getByRole('textbox', { name: 'Description of Praxis Neu' }), { target: { value: 'Zahnarzt' } });
    fireEvent.submit(sheet.getByRole('textbox', { name: 'Description of Praxis Neu' }).closest('form')!);
    expect((await sheet.findByRole('status')).textContent).toBe('Praxis Neu: Health');
    fireEvent.change(sheet.getByRole('combobox', { name: 'Category of Laden Xy' }), { target: { value: 'shopping' } });
    await waitFor(() => expect(callsOf(calls, 'answerShop').map((call) => call.body)).toEqual([{ text: 'Zahnarzt' }, { category: 'shopping' }]));
    fireEvent.click(sheet.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByText('2 shops to sort'));
    expect(await screen.findByRole('dialog', { name: 'What kind of shops are these?' })).toBeTruthy();
  });

  it('has no place for words without an AI', async () => {
    const shops = [{ entryId: 'a', name: 'Praxis Neu', day: '2026-03-02', amount: 85, text: null }];
    stubApi((call) => (call.name === 'money' ? data : call.name === 'unknownShops' ? { shops, categories: data.categories, words: false } : undefined));
    await renderApp('/money?shop=a');
    const sheet = within(await screen.findByRole('dialog', { name: 'What kind of shops are these?' }));
    expect(sheet.getByRole('combobox', { name: 'Category of Praxis Neu' })).toBeTruthy();
    expect(sheet.queryByRole('textbox')).toBeNull();
  });

  it('adds, renames and deletes categories', async () => {
    const calls = stubApi((call) => (call.name === 'money' ? { ...data, categories: [...data.categories, { id: 'own1', name: 'Pets', own: true }] } : /ategor/.test(call.name) ? { categories: data.categories, id: 'x' } : undefined));
    await renderApp('/money');
    fireEvent.click(screen.getByRole('button', { name: 'Categories' }));
    const sheet = within(screen.getByRole('dialog'));
    fireEvent.change(sheet.getByLabelText('New category'), { target: { value: 'Holidays' } });
    fireEvent.click(sheet.getByRole('button', { name: 'Add' }));
    await waitFor(() => expect(callsOf(calls, 'addCategory').map((call) => call.body)).toEqual([{ name: 'Holidays' }]));
    const food = sheet.getByLabelText('Name of Food and drink');
    fireEvent.change(food, { target: { value: 'Eating' } });
    fireEvent.blur(food);
    await waitFor(() => expect(callsOf(calls, 'renameCategory').map((call) => [call.path, call.body])).toEqual([['/api/categories/food', { name: 'Eating' }]]));
    // Only an own one can go.
    expect(sheet.queryByRole('button', { name: 'Delete Food and drink' })).toBeNull();
    fireEvent.click(sheet.getByRole('button', { name: 'Delete Pets' }));
    await waitFor(() => expect(callsOf(calls, 'deleteCategory').map((call) => call.path)).toEqual(['/api/categories/own1']));
  });
});

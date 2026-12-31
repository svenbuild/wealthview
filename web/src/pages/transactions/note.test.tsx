import { fireEvent, screen, waitFor } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { OperationsResponse } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { setAmountsHidden } from '../../components/privacy';
import { renderApp, stubApi, type ApiCall } from '../../components/testing';
import { describe as describeOperation } from './operation';

const listed = mockResponse('operations');
const first = listed.operations[0]!;
const main = describeOperation(first, 'CHF').main;
const withNote = (note: string | null): OperationsResponse => ({ ...listed, operations: [{ ...first, rows: first.rows.map((row) => ({ ...row, userNote: note })) }, ...listed.operations.slice(1)] });

async function openSheet(answer: () => unknown = () => ({ ok: true })) {
  let note: string | null = null;
  const calls: ApiCall[] = stubApi((call) => {
    if (call.name === 'operations') return withNote(note);
    if (call.name !== 'setNote') return undefined;
    const result = answer();
    if (!(result instanceof Response)) note = (call.body as { note: string }).note || null;
    return result;
  });
  await renderApp(`/transactions?entry=${encodeURIComponent(main.entryId)}`);
  const field = await screen.findByLabelText<HTMLInputElement>('Note');
  const saves = () => calls.filter((call) => call.name === 'setNote');
  return {
    field,
    previous: () => saves().map((call) => (call.body as { previous: string }).previous),
    sent: () => saves().map((call) => [call.path, (call.body as { note: string }).note]),
    type: (value: string) => fireEvent.change(field, { target: { value } }),
  };
}
const path = `/api/entries/${encodeURIComponent(main.entryId)}/note`;

describe('the note of a booking', () => {
  it('sends the last confirmed note and keeps the draft when another device changed it', async () => {
    const { field, type, previous } = await openSheet(() => Response.json({ error: 'conflict', message: 'Changed elsewhere' }, { status: 409 }));
    type('My draft');
    fireEvent.blur(field);
    await screen.findByText('Changed elsewhere');
    expect(field.value).toBe('My draft');
    expect(previous()).toEqual(['']);
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('does not report an unsent edit as saved when a slow save finishes', async () => {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    const { field, type, sent } = await openSheet(() => slow);
    type('First');
    fireEvent.blur(field);
    await waitFor(() => expect(sent()).toHaveLength(1));
    type('Second');
    finish();
    await screen.findByText(/^First ·/);
    expect(field.value).toBe('Second');
    expect(screen.queryByText('Saved')).toBeNull();
  });

  it('is saved on leaving the field, stands in the list and the sheet stays open', async () => {
    const { field, sent, type, previous } = await openSheet();
    expect(field.placeholder).toBe('What was it?');
    fireEvent.blur(field);
    expect(sent()).toEqual([]);
    type(' For  Anna ');
    fireEvent.blur(field);
    await screen.findByText('Saved');
    expect(sent()).toEqual([[path, 'For Anna']]);
    expect((await screen.findByText(/^For Anna ·/)).className).toBe('user-note');
    expect(screen.getByRole('dialog')).toBeTruthy();
    // Emptied, it is gone.
    type('');
    fireEvent.blur(field);
    await waitFor(() => expect(sent()).toHaveLength(2));
    expect(sent()[1]).toEqual([path, '']);
    expect(previous()).toEqual(['', 'For Anna']);
    await waitFor(() => expect(screen.queryByText(/^For Anna ·/)).toBeNull());
  });

  it('is saved when the sheet is closed while typing, and is no amount that is hidden', async () => {
    setAmountsHidden(true);
    const { sent, type } = await openSheet();
    type('Rent of May');
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(sent()).toEqual([[path, 'Rent of May']]));
    expect((await screen.findByText(/^Rent of May ·/)).textContent).toContain('Rent of May');
    setAmountsHidden(false);
  });

  it('says when it was not saved, and tries again', async () => {
    let works = false;
    const { field, sent, type } = await openSheet(() => (works ? { ok: true } : Response.json({ error: 'x', message: 'No room' }, { status: 500 })));
    type('Shoes');
    fireEvent.blur(field);
    expect(await screen.findByText('No room')).toBeTruthy();
    works = true;
    fireEvent.blur(field);
    await screen.findByText('Saved');
    expect(sent()).toHaveLength(2);
  });
});

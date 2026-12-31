import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AiSettings } from '@wealthview/shared';
import { mockResponse } from '../../api/mock/index';
import { callsOf, renderApp, stubApi, type ApiCall } from '../../components/testing';

const OFF: AiSettings = { state: 'off', provider: null, url: null, model: null, hasKey: false, problem: null };
const ON: AiSettings = { state: 'on', provider: 'openai', url: null, model: 'gpt-6-luna', hasKey: true, problem: null };
const settings = mockResponse('settings');
const group = () => within(screen.getByRole('heading', { name: 'AI' }).closest('section')!);
async function opened(ai: AiSettings, answer: (call: ApiCall) => unknown = () => undefined) {
  const calls = stubApi((call) => (call.name === 'settings' ? { ...settings, ai, about: { ...settings.about, demo: false } } : answer(call)));
  await renderApp('/settings');
  return calls;
}
const pick = (value: string) => fireEvent.change(group().getByRole('combobox', { name: 'AI' }), { target: { value } });

describe('the AI in the settings', () => {
  it('is off, and goes on only with a key that works', async () => {
    let works = false;
    const calls = await opened(OFF, (call) => (call.name !== 'updateAi' ? undefined : works ? ON : Response.json({ error: 'bad_request', message: 'The AI does not accept the key' }, { status: 400 })));
    expect(group().queryByLabelText('Key')).toBeNull();
    pick('openai');
    expect((group().getByLabelText('Model') as HTMLInputElement).value).toBe('gpt-6-luna');
    const button = () => group().getByRole('button', { name: 'Test and switch on' }) as HTMLButtonElement;
    expect(button().disabled).toBe(true);
    fireEvent.change(group().getByLabelText('Key'), { target: { value: 'sk-invented' } });
    fireEvent.click(button());
    expect(await group().findByText('The AI does not accept the key')).toBeTruthy();
    works = true;
    fireEvent.click(button());
    expect(await group().findByText('On')).toBeTruthy();
    expect(callsOf(calls, 'updateAi').at(-1)!.body).toEqual({ provider: 'openai', model: 'gpt-6-luna', key: 'sk-invented' });
    expect((group().getByLabelText('Key') as HTMLInputElement).value).toBe('');
    expect(group().getByRole('button', { name: 'Test' })).toBeTruthy();
  });

  it('asks an own address for no key, says what is wrong, and goes off with one pick', async () => {
    const calls = await opened({ ...ON, problem: 'The credit at the AI is used up' }, (call) => (call.name === 'removeAi' ? OFF : undefined));
    expect(group().getByText('The credit at the AI is used up')).toBeTruthy();
    pick('own');
    expect(group().getByLabelText('Key, if it needs one')).toBeTruthy();
    fireEvent.change(group().getByLabelText('Address'), { target: { value: 'https://ai.example.org/v1' } });
    fireEvent.change(group().getByLabelText('Model'), { target: { value: 'local' } });
    expect((group().getByRole('button', { name: 'Test and switch on' }) as HTMLButtonElement).disabled).toBe(false);
    pick('');
    await waitFor(() => expect(callsOf(calls, 'removeAi')).toHaveLength(1));
    expect(group().queryByLabelText('Model')).toBeNull();
  });

  it('stays on, and says so, when switching it off fails', async () => {
    await opened(ON, (call) => (call.name === 'removeAi' ? Response.json({ error: 'x', message: 'Try again' }, { status: 500 }) : undefined));
    pick('');
    expect(await group().findByText('Try again')).toBeTruthy();
    expect((group().getByRole('combobox', { name: 'AI' }) as HTMLSelectElement).value).toBe('openai');
  });

  it('has nothing to fill in when the server has one', async () => {
    await opened({ ...OFF, state: 'server' });
    expect(group().getByText('Set up on this server')).toBeTruthy();
    expect(group().queryByRole('combobox')).toBeNull();
  });
});

// The AI the user sets up: what is asked, what is believed, and where nothing may go. No real provider is called.
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import type { AiSettings } from '@wealthview/shared';
import { loadConfig } from '../config';
import { generateMasterKey } from '../secrets/index';
import { createTestServer } from '../testServer';
import { aiOf, type AiQuestion } from './index';
import { askJson, type JsonAnswer, type JsonQuestion } from './request';

const KEY = 'sk-invented-0123456789';
const QUESTION: AiQuestion = { geschaeft: 'Praxis Neu', text: 'Zahnarzt', kategorien: [{ id: 'food', name: 'Food and drink' }] };
const openAi = (said: object | string): JsonAnswer => ({ status: 200, body: { choices: [{ message: { content: typeof said === 'string' ? said : JSON.stringify(said) } }] } });
const anthropic = (said: object): JsonAnswer => ({ status: 200, body: { content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify(said) }] } });
const FOOD = { category: 'food', name: '', every: 'no' };

async function wealthview(reply: (url: string, question: JsonQuestion) => JsonAnswer) {
  const asked: { url: string; headers: Record<string, string>; body: Record<string, unknown>; allowPrivate: boolean }[] = [];
  const masterKey = generateMasterKey();
  const config = { ...loadConfig({ WV_DATA_DIR: '/nowhere' }), aiRequest: async (url: string, question: JsonQuestion) => (asked.push({ url, headers: question.headers, body: question.body as Record<string, unknown>, allowPrivate: question.allowPrivate }), reply(url, question)) };
  const { app, db, inject } = await createTestServer({ config, masterKey });
  const send = async (method: 'PUT' | 'POST' | 'DELETE', path = '', payload: object = {}) => {
    const answer = await inject({ method, url: `/api/settings/ai${path}`, payload });
    return { status: answer.statusCode, text: answer.body, ...(answer.json() as AiSettings & { message?: string }) };
  };
  const setting = async () => ((await inject({ url: '/api/settings' })).json() as { ai: AiSettings }).ai;
  const words = async () => ((await inject({ url: '/api/categories' })).json() as { words: boolean }).words;
  return { app, db, inject, asked, send, setting, words, ai: () => aiOf({ db, config, masterKey })! };
}

describe('the AI of the settings', () => {
  it('is off at first, is tried before it is on, and its key is never told or stored readable', async () => {
    const { app, db, inject, asked, send, setting, words } = await wealthview(() => openAi(FOOD));
    expect(await setting()).toEqual({ state: 'off', provider: null, url: null, model: null, hasKey: false, problem: null });
    expect(await words()).toBe(false);
    expect((await send('PUT', '', { provider: 'openai', model: 'gpt-6-luna' })).message).toBe('Enter the key');
    const on = await send('PUT', '', { provider: 'openai', model: 'gpt-6-luna', key: KEY });
    expect(on).toMatchObject({ status: 200, state: 'on', provider: 'openai', model: 'gpt-6-luna', hasKey: true, problem: null });
    expect(asked).toMatchObject([{ url: 'https://api.openai.com/v1/chat/completions', headers: { authorization: `Bearer ${KEY}` }, allowPrivate: false }]);
    expect(await words()).toBe(true);
    expect(on.text + (await inject({ url: '/api/settings' })).body + JSON.stringify(db.prepare('SELECT * FROM setting').all())).not.toContain(KEY);
    // The same key with another model, and tested again; for another provider it is not used.
    expect((await send('PUT', '', { provider: 'openai', model: 'other' })).model).toBe('other');
    expect((await send('POST', '/test')).status).toBe(200);
    expect((await send('PUT', '', { provider: 'anthropic', model: 'claude-haiku-5-5' })).message).toBe('Enter the key');
    expect((await send('PUT', '', { provider: 'own', url: 'https://ai.example.org/v1/', model: 'local' })).status).toBe(200);
    expect(asked.at(-1)).toMatchObject({ url: 'https://ai.example.org/v1/chat/completions', headers: {} });
    expect(await send('DELETE')).toMatchObject({ state: 'off', hasKey: false });
    expect(await words()).toBe(false);
    expect(db.prepare("SELECT count(*) AS n FROM setting WHERE key LIKE 'ai%'").get()).toEqual({ n: 0 });
    await app.close();
  });

  it('asks Anthropic in its own way', async () => {
    const { app, asked, send, ai } = await wealthview(() => anthropic({ category: 'new', name: 'Health', every: 'year' }));
    await send('PUT', '', { provider: 'anthropic', model: 'claude-haiku-5-5', key: KEY });
    expect(asked[0]).toMatchObject({ url: 'https://api.anthropic.com/v1/messages', headers: { 'x-api-key': KEY, 'anthropic-version': '2026-10-21' }, body: { model: 'claude-haiku-5-5', output_config: { format: { type: 'json_schema' } } } });
    expect(await ai().ask(QUESTION)).toEqual({ kategorie: 'neu', name: 'Health', abo: 'jahr' });
    await app.close();
  });

  it('sends the shop, the words and the categories, and nothing else', async () => {
    const { app, asked, send, ai } = await wealthview(() => openAi(FOOD));
    await send('PUT', '', { provider: 'openai', model: 'm', key: KEY });
    await ai().ask({ ...QUESTION, amount: 85, day: '2026-12-31' } as AiQuestion);
    const { messages, ...rest } = asked.at(-1)!.body as { messages: { role: string; content: string }[] };
    expect(JSON.parse(messages[1]!.content)).toEqual({ shop: 'Praxis Neu', words: 'Zahnarzt', categories: [{ id: 'food', name: 'Food and drink' }] });
    expect(JSON.stringify([messages[0], rest])).not.toMatch(/Praxis|Zahnarzt|85|2026-12/);
    await app.close();
  });

  it.each([
    [{ status: 401, body: { error: { message: `bad ${KEY}` } } }, 'The AI rejected the key'],
    [{ status: 402, body: { error: { type: 'billing_error' } } }, 'Your AI provider credit is used up'],
    [{ status: 429, body: { error: { type: 'insufficient_quota', code: 'credit_balance_exhausted' } } }, 'Your AI provider credit is used up'],
    [{ status: 429, body: { error: { code: 'rate_limit_exceeded' } } }, 'The AI is busy. Try again later'],
    [{ status: 404, body: { error: { code: 'model_not_found' } } }, 'The AI doesn\'t know the model m, or the address is wrong'],
    [{ status: 200, body: null }, 'The AI\'s answer could not be used'],
    [openAi({ category: 'banana', name: '', every: 'no' }), 'This model doesn\'t respond in the expected format. Pick another one'],
  ])('says in plain words what is wrong, and stores nothing then: %j', async (answer, message) => {
    const { app, send, setting } = await wealthview(() => answer);
    const refused = await send('PUT', '', { provider: 'openai', model: 'm', key: KEY });
    expect(refused).toMatchObject({ status: 400, message });
    expect(refused.text).not.toContain(KEY);
    expect((await setting()).state).toBe('off');
    await app.close();
  });

  it('remembers what the user has to mend until it works again', async () => {
    let answer = openAi(FOOD);
    const { app, send, setting, ai } = await wealthview(() => answer);
    await send('PUT', '', { provider: 'openai', model: 'm', key: KEY });
    answer = { status: 402, body: null };
    await expect(ai().ask(QUESTION)).rejects.toMatchObject({ isForUser: true });
    expect((await setting()).problem).toBe('Your AI provider credit is used up');
    // Busy is nothing to mend.
    answer = openAi(FOOD);
    await ai().ask(QUESTION);
    expect((await setting()).problem).toBeNull();
    answer = { status: 503, body: null };
    await expect(ai().ask(QUESTION)).rejects.toMatchObject({ isForUser: false });
    expect((await setting()).problem).toBeNull();
    await app.close();
  });

  it('understands a local model that knows no schema and thinks aloud', async () => {
    const { app, asked, send, ai } = await wealthview((_url, { body }) => ('response_format' in body ? { status: 400, body: null } : openAi('<think>{maybe}</think>\n```json\n{"category": "food", "name": "", "every": "month"}\n```')));
    expect((await send('PUT', '', { provider: 'own', url: 'https://ai.example.org/v1/chat/completions', model: 'local' })).status).toBe(200);
    expect(asked).toHaveLength(2);
    expect(await ai().ask(QUESTION)).toEqual({ kategorie: 'food', name: '', abo: 'monat' });
    await app.close();
  });

  it('is not held up by an answer made of brackets, and asks at once again when it is mended', async () => {
    let answer = openAi(FOOD);
    const { app, db, send, ai } = await wealthview(() => answer);
    await send('PUT', '', { provider: 'openai', model: 'm', key: KEY });
    answer = openAi('{}'.repeat(125_000) + '{');
    const began = performance.now();
    await expect(ai().ask(QUESTION)).rejects.toThrow('answer could not be used');
    expect(performance.now() - began).toBeLessThan(200);
    answer = openAi(FOOD);
    db.prepare("INSERT INTO shop_answer (party, name, text, tried_at) VALUES ('p', 'Praxis', 'Zahnarzt', '2026-12-31T00:00:00.000Z')").run();
    await send('POST', '/test');
    expect(db.prepare('SELECT tried_at FROM shop_answer').get()).toEqual({ tried_at: null });
    await app.close();
  });

  it('is the one of the server when the operator has set one up', async () => {
    const config = { ...loadConfig({ WV_DATA_DIR: '/nowhere', WV_AI_SOCKET: '/nowhere/ki.sock' }) };
    const { app, inject } = await createTestServer({ config, masterKey: generateMasterKey() });
    expect(((await inject({ url: '/api/settings' })).json() as { ai: AiSettings }).ai).toMatchObject({ state: 'server', provider: null, hasKey: false });
    expect(((await inject({ url: '/api/categories' })).json() as { words: boolean }).words).toBe(true);
    expect((await inject({ method: 'PUT', url: '/api/settings/ai', payload: { provider: 'openai', model: 'm', key: KEY } })).statusCode).toBe(400);
    await app.close();
  });
});

describe('the address of an own AI', () => {
  let server: Server | null = null;
  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));
  const ask = (url: string, allowPrivate: boolean, timeoutMs = 2000) => askJson(url, { headers: { authorization: `Bearer ${KEY}` }, body: { a: 1 }, allowPrivate, timeoutMs });

  it('never leads into the own network, unless the operator allows it', async () => {
    let calls = 0;
    server = createServer((request, response) => {
      calls++;
      if (request.url === '/moved') return response.writeHead(302, { location: '/v1' }).end();
      if (request.url === '/huge') return response.end('x'.repeat(300_000));
      if (request.url === '/silent') return;
      if (request.url === '/switch') return request.socket.end('HTTP/1.1 101 Switching Protocols\r\nConnection: upgrade\r\nUpgrade: x\r\n\r\n');
      response.end(JSON.stringify({ got: request.headers.authorization }));
    });
    await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    for (const url of [`https://127.0.0.1:${port}/v1`, `https://localhost:${port}/v1`, `https://[::1]:${port}/v1`, 'https://169.254.169.254/v1', 'https://192.168.1.1/v1']) await expect(ask(url, false)).rejects.toThrow('is not on the internet');
    await expect(ask(`http://127.0.0.1:${port}/v1`, false)).rejects.toThrow('must start with https');
    expect(calls).toBe(0);
    expect(await ask(`http://127.0.0.1:${port}/v1`, true)).toEqual({ status: 200, body: { got: `Bearer ${KEY}` } });
    // A redirect is not followed, and nothing keeps it waiting or fills the memory.
    expect((await ask(`http://127.0.0.1:${port}/moved`, true)).status).toBe(302);
    await expect(ask(`http://127.0.0.1:${port}/huge`, true)).rejects.toThrow('is not responding');
    await expect(ask(`http://127.0.0.1:${port}/silent`, true, 200)).rejects.toThrow('is not responding');
    await expect(ask(`http://127.0.0.1:${port}/switch`, true, 1500)).rejects.toThrow('is not responding');
    server.closeAllConnections();
  });
});

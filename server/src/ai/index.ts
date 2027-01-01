// The AI that makes a category of the words the user writes about a shop (plan/shops.ts). None by default. Either the operator
// has one on this server (WV_AI_SOCKET), which then counts, or the user sets one up under Settings: OpenAI, Anthropic, or an
// own server with the interface of OpenAI (local models). It is asked with the name of the shop, the words and the names of the
// categories, and with nothing else. Its answer is only believed as one of these categories or a short new name.
import { connect } from 'node:net';
import { isDeepStrictEqual } from 'node:util';
import { AI_PROVIDERS, type AiProvider, type AiSettings, type UpdateAiRequest } from '@wealthview/shared';
import type { Config } from '../config';
import type { Db } from '../db/db';
import { deleteSetting, getSetting, setSetting } from '../db/repo/settings';
import { decryptSecret, encryptSecret, type MasterKey } from '../secrets/index';
import { RequestError } from '../sync/index';
import { AiError, askJson, type JsonAnswer } from './request';

export { AiError };

export interface AiQuestion {
  geschaeft: string;
  text: string;
  kategorien: { id: string; name: string }[];
}
export interface AiAnswer {
  /** The id of a category, "neu" (with a name) or "unklar". */
  kategorie: string;
  name: string;
  /** How often it is paid: "nein", "monat", "halbjahr" or "jahr". */
  abo: string;
}
export interface Ai {
  ask(question: AiQuestion): Promise<AiAnswer>;
}
interface AiDeps {
  db: Db;
  config: Pick<Config, 'aiSocket' | 'allowPrivateServers' | 'demo' | 'aiRequest'>;
  masterKey: MasterKey | null;
}
interface Stored {
  provider: AiProvider;
  url: string | null;
  model: string;
}

const SETTING = 'ai';
/** Sealed; apart from the rest, so nothing that reads the settings meets it. */
const KEY_SETTING = 'ai_key';
const PROBLEM_SETTING = 'ai_problem';
const [KEY_OWNER, KEY_FIELD] = ['ai', 'key'];
const AI_MS = 60_000;
const MAX_ANSWER = 4096;

const storedOf = (db: Db) => JSON.parse(getSetting(db, SETTING) ?? 'null') as Stored | null;
export function keyOf({ db, masterKey }: Pick<AiDeps, 'db' | 'masterKey'>): string {
  const sealed = getSetting(db, KEY_SETTING);
  return sealed && masterKey ? decryptSecret(masterKey, KEY_OWNER!, KEY_FIELD!, Buffer.from(sealed, 'base64')) : '';
}

/** The AI set up now; null: none. */
export function aiOf(deps: AiDeps): Ai | null {
  const { aiSocket } = deps.config;
  if (aiSocket) return { ask: (question) => askSocket(aiSocket, question) };
  const stored = storedOf(deps.db);
  if (!stored) return null;
  return {
    async ask(question) {
      try {
        const answer = await askProvider(deps, stored, keyOf(deps), question);
        deleteSetting(deps.db, PROBLEM_SETTING);
        return answer;
      } catch (error) {
        // Unless another one is set up by now.
        if (error instanceof AiError && error.isForUser && isDeepStrictEqual(storedOf(deps.db), stored)) setSetting(deps.db, PROBLEM_SETTING, error.message);
        throw error;
      }
    },
  };
}

export function aiSettings({ db, config }: Pick<AiDeps, 'db' | 'config'>): AiSettings {
  const none = { provider: null, url: null, model: null, hasKey: false, problem: null };
  if (config.aiSocket) return { state: 'server', ...none };
  const stored = storedOf(db);
  return stored ? { state: 'on', ...stored, hasKey: getSetting(db, KEY_SETTING) !== null, problem: getSetting(db, PROBLEM_SETTING) } : { state: 'off', ...none };
}

/** Invented: whether the key, the model and the address work. */
const TRIAL: AiQuestion = { geschaeft: 'Muster Bakery', text: 'bread for breakfast', kategorien: [{ id: 'food', name: 'Food and drink' }, { id: 'transport', name: 'Transport' }] };
async function tryOut(deps: AiDeps, stored: Stored, key: string): Promise<void> {
  try {
    const { kategorie } = await askProvider(deps, stored, key, TRIAL);
    if (![...TRIAL.kategorien.map((item) => item.id), 'neu', 'unklar'].includes(kategorie)) throw new AiError('This model doesn\'t respond in the expected format. Pick another one', true);
  } catch (error) {
    throw new RequestError(400, error instanceof AiError ? error.message : 'The AI is not responding');
  }
}

/** It answers: what waited for it is due now. */
function works(db: Db): void {
  deleteSetting(db, PROBLEM_SETTING);
  db.prepare('UPDATE shop_answer SET tried_at = NULL WHERE category IS NULL').run();
}

/** Asked once with an invented shop; stored only when that works. */
export async function setUpAi(deps: AiDeps, input: Partial<UpdateAiRequest>): Promise<AiSettings> {
  const { db, config, masterKey } = deps;
  if (config.aiSocket) throw new RequestError(400, 'The AI is configured on the server');
  if (config.demo) throw new RequestError(400, 'Not in the demo');
  const { provider } = input;
  if (!provider || !AI_PROVIDERS.includes(provider)) throw new RequestError(400, 'Pick a provider');
  const model = typeof input.model === 'string' ? input.model.trim() : '';
  if (!/^[\w.:/@-]{1,100}$/.test(model)) throw new RequestError(400, 'Enter the name of the model');
  const url = provider === 'own' ? ownUrl(input.url) : null;
  const before = storedOf(db);
  const typed = typeof input.key === 'string' ? input.key.trim() : '';
  // A stored key goes only where it was entered for.
  const key = typed || (before?.provider === provider && before.url === url ? keyOf(deps) : '');
  if (key === '' && provider !== 'own') throw new RequestError(400, 'Enter the key');
  if (!/^[\x21-\x7e]*$/.test(key) || key.length > 500) throw new RequestError(400, 'This is not a valid key');
  if (key !== '' && !masterKey) throw new RequestError(400, 'WV_MASTER_KEY_FILE is not set: keys cannot be stored');
  const next: Stored = { provider, url, model };
  await tryOut(deps, next, key);
  db.transaction(() => {
    setSetting(db, SETTING, JSON.stringify(next));
    if (key === '') deleteSetting(db, KEY_SETTING);
    else setSetting(db, KEY_SETTING, encryptSecret(masterKey!, KEY_OWNER!, KEY_FIELD!, key).toString('base64'));
    works(db);
  })();
  return aiSettings(deps);
}

export async function testAi(deps: AiDeps): Promise<AiSettings> {
  const stored = storedOf(deps.db);
  if (deps.config.aiSocket || !stored) throw new RequestError(400, 'No AI is set up');
  await tryOut(deps, stored, keyOf(deps));
  works(deps.db);
  return aiSettings(deps);
}

export function removeAi(deps: AiDeps): AiSettings {
  deps.db.transaction(() => [SETTING, KEY_SETTING, PROBLEM_SETTING].forEach((key) => deleteSetting(deps.db, key)))();
  return aiSettings(deps);
}

function ownUrl(value: unknown): string {
  let url: URL;
  try {
    url = new URL(typeof value === 'string' ? value.trim() : '');
  } catch {
    throw new RequestError(400, 'Enter the address of the AI, for example https://ai.example.org/v1');
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash) throw new RequestError(400, 'The address must look like https://ai.example.org/v1');
  return `${url.origin}${url.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')}`;
}

const TASK = `You sort a shop into one category of a household budget. You get the name of the shop, a few words the user wrote about it (any language), and the categories with their ids.
Answer with JSON only: {"category": "...", "name": "...", "every": "..."}.
category: the id of the category that fits. "new" if none fits and the words say clearly what it is; then name is a short new category in the language of the other names (one to three words, no sentence). "unclear" if the words do not say what it is. Otherwise name is "".
every: "month", "halfyear" or "year" if the words say it is paid that regularly, else "no".`;
/** No categories in it: a schema may be kept by the provider. */
const SCHEMA = { type: 'object', properties: { category: { type: 'string' }, name: { type: 'string' }, every: { type: 'string', enum: ['no', 'month', 'halfyear', 'year'] } }, required: ['category', 'name', 'every'], additionalProperties: false };
const CATEGORY: Record<string, string> = { new: 'neu', unclear: 'unklar' };
const EVERY: Record<string, string> = { month: 'monat', halfyear: 'halbjahr', year: 'jahr' };

async function askProvider({ config }: AiDeps, { provider, url, model }: Stored, key: string, { geschaeft, text, kategorien }: AiQuestion): Promise<AiAnswer> {
  const content = JSON.stringify({ shop: geschaeft, words: text, categories: kategorien });
  const send = (to: string, headers: Record<string, string>, body: object) => (config.aiRequest ?? askJson)(to, { headers, body, allowPrivate: provider === 'own' && config.allowPrivateServers, timeoutMs: AI_MS });
  let said: unknown;
  if (provider === 'anthropic') {
    const answer = checked(await send('https://api.anthropic.com/v1/messages', { 'x-api-key': key, 'anthropic-version': '2026-10-21' }, { model, max_tokens: 2000, system: TASK, messages: [{ role: 'user', content }], output_config: { format: { type: 'json_schema', schema: SCHEMA } } }), model);
    said = (answer as { content?: { type: string; text?: string }[] } | null)?.content?.find((block) => block.type === 'text')?.text;
  } else {
    const to = `${url ?? 'https://api.openai.com/v1'}/chat/completions`;
    const headers: Record<string, string> = key === '' ? {} : { authorization: `Bearer ${key}` };
    const body = { model, messages: [{ role: 'system', content: TASK }, { role: 'user', content }] };
    const format = { response_format: { type: 'json_schema', json_schema: { name: 'category', strict: true, schema: SCHEMA } } };
    let answer = await send(to, headers, { ...body, ...format });
    // Not every local server knows schemas: the task alone asks for the same.
    if (provider === 'own' && [400, 422].includes(answer.status)) answer = await send(to, headers, body);
    said = (checked(answer, model) as { choices?: { message?: { content?: string } }[] } | null)?.choices?.[0]?.message?.content;
  }
  // A local model may think aloud or wrap its answer.
  const last = typeof said === 'string' ? said.slice(said.lastIndexOf('{')) : '';
  const json = last.slice(0, last.indexOf('}') + 1);
  let found: { category?: unknown; name?: unknown; every?: unknown };
  try {
    found = JSON.parse(json) as typeof found;
  } catch {
    throw new AiError('The AI\'s answer could not be used');
  }
  const category = String(found.category ?? '');
  return { kategorie: CATEGORY[category] ?? category, name: String(found.name ?? ''), abo: EVERY[String(found.every)] ?? 'nein' };
}

/** The body of a good answer; what a bad one means, in our own words. */
function checked({ status, body }: JsonAnswer, model: string): unknown {
  if (status === 200) return body;
  const { type = '', code = '' } = ((body as { error?: { type?: unknown; code?: unknown } } | null)?.error ?? {}) as { type?: string; code?: string };
  if (status === 401 || status === 403) throw new AiError('The AI rejected the key', true);
  if (status === 402 || /insufficient_quota|credit_balance|billing/.test(`${type} ${code}`)) throw new AiError('Your AI provider credit is used up', true);
  if (status === 404) throw new AiError(`The AI doesn't know the model ${model}, or the address is wrong`, true);
  if (status === 429 || status >= 500) throw new AiError('The AI is busy. Try again later');
  throw new AiError('The AI rejected the request. Check the model', true);
}

function askSocket(socketPath: string, question: AiQuestion): Promise<AiAnswer> {
  return new Promise((resolve, reject) => {
    const socket = connect({ path: socketPath, allowHalfOpen: true });
    let answer = '';
    socket.setTimeout(AI_MS, () => socket.destroy(new Error('The AI is not responding')));
    socket.on('connect', () => socket.end(JSON.stringify(question)));
    socket.on('data', (part) => {
      answer += part.toString('utf8');
      if (answer.length > MAX_ANSWER) socket.destroy(new Error('The AI\'s answer is too long'));
    });
    socket.on('error', reject);
    socket.on('end', () => {
      try {
        resolve(JSON.parse(answer) as AiAnswer);
      } catch {
        reject(new Error('The AI didn\'t respond'));
      }
    });
  });
}

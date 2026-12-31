// The AI, off by default: it makes a category of a few words the user writes about a shop. Set up here with a key of one's
// own, or on the server by its operator. The key goes to the server once and is never shown again.
import { useState } from 'react';
import { LINKS, AI_MODELS, type AiProvider, type AiSettings } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { Select } from '../../components/layout/Select';
import { ActionNote, Field, StatusLabel, useAction } from '../../components/manage/manage';
import { SettingRow, SettingsGroup } from './Groups';

const NAMES: Record<AiProvider, string> = { openai: 'OpenAI', anthropic: 'Anthropic', own: 'Own address' };
const KEYS_AT: Partial<Record<AiProvider, string>> = { openai: LINKS.openaiKeys.url, anthropic: LINKS.anthropicKeys.url };
const INFO = 'With it you can write what an unknown shop is, and it makes a category of your words. It gets the name of the shop, what you wrote and the names of your categories, never amounts, days or persons.';

export function AiSection({ stored, demo }: { stored: AiSettings; demo: boolean }) {
  const [ai, setAi] = useState(stored);
  const [provider, setProvider] = useState(stored.provider);
  const [model, setModel] = useState(stored.model ?? '');
  const [url, setUrl] = useState(stored.url ?? '');
  const [key, setKey] = useState('');
  const action = useAction();
  if (ai.state === 'server') {
    return (
      <SettingsGroup title="AI" info={INFO}>
        <SettingRow label="Shops in your own words">
          <span className="muted">Set up on this server</span>
        </SettingRow>
      </SettingsGroup>
    );
  }
  const pick = (next: AiProvider | null) => {
    action.reset();
    setProvider(next);
    setModel(next === null ? '' : next === ai.provider ? (ai.model ?? '') : AI_MODELS[next]);
    setUrl(next !== null && next === ai.provider ? (ai.url ?? '') : '');
    setKey('');
    if (next === null && ai.state === 'on') {
      void action
        .run(async () => {
          setAi(await apiRequest('removeAi', { body: {} }));
          return 'The AI is off.';
        })
        .then((ok) => {
          if (ok) return;
          setProvider(ai.provider);
          setModel(ai.model ?? '');
          setUrl(ai.url ?? '');
        });
    }
  };
  const isStored = ai.state === 'on' && ai.provider === provider;
  const keyKept = isStored && ai.hasKey && url.trim() === (ai.url ?? '');
  const changed = !isStored || model.trim() !== ai.model || url.trim() !== (ai.url ?? '') || key !== '';
  const isReady = model.trim() !== '' && (provider === 'own' ? url.trim() !== '' : keyKept || key.trim() !== '');
  const save = (picked: AiProvider) =>
    action.run(async () => {
      const next = changed ? await apiRequest('updateAi', { body: { provider: picked, model: model.trim(), ...(picked === 'own' ? { url: url.trim() } : {}), ...(key === '' ? {} : { key }) } }) : await apiRequest('testAi', { body: {} });
      setAi(next);
      setUrl(next.url ?? '');
      setKey('');
      return changed ? 'It answers, and is on.' : 'It answers.';
    });
  return (
    <SettingsGroup title="AI" info={INFO}>
      <SettingRow label="Shops in your own words" sub={isStored ? ai.problem ? <StatusLabel tone="problem">{ai.problem}</StatusLabel> : <StatusLabel tone="ok">On</StatusLabel> : null}>
        <Select inline aria-label="AI" value={provider ?? ''} disabled={action.busy || demo} onChange={(event) => pick((event.target.value || null) as AiProvider | null)}>
          <option value="">Off</option>
          {(Object.keys(NAMES) as AiProvider[]).map((item) => (
            <option key={item} value={item}>
              {NAMES[item]}
            </option>
          ))}
        </Select>
      </SettingRow>
      {provider ? (
        <form
          className="form ai-form"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void save(provider);
          }}
        >
          {provider === 'own' ? (
            <Field label="Address" htmlFor="ai-url" help="Of a server with the interface of OpenAI, for example Ollama or LM Studio.">
              <input id="ai-url" type="url" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="https://ai.example.org/v1" value={url} onChange={(event) => setUrl(event.target.value)} />
            </Field>
          ) : null}
          <Field
            label={provider === 'own' ? 'Key, if it needs one' : 'Key'}
            htmlFor="ai-key"
            help={
              KEYS_AT[provider] ? (
                <a href={KEYS_AT[provider]} target="_blank" rel="noreferrer">
                  Make one at {NAMES[provider]}
                </a>
              ) : null
            }
          >
            <input id="ai-key" type="password" autoComplete="new-password" placeholder={keyKept ? 'Stored' : ''} value={key} onChange={(event) => setKey(event.target.value)} />
          </Field>
          <Field label="Model" htmlFor="ai-model">
            <input id="ai-model" autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder={provider === 'own' ? 'Name of the model' : ''} value={model} onChange={(event) => setModel(event.target.value)} />
          </Field>
          <div className="form-actions">
            <button type="submit" className={changed ? 'primary' : undefined} disabled={action.busy || !isReady}>
              {action.busy ? 'Testing' : changed ? 'Test and switch on' : 'Test'}
            </button>
          </div>
        </form>
      ) : null}
      <ActionNote action={action} />
    </SettingsGroup>
  );
}

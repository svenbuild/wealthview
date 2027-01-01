// Fields for keys of a provider, checked by the server before anything is stored.
import { useId, useState, type ReactNode } from 'react';
import type { SourceDto, SourceKind } from '@wealthview/shared';
import { apiRequest } from '../../../api/client';
import { ActionNote, Field, useAction } from '../../../components/manage/manage';
import { dangerousText } from '../configValues';
import { addedText, syncSoon } from './kinds';

export interface KeyInput {
  /** Secret field of the source. */
  key: string;
  label: string;
  help?: ReactNode;
}

interface KeyFormProps {
  inputs: KeyInput[];
  kind: SourceKind;
  name: string;
  source: SourceDto | null;
  /** The private part was made by the server. */
  ownKey?: boolean;
  config?: Record<string, unknown>;
  onSaved(source: SourceDto, message: string): void;
}

/** As the server asks for (short ones could not be kept out of its messages). */
const SHORTEST = 8;

export function KeyForm({ inputs, kind, name, source, ownKey, config, onSaved }: KeyFormProps) {
  const [values, setValues] = useState<Record<string, string>>({});
  const action = useAction();
  const id = useId();
  const danger = inputs.map(({ key }) => dangerousText(values[key] ?? '', true)).find(Boolean) ?? null;
  const isReady = !danger && inputs.every(({ key }) => (values[key] ?? '').trim().length >= SHORTEST);
  const save = () =>
    action.run(async () => {
      const secrets = Object.fromEntries(inputs.map(({ key }) => [key, values[key]!.trim()]));
      const more = ownKey ? { ownKey } : {};
      if (source) {
        const answer = await apiRequest('updateSource', { params: { sourceId: source.id }, body: { secrets, ...more } });
        syncSoon(source.id);
        onSaved(answer.source, `New key saved for ${source.name}.`);
      } else {
        const answer = await apiRequest('createSource', { body: { kind, name, config: config ?? {}, secrets, ...more } });
        onSaved(answer.source, addedText(name, kind));
      }
      return null;
    });
  return (
    <form
      className="form"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        if (isReady && !action.busy) void save();
      }}
    >
      {inputs.map(({ key, label, help }) => (
        <Field key={key} label={label} htmlFor={`${id}-${key}`} help={help}>
          <input id={`${id}-${key}`} type="password" autoComplete="new-password" autoCapitalize="off" spellCheck={false} value={values[key] ?? ''} onChange={(event) => setValues({ ...values, [key]: event.target.value })} />
        </Field>
      ))}
      {danger ? <p className="field-error">{danger}</p> : null}
      <ActionNote action={action} />
      <div className="form-actions">
        <button type="submit" className="primary" disabled={!isReady || action.busy}>
          {action.busy ? 'Checking' : source ? 'Check and save' : 'Check and add'}
        </button>
      </div>
    </form>
  );
}

/** A key that is there already, and the way to another one. */
export function StoredKey({ children, onReplace }: { children: ReactNode; onReplace(): void }) {
  return (
    <p>
      {children}{' '}
      <button type="button" className="quiet" onClick={onReplace}>
        Use another key
      </button>
    </p>
  );
}

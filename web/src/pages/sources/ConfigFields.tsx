// Form controls generated from a connector's configFields (text, textarea, number, select, multiselect, checkbox,
// list). Secret fields are write-only: they start empty and are masked where the browser allows it.
import type { ConfigField } from '@wealthview/shared';
import { Select } from '../../components/layout/Select';
import { Field } from '../../components/manage/manage';
import type { FieldErrors, FormValues } from './configValues';
import { initialValues } from './configValues';

export interface ConfigFieldsProps {
  fields: ConfigField[];
  values: FormValues;
  errors: FieldErrors;
  onChange(values: FormValues): void;
  /** Names of the secret fields that are stored: left empty, they stay. */
  secretStored: string[];
  /** Path prefix of nested list items ("btcWallets.0."). */
  prefix?: string;
}

/** "Bitcoin wallets" -> "Bitcoin wallet", "EVM addresses" -> "EVM address". */
function singular(label: string): string {
  if (label.endsWith('sses')) return label.slice(0, -2);
  if (label.endsWith('s')) return label.slice(0, -1);
  return label;
}

const controlId = (path: string) => `source-${path.replace(/\./g, '-')}`;

export function ConfigFields({ fields, values, errors, onChange, secretStored, prefix = '' }: ConfigFieldsProps) {
  const set = (key: string, value: unknown) => onChange({ ...values, [key]: value });
  return (
    <>
      {fields.map((field) => {
        const path = prefix + field.key;
        const id = controlId(path);
        const value = values[field.key];
        const error = errors[path] ?? null;

        if (field.type === 'list') {
          const items = Array.isArray(value) ? (value as FormValues[]) : [];
          const name = singular(field.label);
          return (
            <fieldset key={field.key} className="list-field">
              <legend className="field-label">{field.label}</legend>
              {field.help ? <div className="field-help">{field.help}</div> : null}
              {items.length === 0 ? <p className="muted list-empty">None yet.</p> : null}
              {items.map((item, index) => (
                <div className="list-item" key={index}>
                  <div className="list-item-head">
                    <span>
                      {name} {index + 1}
                    </span>
                    <button
                      type="button"
                      className="small"
                      aria-label={`Remove ${name} ${index + 1}`}
                      onClick={() => set(field.key, items.filter((_item, other) => other !== index))}
                    >
                      Remove
                    </button>
                  </div>
                  <ConfigFields
                    fields={field.itemFields ?? []}
                    values={item}
                    errors={errors}
                    secretStored={secretStored}
                    prefix={`${path}.${index}.`}
                    onChange={(next) => set(field.key, items.map((old, other) => (other === index ? next : old)))}
                  />
                </div>
              ))}
              {error ? <div className="field-error">{error}</div> : null}
              <button type="button" onClick={() => set(field.key, [...items, initialValues(field.itemFields ?? [])])}>
                Add {name}
              </button>
            </fieldset>
          );
        }

        if (field.type === 'checkbox') {
          return (
            <label key={field.key} className="check">
              <input type="checkbox" className="switch" checked={value === true} onChange={(event) => set(field.key, event.target.checked)} />
              {field.label}
            </label>
          );
        }

        if (field.type === 'multiselect') {
          const chosen = Array.isArray(value) ? (value as string[]) : [];
          return (
            <fieldset key={field.key} className={error ? 'field field-invalid choice-field' : 'field choice-field'}>
              <legend>{field.label}</legend>
              <div className="choices">
                {(field.options ?? []).map((option) => (
                  <label key={option.value} className="check choice">
                    <input
                      type="checkbox"
                      checked={chosen.includes(option.value)}
                      onChange={(event) =>
                        set(field.key, event.target.checked ? [...chosen, option.value] : chosen.filter((item) => item !== option.value))
                      }
                    />
                    {option.label}
                  </label>
                ))}
              </div>
              {field.help ? <div className="field-help">{field.help}</div> : null}
              {error ? <div className="field-error">{error}</div> : null}
            </fieldset>
          );
        }

        const text = typeof value === 'string' ? value : '';
        const secretHint = field.secret ? (secretStored.includes(field.key) ? 'Stored. Leave empty to keep the current value.' : 'Stored encrypted, never shown again.') : null;
        const help = [field.help, secretHint].filter(Boolean).join(' ');
        const common = {
          id,
          value: text,
          placeholder: field.placeholder ?? (field.secret && secretStored.includes(field.key) ? 'Stored' : undefined),
          'aria-invalid': error ? true : undefined,
          autoComplete: field.secret ? 'new-password' : 'off',
          autoCapitalize: 'off',
          autoCorrect: 'off',
          spellCheck: false,
        } as const;
        let control;
        if (field.type === 'select') {
          control = (
            <Select id={id} value={text} onChange={(event) => set(field.key, event.target.value)}>
              {field.required ? null : <option value="">None</option>}
              {(field.options ?? []).map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </Select>
          );
        } else if (field.type === 'textarea') {
          control = <textarea {...common} className={field.secret ? 'secret-text' : undefined} onChange={(event) => set(field.key, event.target.value)} />;
        } else {
          control = (
            <input
              {...common}
              type={field.secret ? 'password' : 'text'}
              inputMode={field.type === 'number' ? 'decimal' : undefined}
              onChange={(event) => set(field.key, event.target.value)}
            />
          );
        }
        return (
          <Field key={field.key} label={field.required ? field.label : `${field.label} (optional)`} htmlFor={id} help={help || null} error={error}>
            {control}
          </Field>
        );
      })}
    </>
  );
}

// The frame every source is set up in: numbered steps with one action each, a button to the exact page of the provider,
// what has to be entered there with a copy button, and a check at once.
import { useRef, useState, type ReactNode } from 'react';
import { LINKS } from '@wealthview/shared';
import { copyText } from '../../../components/copy';
import { Icon } from '../../../components/layout/icons';

export function Steps({ children }: { children: ReactNode }) {
  return <ol className="setup-steps">{children}</ol>;
}

interface StepProps {
  number: number;
  title: string;
  done?: boolean;
  optional?: boolean;
  /** Its turn has not come: pale. */
  waits?: boolean;
  children?: ReactNode;
}

export function Step({ number, title, done = false, optional = false, waits = false, children }: StepProps) {
  return (
    <li className={waits ? 'waits' : undefined}>
      <span className={done ? 'step-mark done' : 'step-mark'} aria-hidden="true">
        {done ? <Icon name="Check" size={14} /> : number}
      </span>
      <div>
        <h3>
          {title}
          {optional ? <small> optional</small> : null}
          {done ? <span className="visually-hidden"> (done)</span> : null}
        </h3>
        {children}
      </div>
    </li>
  );
}

/** A button to a page of the provider, in a new tab: this one stays where it is. */
export function OpenPage({ link, children }: { link: keyof typeof LINKS; children: ReactNode }) {
  return (
    <a className="button icon-button open-page" href={LINKS[link].url} target="_blank" rel="noreferrer">
      <span>{children}</span>
      <Icon name="Outside" size={16} />
    </a>
  );
}

/** Says for a moment that it is done. */
const COPIED_MS = 2500;

export function CopyButton({ text, label }: { text: string; label: string }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const button = useRef<HTMLButtonElement>(null);
  const copy = async () => {
    setState((await copyText(text, button.current!)) ? 'copied' : 'failed');
    setTimeout(() => setState('idle'), COPIED_MS);
  };
  return (
    <button ref={button} type="button" className="small copy" aria-label={`Copy ${label}`} onClick={() => void copy()}>
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Select it' : 'Copy'}
    </button>
  );
}

/** What to enter at the provider: its name of the field, the value and a copy button. */
export function CopyRow({ label, value, name = label.toLowerCase(), children }: { label: string; value: string; /** For the button. */ name?: string; children?: ReactNode }) {
  return (
    <div className="copy-row">
      <dt>{label}</dt>
      <dd>
        <span className="copy-value">{children ?? value}</span>
        <CopyButton text={value} label={name} />
      </dd>
    </div>
  );
}

/** A long key: its lines, to copy or to save as a file. */
export function CopyKey({ label, value, fileName }: { label: string; value: string; fileName?: string }) {
  return (
    <div className="copy-key">
      <pre tabIndex={0} aria-label={label}>{value.trim()}</pre>
      <div className="buttons">
        <CopyButton text={value} label={label.toLowerCase()} />
        {fileName ? (
          <a className="button small" download={fileName} href={`data:application/x-pem-file,${encodeURIComponent(value)}`}>
            Save as file
          </a>
        ) : null}
      </div>
    </div>
  );
}

interface DropFilesProps {
  /** For whom cannot see it. */
  label: string;
  text: string;
  busy: boolean;
  accept?: string;
  onFiles(files: File[]): void;
}

export function DropFiles({ label, text, busy, accept = '.csv,.json', onFiles }: DropFilesProps) {
  const [over, setOver] = useState(false);
  const take = (files: File[]) => {
    if (files.length > 0 && !busy) onFiles(files);
  };
  return (
    <label
      className={over ? 'drop-files over' : 'drop-files'}
      onDragOver={(event) => {
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(event) => {
        event.preventDefault();
        setOver(false);
        take([...event.dataTransfer.files]);
      }}
    >
      <input
        type="file"
        multiple
        accept={accept}
        className="visually-hidden"
        disabled={busy}
        aria-label={label}
        onChange={(event) => {
          const files = [...(event.target.files ?? [])];
          // The same file can be picked again.
          event.target.value = '';
          take(files);
        }}
      />
      <Icon name="Plus" size={18} />
      <span>{busy ? 'Reading' : text}</span>
    </label>
  );
}

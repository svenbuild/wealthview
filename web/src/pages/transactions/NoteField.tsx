// What the user writes about a booking. Saves itself: leaving the field, Enter, closing the sheet, leaving the app.
import { useCallback, useEffect, useRef, useState } from 'react';
import { MAX_NOTE } from '@wealthview/shared';
import { apiRequest } from '../../api/client';
import { Field } from '../../components/manage/manage';

const clean = (text: string) => text.replace(/\s+/g, ' ').trim();

interface NoteFieldProps {
  entryId: string;
  note: string;
  /** Stored: the lists show it. With a problem: it was not. */
  onSaved(problem: string | null): void;
}

export function NoteField({ entryId, note, onSaved }: NoteFieldProps) {
  const [text, setText] = useState(note);
  const [state, setState] = useState<'saved' | { problem: string } | null>(null);
  const typed = useRef(note);
  const stored = useRef(note);
  const queued = useRef(note);
  const shown = useRef(true);
  const told = useRef(onSaved);
  told.current = onSaved;
  const running = useRef(Promise.resolve());

  // Changed elsewhere (another part of the same purchase): shown, unless something is typed here.
  useEffect(() => {
    if (note === stored.current || queued.current !== stored.current || typed.current !== stored.current) return;
    typed.current = queued.current = stored.current = note;
    setText(note);
  }, [note]);

  const save = useCallback(() => {
    const next = clean(typed.current);
    if (next === queued.current) return;
    queued.current = next;
    // One after the other: the last one typed is the one that stays.
    running.current = running.current.then(async () => {
      try {
        await apiRequest('setNote', { params: { entryId }, body: { note: next, previous: stored.current } });
        stored.current = next;
        if (shown.current && clean(typed.current) === next) setState('saved');
        told.current(null);
      } catch (error) {
        const problem = error instanceof Error ? error.message : String(error);
        // Leaving the field once more tries again.
        if (queued.current === next) queued.current = stored.current;
        if (shown.current) setState({ problem });
        else told.current(`The note was not saved: ${problem}`);
      }
    });
  }, [entryId]);

  useEffect(() => {
    shown.current = true;
    const leaving = () => document.visibilityState === 'hidden' && save();
    document.addEventListener('visibilitychange', leaving);
    return () => {
      document.removeEventListener('visibilitychange', leaving);
      shown.current = false;
      save();
    };
  }, [save]);

  return (
    <Field label="Note" htmlFor="entry-note" error={typeof state === 'object' && state ? state.problem : null}>
      <span className="note-field">
        <input
          id="entry-note"
          value={text}
          maxLength={MAX_NOTE}
          autoComplete="off"
          enterKeyHint="done"
          placeholder="What was it?"
          onChange={(event) => {
            typed.current = event.target.value;
            setText(event.target.value);
            setState(null);
          }}
          onBlur={save}
          onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
        />
        <small role="status">{state === 'saved' ? 'Saved' : ''}</small>
      </span>
    </Field>
  );
}

// The logo at the top of an asset, an account or a source: a tap changes it to a picture of the user's own, or back.
import { useId, useRef, useState, type ReactNode } from 'react';
import { LOGO_MAX_BYTES, type LogosResponse } from '@wealthview/shared';
import { apiRequest } from '../api/client';
import { Icon } from './layout/icons';
import { Sheet } from './layout/Sheet';
import { setServerLogos, useServerLogos } from './logos';
import { ActionNote, useAction } from './manage/manage';
import { asUpload } from './upload';

const ACCEPT = 'image/png,image/jpeg,image/webp,image/heic,image/heif,.png,.jpg,.jpeg,.webp,.heic,.heif';

/** The longest edge that is sent. */
const EDGE = 512;
/** Small, made by the browser, so a photo of any size goes. The file itself when the browser cannot read it (HEIC outside of Safari). */
async function smaller(file: File): Promise<File> {
  try {
    const bitmap = await createImageBitmap(file);
    const share = Math.min(1, EDGE / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    [canvas.width, canvas.height] = [Math.max(1, Math.round(bitmap.width * share)), Math.max(1, Math.round(bitmap.height * share))];
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    bitmap.close();
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    return blob ? new File([blob], file.name) : file;
  } catch {
    return file;
  }
}

interface PickLogoProps {
  /** "asset:<id>", "account:<id>" or "source:<id>". */
  target: string;
  name: string;
  /** The logo as it is now; in the sheet it is shown larger. */
  children(size: number): ReactNode;
  size: number;
}

export function PickLogo({ target, name, children, size }: PickLogoProps) {
  const logos = useServerLogos();
  const [isOpen, setIsOpen] = useState(false);
  const [isOver, setIsOver] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const input = useId();
  const action = useAction();
  const isPicked = Object.values(logos).some((address) => address.startsWith(`/api/logos/picked/${encodeURIComponent(target)}?`));
  const run = (request: () => Promise<LogosResponse>) =>
    void action.run(async () => {
      setServerLogos((await request()).logos);
      return null;
    });
  const pick = (file: File | undefined) => {
    if (!file || action.busy) return;
    run(async () => {
      const picture = await smaller(file);
      if (picture.size > LOGO_MAX_BYTES) throw new Error(`The picture is larger than ${LOGO_MAX_BYTES / 1024 / 1024} MB`);
      return apiRequest('pickLogo', { body: { target, data: (await asUpload(picture)).data } });
    });
  };
  return (
    <>
      <button
        type="button"
        ref={button}
        className="pick-logo"
        aria-label={`Change logo of ${name}`}
        onClick={() => {
          action.reset();
          setIsOpen(true);
        }}
      >
        {children(size)}
      </button>
      {isOpen ? (
        <Sheet title={`Logo of ${name}`} variant="dialog" onClose={() => setIsOpen(false)} returnFocus={() => button.current}>
          <label
            htmlFor={input}
            className={isOver ? 'pick-logo-drop over' : 'pick-logo-drop'}
            onDragOver={(event) => {
              event.preventDefault();
              setIsOver(true);
            }}
            onDragLeave={() => setIsOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setIsOver(false);
              pick(event.dataTransfer.files[0]);
            }}
          >
            {children(96)}
            <span className="button primary">{action.busy ? 'One moment' : 'Change logo'}</span>
            <small>PNG, JPG, WebP or HEIC</small>
            <input
              id={input}
              type="file"
              className="visually-hidden"
              accept={ACCEPT}
              disabled={action.busy}
              onChange={(event) => {
                pick(event.target.files?.[0]);
                event.target.value = '';
              }}
            />
          </label>
          <ActionNote action={action} />
          {isPicked ? (
            <div className="form-actions">
              <button type="button" disabled={action.busy} onClick={() => run(() => apiRequest('dropLogo', { params: { target }, body: {} }))}>
                <Icon name="Back" size={16} /> Reset
              </button>
            </div>
          ) : null}
        </Sheet>
      ) : null}
    </>
  );
}

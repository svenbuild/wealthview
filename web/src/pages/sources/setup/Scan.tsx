// The QR code of a wallet's app on another screen, read from a photo: it works without https and in every browser. The
// reader is loaded only when it is used.
import { useState } from 'react';
import { useMedia } from '../../../components/layout/useNarrow';

/** Large enough for the code of a public key, small enough for a phone. */
const LONGEST_PX = 1600;

async function readQr(file: File): Promise<string | null> {
  const image = await createImageBitmap(file);
  const scale = Math.min(1, LONGEST_PX / Math.max(image.width, image.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(image.width * scale);
  canvas.height = Math.round(image.height * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true })!;
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  image.close();
  const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
  const { default: jsQr } = await import('jsqr');
  return jsQr(data, width, height)?.data ?? null;
}

/** Shown on phones: a computer has its camera on the wrong side. */
export function ScanButton({ onText }: { onText(text: string): void }) {
  const isTouch = useMedia('(pointer: coarse)');
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  if (!isTouch) return null;
  const read = async (file: File | undefined) => {
    if (!file) return;
    setState('busy');
    const text = await readQr(file).catch(() => null);
    setState(text ? 'idle' : 'failed');
    if (text) onText(text);
  };
  return (
    <>
      <label className="button small scan">
        <input
          type="file"
          accept="image/*"
          capture="environment"
          className="visually-hidden"
          aria-label="Take a photo of the QR code"
          onChange={(event) => {
            const [file] = event.target.files ?? [];
            event.target.value = '';
            void read(file);
          }}
        />
        {state === 'busy' ? 'Reading' : 'Photo of its QR code'}
      </label>
      {state === 'failed' ? (
        <p className="field-error" role="alert">
          No QR code was found in the photo. Take it from closer, the whole code in the picture.
        </p>
      ) : null}
    </>
  );
}

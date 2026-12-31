// QR code as inline SVG, encoded in the browser (qr.ts): no image request, nothing from the internet, fits the
// CSP. Dark modules on a light square (the svg's background, see .qr-code) with the 4-module quiet zone, so every camera
// app reads it on the dark page.
import { useMemo } from 'react';
import { encodeQr } from './qr';

const QUIET_ZONE = 4;

export function QrCode({ text, label }: { text: string; label: string }) {
  const { size, path } = useMemo(() => {
    const qr = encodeQr(text);
    const parts: string[] = [];
    qr.modules.forEach((row, y) =>
      row.forEach((dark, x) => {
        if (dark) parts.push(`M${x + QUIET_ZONE} ${y + QUIET_ZONE}h1v1h-1z`);
      }),
    );
    return { size: qr.size + QUIET_ZONE * 2, path: parts.join('') };
  }, [text]);
  return (
    <svg className="qr-code" viewBox={`0 0 ${size} ${size}`} role="img" aria-label={label} shapeRendering="crispEdges">
      <path className="qr-dark" d={path} />
    </svg>
  );
}

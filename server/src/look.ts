// The start page in the look this device picked (web/src/components/look.ts writes it into a cookie): the first thing the
// browser paints then has the right color already, also before the login. A device that picked nothing gets the file as it is.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const COOKIE = /(?:^|;\s*)wv-look=(black|dark|light)\.(plain|material|glass)\.(mint|cyan|blue|indigo|violet|pink|silver)\.([0-9a-f]{6})(?:;|$)/;

/** The page for a Cookie header; null: the plain file. */
export function lookPages(webDir: string): (cookie: string | undefined) => string | null {
  const page = readFileSync(join(webDir, 'index.html'), 'utf8');
  const assets = join(webDir, 'assets');
  const styles = existsSync(assets) ? readdirSync(assets).find((name) => /^looks-[\w-]+\.css$/.test(name)) : undefined;
  return (cookie) => {
    const [, color, style, accent, background] = COOKIE.exec(cookie ?? '') ?? [];
    if (!color) return null;
    const ofStyle = style === 'plain' ? '' : ` data-style="${style}"`;
    const sheet = style === 'plain' || !styles ? '' : `<link rel="stylesheet" crossorigin href="/assets/${styles}">`;
    return page
      .replace('<html lang="en">', `<html lang="en" data-color="${color}" data-accent="${accent}"${ofStyle}>`)
      .replace(/(<meta name="theme-color" content=")[^"]*/, `$1#${background}`)
      .replace(/(<meta name="color-scheme" content=")[^"]*/, `$1${color === 'light' ? 'light' : 'dark'}`)
      .replace('</head>', `${sheet}</head>`);
  };
}

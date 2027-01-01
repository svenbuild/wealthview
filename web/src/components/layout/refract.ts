// Real glass: what lies behind a pane is bent at its rim, like light in a thick edge. An SVG filter moves every point by
// the map drawn here. Each browser engine gets the same picture on its own way:
// - Chrome, Edge, the Android app: the filter works on what lies behind (backdrop-filter).
// - Firefox: says it can do that, and shows nothing. There the page is the live background picture of the pane
//   (-moz-element), and the filter bends that.
// - Safari: the same, with a copy of the page that scrolls along.
import { bend, onGlass } from '../look';

const SVG = 'http://www.w3.org/2000/svg';

type Engine = 'chrome' | 'firefox' | 'safari';
function engine(): Engine {
  if (/Chrom(e|ium)\//.test(navigator.userAgent)) return 'chrome';
  return CSS.supports('-moz-appearance', 'none') ? 'firefox' : 'safari';
}

/** How far each point of a rounded pane looks inward, in red (sideways) and green (up and down): flat in the middle, steep at the rim. */
function bendMap(width: number, height: number, radius: number, rim: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d');
  if (!context) return '';
  const image = context.createImageData(width, height);
  const round = Math.min(radius, width / 2, height / 2);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const fromX = x + 0.5 - width / 2;
      const fromY = y + 0.5 - height / 2;
      const overX = Math.abs(fromX) - (width / 2 - round);
      const overY = Math.abs(fromY) - (height / 2 - round);
      let inward: number;
      let sideways = 0;
      let upward = 0;
      if (overX > 0 && overY > 0) {
        const length = Math.hypot(overX, overY);
        inward = round - length;
        sideways = overX / length;
        upward = overY / length;
      } else if (overX > overY) {
        inward = round - overX;
        sideways = 1;
      } else {
        inward = round - overY;
        upward = 1;
      }
      const near = Math.max(0, Math.min(1, 1 - inward / rim));
      const steep = 1 - Math.sqrt(1 - near * near);
      const at = (y * width + x) * 4;
      image.data[at] = 128 - Math.sign(fromX) * sideways * steep * 127;
      image.data[at + 1] = 128 - Math.sign(fromY) * upward * steep * 127;
      image.data[at + 2] = 128;
      image.data[at + 3] = 255;
    }
  }
  context.putImageData(image, 0, 0);
  return canvas.toDataURL();
}

let defs: SVGSVGElement | null = null;
let count = 0;

function node(name: string, attributes: Record<string, string | number>, parent: Element): SVGElement {
  const element = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  parent.append(element);
  return element;
}

/** Bends what lies behind `pane`; returns the way to take it off. The pane's own style reads `--refract` (styles/looks.css). */
export function refract(pane: HTMLElement): () => void {
  if (typeof ResizeObserver === 'undefined' || typeof CSS === 'undefined') return () => {};
  const kind = engine();
  if (!defs) {
    defs = document.createElementNS(SVG, 'svg');
    defs.setAttribute('class', 'glass-filters');
    defs.setAttribute('aria-hidden', 'true');
    document.body.append(defs);
  }
  let filter: SVGElement | null = null;
  let drawn = '';
  const mirror = kind === 'chrome' ? null : mirrorIn(pane, kind);
  const draw = () => {
    const width = Math.round(pane.offsetWidth);
    const height = Math.round(pane.offsetHeight);
    const strength = bend();
    const wanted = `${width} ${height} ${strength}`;
    if (width === 0 || height === 0 || wanted === drawn) return;
    drawn = wanted;
    // A new name each time: Safari keeps the picture of an old one.
    const id = `glass-${++count}`;
    const next = node('filter', { id, x: 0, y: 0, width: 1, height: 1, primitiveUnits: 'userSpaceOnUse', 'color-interpolation-filters': 'sRGB' }, defs!);
    const radius = parseFloat(getComputedStyle(pane).borderTopLeftRadius) || 0;
    node('feImage', { href: bendMap(width, height, radius, Math.min(26, height * 0.42)), x: 0, y: 0, width, height, preserveAspectRatio: 'none', result: 'map' }, next);
    node('feDisplacementMap', { in: 'SourceGraphic', in2: 'map', scale: strength, xChannelSelector: 'R', yChannelSelector: 'G' }, next);
    pane.style.setProperty('--refract', strength > 0 ? `url(#${id})` : 'blur(0px)');
    filter?.remove();
    filter = next;
  };
  const sizes = new ResizeObserver(draw);
  sizes.observe(pane);
  const stop = onGlass(draw);
  draw();
  return () => {
    sizes.disconnect();
    stop();
    mirror?.();
    filter?.remove();
    pane.style.removeProperty('--refract');
  };
}

/** The page once more inside the pane, in the place it has behind it. */
function mirrorIn(pane: HTMLElement, kind: 'firefox' | 'safari'): () => void {
  const clip = document.createElement('span');
  clip.className = 'glass-mirror';
  clip.setAttribute('aria-hidden', 'true');
  clip.inert = true;
  const mirror = document.createElement('span');
  clip.append(mirror);
  pane.prepend(clip);
  pane.classList.add('mirrored');
  // The page; for a piece of glass that lies in a picture of its own, that picture.
  const page = () => pane.parentElement?.querySelector<HTMLElement>(':scope > .glass-scene') ?? document.querySelector<HTMLElement>('.app-main');
  let copy: HTMLElement | null = null;
  let frame = 0;
  let late: ReturnType<typeof setTimeout> | undefined;
  const place = () => {
    frame = 0;
    const main = page();
    if (!main) return;
    const from = pane.getBoundingClientRect();
    const at = main.getBoundingClientRect();
    const x = at.left - from.left - pane.clientLeft;
    const y = at.top - from.top - pane.clientTop;
    mirror.style.setProperty('--light-x', `${-from.left}px`);
    mirror.style.setProperty('--light-y', `${-from.top}px`);
    if (kind === 'firefox') {
      main.id ||= `app-page-${++count}`;
      mirror.style.setProperty('--page', `-moz-element(#${main.id})`);
      mirror.style.setProperty('--page-x', `${x}px`);
      mirror.style.setProperty('--page-y', `${y}px`);
    } else if (copy) {
      copy.style.transform = `translate(${x}px, ${y}px)`;
    }
  };
  const soon = () => {
    frame ||= requestAnimationFrame(place);
  };
  const take = () => {
    const main = page();
    if (!main) return;
    const next = main.cloneNode(true) as HTMLElement;
    for (const element of next.querySelectorAll('[id]')) element.removeAttribute('id');
    next.removeAttribute('id');
    next.style.cssText = `position:absolute;left:0;top:0;width:${main.offsetWidth}px;height:${main.offsetHeight}px;margin:0;view-transition-name:none`;
    const pictures = main.querySelectorAll('canvas');
    next.querySelectorAll('canvas').forEach((canvas, index) => {
      const source = pictures[index];
      if (source && source.width > 0 && source.height > 0) canvas.getContext('2d')?.drawImage(source, 0, 0);
    });
    copy?.remove();
    copy = next;
    mirror.append(next);
    place();
  };
  // Whatever moves or changes on the page is copied once it rests.
  const app = pane.parentElement?.classList.contains('glass-try') ? null : page();
  const changes = new MutationObserver(() => {
    if (!app) return soon();
    clearTimeout(late);
    late = setTimeout(kind === 'safari' ? take : place, 160);
  });
  // Moved by the finger.
  if (!app) changes.observe(pane, { attributes: true, attributeFilter: ['style'] });
  else changes.observe(app, { childList: true, subtree: true, characterData: true, attributes: kind === 'safari', attributeFilter: kind === 'safari' ? ['class', 'aria-pressed', 'style'] : undefined });
  window.addEventListener('scroll', soon, { passive: true });
  window.addEventListener('resize', soon);
  if (kind === 'safari') take();
  else place();
  return () => {
    changes.disconnect();
    clearTimeout(late);
    cancelAnimationFrame(frame);
    window.removeEventListener('scroll', soon);
    window.removeEventListener('resize', soon);
    clip.remove();
    pane.classList.remove('mirrored');
  };
}

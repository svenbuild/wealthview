// How the app looks on this device: color, style, accent and, for Liquid Glass, how strong the glass is. Everything is an
// attribute or a variable on <html> that styles/tokens.css and styles/looks.css read, so a change shows at once everywhere.
// Who picks nothing sees black and plain.
import { useSyncExternalStore } from 'react';
import { isAndroidShell } from '../update/apkUpdater';
import { deviceChoice } from './deviceSwitch';

export const COLORS = ['black', 'dark', 'light', 'system'] as const;
export const STYLES = ['plain', 'material', 'glass'] as const;
export const ACCENTS = ['mint', 'cyan', 'blue', 'indigo', 'violet', 'pink', 'silver'] as const;
export type Color = (typeof COLORS)[number];
export type Style = (typeof STYLES)[number];
export type Accent = (typeof ACCENTS)[number];

export const pickedColor = deviceChoice<Color>('wealthview.color', COLORS);
export const pickedStyle = deviceChoice<Style>('wealthview.style', STYLES);
export const pickedAccent = deviceChoice<Accent>('wealthview.accent', ACCENTS);

/** 0 to 100 each; 50 is how the glass comes. */
export interface Glass {
  refraction: number;
  blur: number;
  clear: number;
  shine: number;
}
export const GLASS_PARTS = ['refraction', 'blur', 'clear', 'shine'] as const;
export const DEFAULT_GLASS: Glass = { refraction: 50, blur: 50, clear: 50, shine: 50 };
const GLASS_KEY = 'wealthview.glass';

const clamp = (value: number) => (Number.isFinite(value) ? Math.max(0, Math.min(100, Math.round(value))) : 50);
let glass = readGlass();
const listeners = new Set<() => void>();

function readGlass(): Glass {
  try {
    const stored = JSON.parse(globalThis.localStorage?.getItem(GLASS_KEY) ?? 'null') as Partial<Glass> | null;
    return Object.fromEntries(GLASS_PARTS.map((part) => [part, clamp(stored?.[part] ?? DEFAULT_GLASS[part])])) as unknown as Glass;
  } catch {
    return DEFAULT_GLASS;
  }
}

export const getGlass = () => glass;
export function setGlass(change: Partial<Glass>): void {
  glass = { ...glass, ...change };
  try {
    globalThis.localStorage?.setItem(GLASS_KEY, JSON.stringify(glass));
  } catch {
    // Blocked storage: it still works until the page is closed.
  }
  showGlass();
  for (const listener of listeners) listener();
}
export function onGlass(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export const useGlass = () => useSyncExternalStore(onGlass, getGlass, getGlass);

/** From 0 over the middle value to the largest one: the middle of a slider is the starting place. */
const between = (value: number, low: number, middle: number, high: number) => (value <= 50 ? low + ((middle - low) * value) / 50 : middle + ((high - middle) * (value - 50)) / 50);

/** How far the rim bends what lies behind, in pixels. */
export const bend = () => between(glass.refraction, 0, 54, 120);

function showGlass(): void {
  const { style } = document.documentElement;
  style.setProperty('--glass-blur', `${between(glass.blur, 1.5, 2.6, 14).toFixed(2)}px`);
  const fill = between(glass.clear, 84, 34, 16);
  style.setProperty('--glass-fill', `${fill.toFixed(1)}%`);
  // The clearer the glass, the darker it makes what lies behind: white behind white names stays readable (4.5 to 1).
  style.setProperty('--glass-dim', Math.min(0.85, 0.41 / (1 - fill / 100)).toFixed(3));
  style.setProperty('--glass-shine', between(glass.shine, 0, 0.6, 1.25).toFixed(3));
}

const lightSystem = () => globalThis.matchMedia?.('(prefers-color-scheme: light)');

/** Puts what is picked on the page. */
export function showLook(): void {
  const root = document.documentElement;
  const color = pickedColor.get();
  root.dataset.color = color === 'system' ? (lightSystem()?.matches ? 'light' : 'dark') : color;
  root.dataset.accent = pickedAccent.get();
  if (pickedStyle.get() === 'plain') delete root.dataset.style;
  else root.dataset.style = pickedStyle.get();
  showGlass();
  const light = root.dataset.color === 'light';
  const background = plainColor(getComputedStyle(root).getPropertyValue('--bg').trim());
  document.querySelector('meta[name="theme-color"]')?.setAttribute('content', background);
  document.querySelector('meta[name="color-scheme"]')?.setAttribute('content', light ? 'light' : 'dark');
  tellServer([root.dataset.color!, pickedStyle.get(), pickedAccent.get(), background.slice(1)]);
  if (isAndroidShell()) void showPhoneBars(light);
}

/** The server puts the look into the next start page (server/src/look.ts), so it never opens in another color first. */
function tellServer(look: string[]): void {
  const nothingPicked = look.slice(0, 3).join('.') === 'black.plain.mint';
  const secure = window.location.protocol === 'https:' ? '; secure' : '';
  document.cookie = `wv-look=${look.join('.')}; path=/; max-age=${nothingPicked ? 0 : 31_536_000}; samesite=strict${secure}`;
}

/** The clock and the signs of an Android phone lie on the page: dark ones on a light page. */
async function showPhoneBars(light: boolean): Promise<void> {
  try {
    const { SystemBars, SystemBarsStyle } = await import('@capacitor/core');
    await SystemBars.setStyle({ style: light ? SystemBarsStyle.Light : SystemBarsStyle.Dark });
  } catch {
    // An app version without them: they stay as they are.
  }
}

/** As #rrggbb: the bars of a phone know fewer ways to write a color than the page does. */
function plainColor(color: string): string {
  const context = document.createElement('canvas').getContext('2d');
  if (context) context.fillStyle = color;
  context?.fillRect(0, 0, 1, 1);
  const parts = context?.getImageData(0, 0, 1, 1)?.data.slice(0, 3) ?? [0, 0, 0];
  return `#${[...parts].map((part) => part.toString(16).padStart(2, '0')).join('')}`;
}

/** Dark enough to be seen on a light page: a color made for the dark one (a coin's, as #rrggbb). */
export function onPage(color: string): string {
  const parts = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(color)?.slice(1).map((part) => parseInt(part, 16));
  if (!parts || document.documentElement.dataset.color !== 'light') return color;
  const linear = (part: number) => (part / 255 <= 0.04045 ? part / 255 / 12.92 : ((part / 255 + 0.055) / 1.055) ** 2.4);
  let share = 1;
  // 3 to 1 on white, what a line needs.
  while (share > 0.2 && 1.05 / (0.2126 * linear(parts[0]! * share) + 0.7152 * linear(parts[1]! * share) + 0.0722 * linear(parts[2]! * share) + 0.05) < 3) share -= 0.04;
  return `#${parts.map((part) => Math.round(part * share).toString(16).padStart(2, '0')).join('')}`;
}

export function startLook(): void {
  showLook();
  lightSystem()?.addEventListener('change', () => {
    if (pickedColor.get() !== 'system') return;
    showLook();
    systemChanges += 1;
    for (const listener of listeners) listener();
  });
}
let systemChanges = 0;

/** What is picked now; a component that draws colors itself (the charts) draws again when it changes. */
export function useLook(): string {
  const color = pickedColor.use();
  const style = pickedStyle.use();
  const accent = pickedAccent.use();
  const system = useSyncExternalStore(onGlass, () => systemChanges, () => 0);
  return `${color} ${style} ${accent} ${system}`;
}

/** Changes one of them and shows it: the colors first, so whatever draws again reads the new ones. */
export function pick<T extends string>(choice: { set(value: T): void }, value: T, before?: () => void): void {
  before?.();
  choice.set(value);
  showLook();
}

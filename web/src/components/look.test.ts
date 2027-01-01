import { beforeEach, describe, expect, it, vi } from 'vitest';

const root = document.documentElement;

/** The module as it starts with what is stored. */
async function opened(stored: Record<string, string> = {}) {
  localStorage.clear();
  for (const [key, value] of Object.entries(stored)) localStorage.setItem(`wealthview.${key}`, value);
  vi.resetModules();
  const look = await import('./look');
  look.startLook();
  return look;
}

beforeEach(() => {
  for (const name of Object.keys(root.dataset)) delete root.dataset[name];
  root.removeAttribute('style');
  document.cookie = 'wv-look=; path=/; max-age=0';
});

describe('the look of the app', () => {
  it('who picks nothing sees black and plain, and the server is told nothing', async () => {
    await opened();
    expect(root.dataset.color).toBe('black');
    expect(root.dataset.style).toBeUndefined();
    expect(root.dataset.accent).toBe('mint');
    expect(document.cookie).not.toContain('wv-look');
  });

  it('a tap shows at once, is kept, and the server knows it for the next start', async () => {
    const look = await opened();
    look.pick(look.pickedStyle, 'glass');
    look.pick(look.pickedColor, 'light');
    look.pick(look.pickedAccent, 'blue');
    expect({ ...root.dataset }).toMatchObject({ color: 'light', style: 'glass', accent: 'blue' });
    expect(document.cookie).toMatch(/wv-look=light\.glass\.blue\.[0-9a-z]+/);
    await opened({ color: 'light', style: 'glass', accent: 'blue' });
    expect({ ...root.dataset }).toMatchObject({ color: 'light', style: 'glass', accent: 'blue' });
  });

  it('the strength of the glass is kept, and stays within its limits', async () => {
    const look = await opened({ glass: '{"refraction":100,"blur":0,"clear":250,"shine":"x"}' });
    expect(look.getGlass()).toEqual({ refraction: 100, blur: 0, clear: 100, shine: 50 });
    look.setGlass({ blur: 80 });
    expect(JSON.parse(localStorage.getItem('wealthview.glass')!)).toMatchObject({ blur: 80, refraction: 100 });
    expect((await opened({ glass: 'broken' })).getGlass()).toEqual(look.DEFAULT_GLASS);
  });

  it('the clearer the glass, the darker what lies behind it: white on white stays readable', async () => {
    const look = await opened();
    const number = (name: string) => parseFloat(root.style.getPropertyValue(name));
    for (const clear of [30, 50, 75, 100]) {
      look.setGlass({ clear });
      const behind = 255 * number('--glass-dim') * (1 - number('--glass-fill') / 100);
      const light = ((behind / 255 + 0.055) / 1.055) ** 2.4;
      expect((0.91 + 0.05) / (light + 0.05), String(clear)).toBeGreaterThan(4.5);
    }
  });

  it('the color of a coin is darkened on a light page only, until a line of it can be seen', async () => {
    const look = await opened();
    expect(look.onPage('#d9dde3')).toBe('#d9dde3');
    look.pick(look.pickedColor, 'light');
    expect(look.onPage('#d9dde3')).not.toBe('#d9dde3');
    expect(look.onPage('#3f6fe0')).toBe('#3f6fe0');
    expect(look.onPage('var(--muted)')).toBe('var(--muted)');
  });
});

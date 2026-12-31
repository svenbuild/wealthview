// Which rule wins: the states of a field and an error note must be seen, also on top of the general rules.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const FILES = ['styles/base.css', 'styles/controls.css', 'components/ui.css', 'pages/login/login.css'];
// One number per color token, so a color tells which rule won.
const COLORS = { line: 'rgb(1, 0, 0)', negative: 'rgb(2, 0, 0)', accent: 'rgb(3, 0, 0)', muted: 'rgb(4, 0, 0)' };
const css = (file: string) => Object.entries(COLORS).reduce((text, [name, color]) => text.replaceAll(`var(--${name})`, color), readFileSync(join(__dirname, '..', file), 'utf8'));
beforeEach(() => {
  document.head.innerHTML = FILES.map((file) => `<style>${css(file)}</style>`).join('');
});
afterEach(() => {
  document.head.innerHTML = '';
  document.body.innerHTML = '';
});

const styleOf = (html: string, selector: string) => {
  document.body.innerHTML = html;
  return getComputedStyle(document.querySelector(selector)!);
};

it('an error note is red, any other note muted', () => {
  expect(styleOf('<div class="app"><p class="note note-problem">x</p></div>', 'p').color).toBe(COLORS.negative);
  expect(styleOf('<div class="app"><p class="note">x</p></div>', 'p').color).toBe(COLORS.muted);
});

it('a wrong field has a red border, a focused one the accent color', () => {
  expect(styleOf('<div class="field field-invalid"><input type="text"></div>', 'input').borderTopColor).toBe(COLORS.negative);
  document.body.innerHTML = '<div class="field"><input type="text"></div>';
  const input = document.querySelector('input')!;
  input.focus();
  expect(getComputedStyle(input).borderTopColor).toBe(COLORS.accent);
});

it('the input of the login field has no frame of its own', () => {
  expect(styleOf('<div class="login-field"><input type="password"></div>', 'input').borderTopWidth).toBe('0px');
});

/** jsdom does not switch media, so activate just the rules for the requested medium. */
function activateMedium(query: string) {
  const rules = [...document.styleSheets].flatMap((sheet) => [...sheet.cssRules]);
  const active = rules.filter((rule): rule is CSSMediaRule => rule instanceof CSSMediaRule && rule.conditionText === query);
  const style = document.createElement('style');
  style.textContent = active.flatMap((rule) => [...rule.cssRules].map((item) => item.cssText)).join('\n');
  document.head.append(style);
}

it('keeps the fixed navigation off printed pages', () => {
  activateMedium('print');
  for (const name of ['app-tabbar', 'app-side']) {
    expect(styleOf(`<div class="app"><nav class="${name}"></nav></div>`, 'nav').display).toBe('none');
  }
});

it('uses the native checkbox when high contrast would erase the switch', () => {
  activateMedium('(forced-colors: active)');
  expect(styleOf('<input type="checkbox" class="switch">', 'input').appearance).toBe('auto');
});

it('distinguishes links in text without color or a mouse', () => {
  for (const tag of ['p', 'dd']) {
    expect(styleOf(`<${tag}>See <a href="/">the overview</a>.</${tag}>`, 'a').textDecorationLine).toBe('underline');
  }
});

it('lets the currency move below a wide amount on a narrow phone', () => {
  const style = styleOf('<div class="app"><div class="hero-value"><span class="num">-1234567890.13</span><button>CHF</button></div></div>', '.hero-value');
  expect(style.flexWrap).toBe('wrap');
});

it('only applies hover effects on devices that support hover', () => {
  const unguarded: string[] = [];
  const check = (rules: CSSRuleList) => {
    for (const rule of rules) {
      if (rule instanceof CSSMediaRule && rule.conditionText.includes('(hover: hover)')) continue;
      if (rule instanceof CSSStyleRule && rule.selectorText.includes(':hover')) unguarded.push(rule.selectorText);
      if ('cssRules' in rule) check((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of document.styleSheets) check(sheet.cssRules);
  expect(unguarded).toEqual([]);
});

it('caps a phone sheet at its backdrop while the browser updates the viewport height', () => {
  activateMedium('(max-width: 900px)');
  const style = styleOf('<div class="sheet-backdrop"><aside class="sheet"></aside></div>', '.sheet');
  expect(style.maxHeight).toContain('100%');
});

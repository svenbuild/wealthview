// Design rule check: no shadows and no CSS gradients in any web stylesheet or in the inline styles of components and
// pages (the soft fill under a chart line is drawn on the canvas and is allowed). Only the styles a user can pick draw
// with them, in styles/looks.css, every rule of it under the attribute of its style, and their small pictures in the settings. Corner radii must come from the
// radius tokens of styles/tokens.css (or be 0), so every page uses the same few corner sizes. Colors are written
// only in styles/tokens.css and, for the asset colors, components/coins.ts: everything else uses the tokens (no hex,
// rgb() or hsl() values). Every font size is one of the type scale tokens (--font-*), so no page grows its own sizes.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const WEB_SRC = join(__dirname, '..');
const TOKENS_FILE = join(WEB_SRC, 'styles', 'tokens.css');
const LOOKS_FILE = join(WEB_SRC, 'styles', 'looks.css');
/** Where shadows and gradients may stand. */
const SHADOW_FILES = [LOOKS_FILE, join(WEB_SRC, 'pages', 'settings', 'settings.css')];
/** The only files that may write colors as hex values. */
const COLOR_FILES = [TOKENS_FILE, join(WEB_SRC, 'components', 'coins.ts')];

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'mock' ? [] : sourceFiles(path);
    return /\.(css|tsx?)$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : [];
  });
}

const withoutComments = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '');

/** Names of the radius tokens defined in a stylesheet (outside comments), e.g. `--radius-small`. */
function radiusTokens(text: string): string[] {
  const code = withoutComments(text);
  return [...code.matchAll(/(--radius-[a-z]+)\s*:/g)].map((match) => match[1]!);
}

/** A radius value is allowed when every part of it is 0 or one of the tokens. */
function allowedRadius(value: string, tokens: string[]): boolean {
  const plain = value.replace(/^['"]|['"]$/g, '').trim();
  return plain.split(/[\s/]+/).every((part) => /^(0(px)?|inherit)$/.test(part) || tokens.some((token) => part === `var(${token})`));
}

/** Shadows, gradients and corner radii not taken from the tokens in a style text. */
function styleProblems(text: string, tokens: string[]): string[] {
  const problems: string[] = [];
  if (/box-shadow|boxShadow|text-shadow|textShadow/i.test(text)) problems.push('shadow');
  if (/(?:^|[^a-z])(?:repeating-)?(?:linear|radial|conic)-gradient\s*\(/i.test(text)) problems.push('gradient');
  // The whole value up to ; , or } (also across lines), in any letter case, also after a quoted React style key.
  for (const match of text.matchAll(/(border(?:-[a-z]+)*-radius|border[A-Z]\w*Radius|borderRadius)['"]?\s*:\s*([^;,}]+)/gi)) {
    const value = match[2]!.trim();
    if (!allowedRadius(value, tokens)) problems.push(`${match[1]}: ${value}`);
  }
  return problems;
}

/**
 * Whether every block of a stylesheet is closed where it should be: a missing "}" silently nests all later rules
 * (CSS nesting), so the browser drops them.
 */
function balancedBraces(css: string): boolean {
  let depth = 0;
  for (const char of withoutComments(css).replace(/'[^']*'|"[^"]*"/g, '')) {
    if (char === '{') depth++;
    if (char === '}') depth--;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/** Hex colors (#abc, #aabbcc, #aabbccdd) in a style or script text, outside comments. */
function hexColors(text: string): string[] {
  const code = withoutComments(text).replace(/^\s*\/\/.*$/gm, '');
  return [...code.matchAll(/#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z_-])/gi)].map((match) => match[0]);
}

/**
 * Raw rgb()/rgba()/hsl()/hsla() colors in a style or script text, outside comments. A color built at run time from a
 * token (`rgba(${red}, ...)` for the canvas) is not a raw color.
 */
function functionColors(text: string): string[] {
  const code = withoutComments(text).replace(/^\s*\/\/.*$/gm, '');
  return [...code.matchAll(/(?<![\w-])(?:rgba?|hsla?)\([^)]*\)/gi)].map((match) => match[0]).filter((color) => !color.includes('${'));
}

/** Font sizes that are not a type scale token: `font-size: 13px`, `fontSize: 13` (a calc() on tokens is allowed). */
function fontSizeProblems(text: string): string[] {
  const code = withoutComments(text);
  const problems: string[] = [];
  for (const match of code.matchAll(/font-size\s*:\s*([^;}]+)/gi)) {
    const value = match[1]!.trim();
    if (!/^var\(--font-[a-z0-9-]+\)$/.test(value) && !/^calc\(var\(--[a-z0-9-]+\)/.test(value) && value !== 'inherit') problems.push(`font-size: ${value}`);
  }
  for (const match of code.matchAll(/fontSize['"]?\s*:\s*([^,}]+)/g)) problems.push(`fontSize: ${match[1]!.trim()}`);
  return problems;
}

describe('design rules', () => {
  const tokens = ['--radius-small', '--radius-medium'];

  it('finds shadows, gradients and corner radii not taken from the tokens', () => {
    expect(styleProblems('.a { box-shadow: 0 0 2px red; }', tokens)).toEqual(['shadow']);
    expect(styleProblems('.a { BOX-SHADOW: 0 0 2px red; }', tokens)).toEqual(['shadow']);
    expect(styleProblems('.a { background: linear-gradient(red, blue); }', tokens)).toEqual(['gradient']);
    expect(styleProblems('.a { background: repeating-radial-gradient(red, blue); }', tokens)).toEqual(['gradient']);
    expect(styleProblems('const fill = ctx.createLinearGradient(0, 0, 0, 100);', tokens)).toEqual([]);
    expect(styleProblems('.a { border-radius: 4px; }', tokens)).toEqual(['border-radius: 4px']);
    expect(styleProblems('.a { border-top-left-radius: 50%; }', tokens)).toEqual(['border-top-left-radius: 50%']);
    expect(styleProblems('.a { border-radius: var(--radius-huge); }', tokens)).toEqual(['border-radius: var(--radius-huge)']);
    expect(styleProblems('style={{ borderRadius: 6 }}', tokens)).toEqual(['borderRadius: 6']);
    expect(styleProblems('.a { border-radius: 0; } .b { border: 1px solid; }', tokens)).toEqual([]);
    expect(styleProblems('.a { border-radius: var(--radius-small) 0 0 var(--radius-small); }', tokens)).toEqual([]);
    expect(styleProblems('.a { border-top-left-radius: var(--radius-medium); }', tokens)).toEqual([]);
    expect(styleProblems('.a { border-radius: inherit; }', tokens)).toEqual([]);
    expect(styleProblems('.a { border-radius: var(--radius-small)\n    4px; }', tokens)).toEqual(['border-radius: var(--radius-small)\n    4px']);
    expect(styleProblems('.a { BORDER-RADIUS: 4px; }', tokens)).toEqual(['BORDER-RADIUS: 4px']);
    expect(styleProblems("style={{ 'borderRadius': 6 }}", tokens)).toEqual(['borderRadius: 6']);
    expect(radiusTokens(':root { --radius-small: 4px; /* --radius-old: 2px; */ }')).toEqual(['--radius-small']);
    expect(styleProblems("style={{ borderRadius: 'var(--radius-small)' }}", tokens)).toEqual([]);
  });

  it('no web stylesheet, component or page uses a shadow, a gradient or a corner radius outside the tokens', () => {
    const tokenFile = readFileSync(TOKENS_FILE, 'utf8');
    const definedTokens = radiusTokens(tokenFile);
    expect(definedTokens.length).toBeGreaterThan(0);
    const files = sourceFiles(WEB_SRC);
    expect(files.some((path) => path.endsWith('ui.css'))).toBe(true);
    const problems = files.flatMap((path) => styleProblems(readFileSync(path, 'utf8'), definedTokens).filter((problem) => !(SHADOW_FILES.includes(path) && /^(shadow|gradient)$/.test(problem))).map((problem) => `${path}: ${problem}`));
    expect(problems).toEqual([]);
  });

  it('a style changes nothing where it is not picked', () => {
    const css = withoutComments(readFileSync(LOOKS_FILE, 'utf8')).replace(/@keyframes[^{]*\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, '');
    const selectors = [...css.matchAll(/([^{}]+)\{/g)].map((match) => match[1]!.trim()).filter((selector) => !selector.startsWith('@'));
    expect(selectors.length).toBeGreaterThan(100);
    // The glass has parts of its own that are drawn only with it.
    expect(selectors.filter((selector) => !/^(:root\[data-style|\.glass-)/.test(selector))).toEqual([]);
  });

  it('every stylesheet closes its blocks', () => {
    expect(balancedBraces('.a { color: red; } @media (x) { .b { top: 0; } }')).toBe(true);
    expect(balancedBraces('b { font-weight: 700;\n.c { color: red; }')).toBe(false);
    expect(balancedBraces(".a::after { content: '}'; } /* { */")).toBe(true);
    const open = sourceFiles(WEB_SRC).filter((path) => path.endsWith('.css') && !balancedBraces(readFileSync(path, 'utf8')));
    expect(open).toEqual([]);
  });

  it('finds hex colors outside comments', () => {
    expect(hexColors('.a { color: #8fd3c7; border-color: #FFF; }')).toEqual(['#8fd3c7', '#FFF']);
    expect(hexColors("style={{ color: '#11223344' }}")).toEqual(['#11223344']);
    expect(hexColors('/* #123456 */ .a { color: var(--text); }\n// #abc\n<a href="#top">')).toEqual([]);
    expect(hexColors('<Link to="/assets#holdings">')).toEqual([]);
  });

  it('writes colors only in the tokens and the asset colors', () => {
    const problems = sourceFiles(WEB_SRC)
      .filter((path) => !COLOR_FILES.includes(path))
      .flatMap((path) => {
        const text = readFileSync(path, 'utf8');
        return [...hexColors(text), ...functionColors(text)].map((color) => `${path}: ${color}`);
      });
    expect(problems).toEqual([]);
  });

  it('finds raw rgb and hsl colors and font sizes outside the type scale', () => {
    expect(functionColors('.a { background: rgba(0, 0, 0, 0.6); color: hsl(10 20% 30%); }')).toEqual(['rgba(0, 0, 0, 0.6)', 'hsl(10 20% 30%)']);
    expect(functionColors('/* rgb(1, 2, 3) */ .a { color: var(--text); }')).toEqual([]);
    expect(fontSizeProblems('.a { font-size: 13px; } .b { font-size: var(--font-sm); } .c { font-size: calc(var(--icon-size) * 0.4); }')).toEqual(['font-size: 13px']);
    expect(fontSizeProblems('style={{ fontSize: 12 }}')).toEqual(['fontSize: 12']);
  });

  it('takes every font size from the type scale', () => {
    const problems = sourceFiles(WEB_SRC)
      .filter((path) => path !== TOKENS_FILE)
      .flatMap((path) => fontSizeProblems(readFileSync(path, 'utf8')).map((problem) => `${path}: ${problem}`));
    expect(problems).toEqual([]);
  });

  it('radius tokens are defined only in styles/tokens.css', () => {
    const others = sourceFiles(WEB_SRC).filter((path) => path !== TOKENS_FILE && radiusTokens(readFileSync(path, 'utf8')).length > 0);
    expect(others).toEqual([]);
  });
});

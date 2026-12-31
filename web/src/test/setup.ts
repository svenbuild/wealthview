// Setup of the web tests (jsdom). jsdom has no matchMedia, ResizeObserver, canvas and Path2D; uPlot needs them. Charts are drawn for
// real only in the screenshot run (Chromium); here they get a quiet no-op 2D context and Path2D.
import { cleanup, configure } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { forgetAnswers } from '../api/cache';
import { setCurrencyCodes } from '../components/format';
import { setAmountsHidden } from '../components/privacy';

// findBy/waitFor wait up to 5 s instead of 1 s: the full suite runs many files in parallel and a page can be slow then.
configure({ asyncUtilTimeout: 5000 });

if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      // Tests run without motion: every number and page is there at once.
      matches: query.includes('prefers-reduced-motion'),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}

// Every browser has these, jsdom does not: elements have no size and no place in it, so there is nothing to do.
if (!('ResizeObserver' in globalThis)) {
  class NoopResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, { ResizeObserver: NoopResizeObserver });
}
Element.prototype.scrollIntoView ??= () => {};
Element.prototype.setPointerCapture ??= () => {};
// jsdom only has a stub that logs an error.
window.scrollTo = () => {};

/** A 2D context that accepts every call and property. */
function noopContext(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const values = new Map<PropertyKey, unknown>([['canvas', canvas]]);
  return new Proxy({} as CanvasRenderingContext2D, {
    get: (_target, key) => {
      if (values.has(key)) return values.get(key);
      if (key === 'measureText') return () => ({ width: 0 });
      if (key === 'createLinearGradient') return () => ({ addColorStop() {} });
      return () => undefined;
    },
    set: (_target, key, value) => {
      values.set(key, value);
      return true;
    },
  });
}

HTMLCanvasElement.prototype.getContext = function getContext(this: HTMLCanvasElement) {
  return noopContext(this);
} as unknown as HTMLCanvasElement['getContext'];

if (!('Path2D' in globalThis)) {
  class NoopPath2D {
    addPath() {}
    arc() {}
    arcTo() {}
    bezierCurveTo() {}
    closePath() {}
    ellipse() {}
    lineTo() {}
    moveTo() {}
    quadraticCurveTo() {}
    rect() {}
    roundRect() {}
  }
  Object.assign(globalThis, { Path2D: NoopPath2D });
}

// The mixed display mode's currency codes are a module switch the currency provider sets while rendering: every test
// starts without them.
afterEach(() => setCurrencyCodes(false));
// Kept answers (api/cache.ts) are module state: every test starts without them.
afterEach(() => forgetAnswers());
// Registered last, so it runs first of these: what a test rendered goes before the state it was rendered with.
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  setAmountsHidden(false);
});

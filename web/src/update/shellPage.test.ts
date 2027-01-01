// The page inside the APK (web/android/shell-web/index.html): asking for the address of the server, and "No connection".
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error: it brings no types.
import { JSDOM } from 'jsdom';
import { afterEach, expect, it, vi } from 'vitest';

const PAGE = readFileSync(join(import.meta.dirname, '../../android/shell-web/index.html'), 'utf8');

type Answer = { problem?: string; to?: string };
let page: { window: Window } | undefined;
afterEach(() => page?.window.close());

/** The page with a phone whose servers answer as in `servers`; an address that is not in it does not answer. */
function open(search: string, servers: Record<string, Answer> = {}, phone: { address?: string; camera?: boolean; code?: string } = {}) {
  const saved: string[] = [];
  const asked: string[] = [];
  const nativePromise = vi.fn(async (_plugin: string, method: string, options: { address: string }) => {
    if (method === 'state') return { address: phone.address, camera: phone.camera ?? true };
    if (method === 'scan') return { text: phone.code };
    if (method === 'save') return void saved.push(options.address);
    asked.push(options.address);
    return { address: options.address, ...(servers[options.address] ?? { problem: 'unreachable' }) };
  });
  const bridge = { postMessage: vi.fn<(message: string) => void>(), onmessage: undefined as ((event: { data: string }) => void) | undefined };
  page = new JSDOM(PAGE, {
    url: `https://localhost/index.html${search}`,
    runScripts: 'dangerously',
    pretendToBeVisual: true,
    // The clock and timers of the test, so it can turn them forward.
    beforeParse: (window: Window) => void Object.assign(window, { Capacitor: { nativePromise }, androidBridge: bridge, Date, setTimeout: (...args: Parameters<typeof setTimeout>) => setTimeout(...args), clearTimeout: (id: number) => clearTimeout(id) }),
  });
  const at = <T extends HTMLElement>(id: string) => page!.window.document.getElementById(id) as T;
  return {
    at,
    saved,
    asked,
    bridge,
    problem: () => at('problem').textContent,
    connect: async (address: string) => {
      at<HTMLInputElement>('address').value = address;
      at('connect').click();
      await vi.waitFor(() => expect(at<HTMLButtonElement>('connect').disabled).toBe(false));
    },
  };
}

const HERE: Answer = {};

it.each([
  ['wealth.example.org', 'https://wealth.example.org'],
  ['  Wealth.Example.org/settings?x=1#y ', 'https://wealth.example.org'],
  ['https://wealth.example.org:8443/', 'https://wealth.example.org:8443'],
  ['http://wealth.example.org', 'https://wealth.example.org'],
  ['[FD00:0::1]:8443', 'https://[fd00::1]:8443'],
  ['münchen.example', 'https://xn--mnchen-3ya.example'],
])('%s goes to %s, with https and without a question', async (typed, address) => {
  const app = open('?setup', { [address]: HERE });
  await app.connect(typed);
  expect(app.saved).toEqual([address]);
  expect(app.at('open').hidden).toBe(true);
});

it('without https it warns first, and goes back or on', async () => {
  const app = open('?setup', { 'https://192.168.1.10:8080': { problem: 'no_https' }, 'http://192.168.1.10:8080': HERE });
  await app.connect('192.168.1.10:8080');
  expect(app.asked).toEqual(['https://192.168.1.10:8080', 'http://192.168.1.10:8080']);
  expect(app.at('open').hidden).toBe(false);
  expect(app.at('open-address').textContent).toBe('192.168.1.10:8080');
  expect(app.saved).toEqual([]);
  app.at('open-no').click();
  expect(app.at('setup').hidden).toBe(false);
  await app.connect('192.168.1.10:8080');
  app.at('open-yes').click();
  expect(app.saved).toEqual(['http://192.168.1.10:8080']);
});

it('never gives up https by itself: not when asked for, and not because of a certificate', async () => {
  const servers = { 'https://nas.lan': { problem: 'certificate' }, 'http://nas.lan': HERE };
  const app = open('?setup', servers);
  await app.connect('nas.lan');
  expect(app.asked).toEqual(['https://nas.lan']);
  expect(app.problem()).toContain('does not trust the certificate of nas.lan');
  await app.connect('https://nas.lan');
  expect(app.asked).toEqual(['https://nas.lan', 'https://nas.lan']);
  expect(app.at('open').hidden).toBe(true);
  // Asked for in so many words: the warning comes.
  await app.connect('http://nas.lan');
  expect(app.at('open').hidden).toBe(false);
});

it.each([
  ['', {}, 'That is not a valid address'],
  ['my server', {}, 'That is not a valid address'],
  ['ftp://nas.lan', {}, 'That is not a valid address'],
  ['https://me:secret@nas.lan', {}, 'That is not a valid address'],
  ['nas.lan', {}, 'the same network? Some addresses need a port'],
  ['nas.lan:8080', {}, 'nas.lan:8080 is not responding'],
  ['nas.lan', { 'https://nas.lan': { problem: 'unknown_name' } }, 'nas.lan was not found'],
  ['nas.lan', { 'https://nas.lan': { problem: 'offline' } }, 'is offline'],
  // Of the two tries the one that says more.
  ['nas.lan', { 'http://nas.lan': { problem: 'other' } }, 'it is not WealthView'],
  ['nas.lan', { 'https://nas.lan': { problem: 'down' } }, 'is not running'],
  ['wealth.example.org', { 'http://wealth.example.org': { problem: 'public' } }, 'is not responding'],
  ['http://wealth.example.org', { 'http://wealth.example.org': { problem: 'public' } }, 'use https'],
  ['nas.lan', { 'https://nas.lan': { problem: 'server_old' } }, 'too old for this app'],
])('"%s" with %o says "%s"', async (typed, servers, text) => {
  const app = open('?setup', servers as Record<string, Answer>);
  await app.connect(typed);
  expect(app.problem()).toContain(text);
  expect(app.at('problem').hidden).toBe(false);
  expect(app.saved).toEqual([]);
});

it('fills in the address a server moved to, and leaves the choice', async () => {
  const app = open('?setup', { 'https://example.org': { problem: 'moved', to: 'https://www.example.org' }, 'https://www.example.org': HERE });
  await app.connect('https://example.org');
  expect(app.saved).toEqual([]);
  expect(app.at<HTMLInputElement>('address').value).toBe('https://www.example.org');
});

it('connects with the code from Settings', async () => {
  const app = open('?setup', { 'https://wealth.example.org': HERE }, { code: 'https://wealth.example.org' });
  await vi.waitFor(() => expect(app.at('scan').hidden).toBe(false));
  app.at('scan').click();
  await vi.waitFor(() => expect(app.saved).toEqual(['https://wealth.example.org']));
});

it('says when a photo shows no code, and nothing when there was no photo', async () => {
  const empty = open('?setup', {}, { code: '' });
  empty.at('scan').click();
  await vi.waitFor(() => expect(empty.problem()).toContain('No code found'));
  page!.window.close();
  const back = open('?setup', {}, { code: undefined });
  back.at('scan').click();
  await vi.waitFor(() => expect(back.at<HTMLButtonElement>('scan').disabled).toBe(false));
  expect(back.problem()).toBe('');
});

it('offers no code on a phone without a camera, and shows the address so far', async () => {
  const app = open('?setup', {}, { camera: false, address: 'https://wealth.example.org' });
  await vi.waitFor(() => expect(app.at<HTMLInputElement>('address').value).toBe('https://wealth.example.org'));
  expect(app.at('scan').hidden).toBe(true);
});

it('says why there is no connection, and offers another server only where it can be changed', () => {
  const app = open('?wealth.example.org');
  expect(app.at('down').hidden).toBe(false);
  expect(app.at('setup').hidden).toBe(true);
  expect(app.at('change').hidden).toBe(false);
  app.bridge.onmessage!({ data: JSON.stringify({ callbackId: 'why', data: { address: 'https://wealth.example.org', problem: 'certificate_date' } }) });
  expect(app.at('why').textContent).toContain('out of date');
  app.at('change').click();
  expect(app.bridge.postMessage.mock.calls.map(([message]) => JSON.parse(message))).toMatchObject([{ pluginId: 'Server', methodName: 'why' }, { pluginId: 'Server', methodName: 'change' }]);
  page!.window.close();
  expect(open('').at('change').hidden).toBe(true);
});

it('opens by itself once WealthView answers, and does not flicker when its page still fails', () => {
  vi.useFakeTimers();
  try {
    const app = open('?wealth.example.org');
    const back = vi.spyOn(page!.window.history, 'back').mockReturnValue();
    page!.window.history.pushState(null, '');
    const answer = (problem?: string) => app.bridge.onmessage!({ data: JSON.stringify({ callbackId: 'why', data: { address: 'https://wealth.example.org', problem } }) });
    answer('unreachable');
    expect(app.bridge.postMessage).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    expect(app.bridge.postMessage).toHaveBeenCalledTimes(2);
    expect(back).not.toHaveBeenCalled();
    answer();
    expect(back).toHaveBeenCalledTimes(1);
    answer();
    expect(back).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(31_000);
    answer();
    expect(back).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

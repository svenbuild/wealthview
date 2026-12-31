// Addresses the user names: a name that points somewhere else a moment later leads nowhere new.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { askJson } from '../ai/request';
import { fakeMailServer, MAILBOX, PASSWORD, resolveTxt } from '../connectors/raiffeisen/mailTesting';
import { countBankMails } from '../connectors/raiffeisen/mailbox';

const names = vi.hoisted(() => ({ answers: [] as { address: string; family: number }[][], asked: 0 }));
vi.mock('node:dns/promises', () => ({ lookup: async () => names.answers[Math.min(names.asked++, names.answers.length - 1)] }));
const at = (address: string) => ({ address, family: address.includes(':') ? 6 : 4 });
afterEach(() => Object.assign(names, { answers: [], asked: 0 }));

const ask = (address: string, allowPrivate: boolean) => askJson(address, { headers: {}, body: {}, allowPrivate, timeoutMs: 2000 });
const count = (port: number, ca: string, allowPrivate: boolean) => countBankMails({ address: MAILBOX, password: PASSWORD, host: 'localhost', port }, { allowPrivate, ca, resolveTxt }, new AbortController().signal);

it('a name is looked up once, and that address is used', async () => {
  const hosts: string[] = [];
  const server = createServer((request, response) => {
    hosts.push(request.headers.host!);
    response.end('{"ok":true}');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  // Nobody listens at the second one.
  names.answers = [[at('127.0.0.1')], [at('127.0.0.2')]];
  expect(await ask(`http://ai.example:${port}/v1`, true)).toEqual({ status: 200, body: { ok: true } });
  expect([hosts, names.asked]).toEqual([[`ai.example:${port}`], 1]);
  server.close();

  const mail = await fakeMailServer();
  names.asked = 0;
  expect(await count(mail.port, mail.ca, true)).toBe(0);
  expect(names.asked).toBe(1);
  await mail.close();
});

it('goes on with the next address of a name when the first is not reached', async () => {
  const server = createServer((_request, response) => response.end('{"ok":true}'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const mail = await fakeMailServer();
  names.answers = [[at('::1'), at('127.0.0.1')]];
  expect(await ask(`http://ai.example:${(server.address() as AddressInfo).port}/v1`, true)).toEqual({ status: 200, body: { ok: true } });
  expect(await count(mail.port, mail.ca, true)).toBe(0);
  server.close();
  await mail.close();
});

it('one address of the own network among public ones is enough to refuse the name', async () => {
  const mail = await fakeMailServer();
  for (const own of ['127.0.0.1', '192.168.1.4', '::1', 'fd00::1', '::ffff:10.0.0.1', '64:ff9b::a00:1']) {
    names.answers = [[at('93.184.216.34'), at(own)]];
    await expect(ask('https://ai.example/v1', false)).rejects.toThrow('no server in the internet');
    await expect(count(mail.port, mail.ca, false)).rejects.toThrow('no server in the internet');
  }
  expect(mail.state.commands).toEqual([]);
  await mail.close();
});

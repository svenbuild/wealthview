import { describe, expect, it } from 'vitest';
import { isHomeHost } from './homeHost';

describe('isHomeHost', () => {
  it.each(['localhost', 'nas', 'NAS.local', 'wealth.fritz.box', 'nas.tail1234.ts.net', 'wealth.home.arpa', '192.168.1.20', '10.0.0.4', '172.20.1.1', '100.100.1.2', '127.0.0.1', '[::1]', '[fd12:3456::1]', 'fe80::1'])('%s lies at home', (host) => {
    expect(isHomeHost(host)).toBe(true);
  });
  it.each(['wealth.example.com', 'local.example.com', '93.184.216.34', '172.32.0.1', '100.128.0.1', '1.10.0.1', '[2a02:1234::5]', 'notlocal.org', '10.0.0.4.example.com'])('%s does not', (host) => {
    expect(isHomeHost(host)).toBe(false);
  });
});

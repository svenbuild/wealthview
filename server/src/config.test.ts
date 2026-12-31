import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_ALLOWED_HOSTS, DEMO_NOW, loadConfig } from './config';

describe('loadConfig', () => {
  it('reads the environment, empty secret paths become null', () => {
    const config = loadConfig({ WV_DATA_DIR: '/srv/wv', WV_MASTER_KEY_FILE: '', WV_COINGECKO_KEY_FILE: '', WV_PORT: '9000' });
    expect(config.demo).toBe(false);
    expect(config.dbPath).toBe(join(resolve('/srv/wv'), 'wealthview.db'));
    expect(config.masterKeyFile).toBeNull();
    expect(config.coingeckoKeyFile).toBeNull();
    expect(config.trustProxy).toBe(false);
    expect(config.port).toBe(9000);
    expect(config.allowedHosts).toEqual(DEFAULT_ALLOWED_HOSTS);
  });

  it('checks the port', () => {
    expect(loadConfig({ WV_PORT: '' }).port).toBe(8080);
    expect(() => loadConfig({ WV_PORT: 'abc' })).toThrow(/WV_PORT/);
    expect(() => loadConfig({ WV_PORT: '70000' })).toThrow(/WV_PORT/);
  });

  it('takes addresses, networks and range names as proxies and names the setting when it is none of them', () => {
    expect(loadConfig({ WV_TRUST_PROXY: ' 172.18.0.5, 10.0.0.0/8,fd00::/8 ,uniquelocal' }).trustProxy).toBe('172.18.0.5,10.0.0.0/8,fd00::/8,uniquelocal');
    for (const value of ['true', 'caddy', '172.18.0.0/40', '1', '10.0.0.0/8/8']) expect(() => loadConfig({ WV_TRUST_PROXY: value }), value).toThrow(/WV_TRUST_PROXY must be the IP address/);
  });

  it('wants full addresses', () => {
    expect(loadConfig({ WV_PUBLIC_URL: 'https://wealth.example.com/app/' }).publicUrl).toBe('https://wealth.example.com');
    expect(() => loadConfig({ WV_PUBLIC_URL: 'wealth.example.com' })).toThrow(/WV_PUBLIC_URL is "wealth.example.com", but must be a full address/);
    expect(() => loadConfig({ WV_ESPLORA_URL: 'nas:3002/api' })).toThrow(/WV_ESPLORA_URL is .* but must be a full address/);
  });

  it('names the source code, or that of a changed app', () => {
    expect(loadConfig({}).sourceUrl).toMatch(/^https:\/\/github\.com\/.+\/wealthview$/);
    expect(loadConfig({ WV_SOURCE_URL: 'https://git.example.org/my/wealthview' }).sourceUrl).toBe('https://git.example.org/my/wealthview');
    expect(() => loadConfig({ WV_SOURCE_URL: 'javascript:alert(1)' })).toThrow(/WV_SOURCE_URL/);
  });

  it('demo mode uses demo.db and a fixed clock', () => {
    const config = loadConfig({ WV_DATA_DIR: '/srv/wv', WV_DEMO: '1' });
    expect(config.dbPath).toBe(join(resolve('/srv/wv'), 'demo.db'));
    expect(config.now().toISOString()).toBe(DEMO_NOW);
  });

  it('adds self-hosted hosts, which may also use plain http', () => {
    const config = loadConfig({ WV_ESPLORA_URL: 'http://192.168.1.10:3002/api', WV_EXTRA_HOSTS: 'explorer.lan', WV_COINGECKO_KEY_FILE: '/run/secrets/coingecko_key' });
    expect(config.plainHttpHosts).toEqual(['explorer.lan', '192.168.1.10:3002']);
    expect(config.allowedHosts).toEqual([...DEFAULT_ALLOWED_HOSTS, 'explorer.lan', '192.168.1.10:3002']);
    expect(config.coingeckoKeyFile).toBe('/run/secrets/coingecko_key');
  });
});

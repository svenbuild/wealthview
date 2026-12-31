import { describe, expect, it } from 'vitest';
import { createConsoleLogger } from './server';

describe('console logger', () => {
  it('redacts single-line and multiline secrets in the message and in data', () => {
    const pem = '-----BEGIN PRIVATE KEY-----\nMC4CAQAwBQYDK2VwBCIEIExampleOnlyNotARealKey00000000000000\n-----END PRIVATE KEY-----';
    const lines: string[] = [];
    const log = createConsoleLogger(() => [pem, 'api-key-123456'], (line) => lines.push(line));
    log.error(`failed with ${pem}`, { key: pem, nested: { apiKey: 'api-key-123456' }, url: 'https://api.etherscan.io/v2/api?apikey=XYZ' });
    const output = lines.join('');
    expect(output).not.toContain('ExampleOnly');
    expect(output).not.toContain('api-key-123456');
    expect(output).not.toContain('XYZ');
    expect(JSON.parse(output).level).toBe('error');
  });

  it('logs errors, BigInt and circular data without throwing, and keeps its own fields', () => {
    const lines: string[] = [];
    const log = createConsoleLogger(() => ['secret-value-1'], (line) => lines.push(line));
    const error = Object.assign(new Error('bad secret-value-1'), { code: 'ECONNRESET' });
    log.error('sync failed', { error, count: 10n, level: 'fake', toJSON: () => 'gone' });
    const first = JSON.parse(lines[0]!);
    expect(Object.keys(first).slice(0, 3)).toEqual(['time', 'level', 'message']);
    expect(first.message).toBe('sync failed');
    expect(first.error).toEqual({ name: 'Error', message: 'bad [redacted]', code: 'ECONNRESET' });
    expect(first.count).toBe('10');
    expect(first.level).toBe('error');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => log.warn('loop', { circular })).not.toThrow();
    expect(JSON.parse(lines[1]!)).toMatchObject({ message: 'loop', dataDropped: true });
  });

  it('ignores a __proto__ key and survives a throwing getter in data', () => {
    const lines: string[] = [];
    const log = createConsoleLogger(() => [], (line) => lines.push(line));
    const sneaky = JSON.parse('{"__proto__": {"toJSON": "x"}, "note": "kept"}') as Record<string, unknown>;
    log.info('first', sneaky);
    const record = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(record).toMatchObject({ level: 'info', message: 'first', note: 'kept' });
    // "__proto__" stayed a plain key; it did not become the record's prototype.
    expect(Object.hasOwn(record, '__proto__')).toBe(true);
    const throwing = Object.defineProperty({}, 'bad', { enumerable: true, get: () => { throw new Error('getter'); } });
    expect(() => log.info('second', throwing)).not.toThrow();
    expect(JSON.parse(lines[1]!)).toMatchObject({ message: 'second', dataDropped: true });
  });
});

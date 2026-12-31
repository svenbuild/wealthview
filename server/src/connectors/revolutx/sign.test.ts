import { generateKeyPairSync, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { loadPrivateKey, signingMessage, signRequest } from './sign';

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

function verifies(signature: string, message: string): boolean {
  return verify(null, Buffer.from(message), publicKey, Buffer.from(signature, 'base64'));
}

describe('Revolut X signing', () => {
  it('signs timestamp + METHOD + path without a query', () => {
    const input = { timestamp: 1746007718237, method: 'get', path: '/api/1.0/balances', query: '' };
    expect(signingMessage(input)).toBe('1746007718237GET/api/1.0/balances');
    const signature = signRequest(loadPrivateKey(pem), input);
    expect(verifies(signature, '1746007718237GET/api/1.0/balances')).toBe(true);
  });

  it('appends the query without "?"', () => {
    const input = {
      timestamp: 1746007718237,
      method: 'GET',
      path: '/api/1.0/transactions',
      query: 'start_date=1704067200000&end_date=1706659199999&cursor=a%2Bb',
    };
    const plain = '1746007718237GET/api/1.0/transactionsstart_date=1704067200000&end_date=1706659199999&cursor=a%2Bb';
    expect(signingMessage(input)).toBe(plain);
    expect(verifies(signRequest(loadPrivateKey(pem), input), plain)).toBe(true);
  });

  it('rejects keys that are not Ed25519 PEM keys', () => {
    expect(() => loadPrivateKey('not a key')).toThrow('not a valid PEM key');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => loadPrivateKey(rsa)).toThrow('must be an Ed25519 key');
  });
});

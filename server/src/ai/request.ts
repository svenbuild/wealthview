// One question to an AI over HTTPS, JSON both ways. Not RateLimitedHttp: the user names the address, so it is looked up once,
// must lie in the internet (unless the operator allows the own network) and is used as it was looked up. No redirects.
import { lookup } from 'node:dns/promises';
import { request as plainRequest } from 'node:http';
import { request as tlsRequest } from 'node:https';
import { connectTo, isPublicAddress } from '../http/publicAddress';

/** `isForUser`: only the user can mend it (key, credit, model). The text is for them and never holds what the AI sent. */
export class AiError extends Error {
  constructor(
    message: string,
    readonly isForUser = false,
  ) {
    super(message);
    this.name = 'AiError';
  }
}

export interface JsonAnswer {
  status: number;
  /** Null when it is no JSON. */
  body: unknown;
}
export interface JsonQuestion {
  headers: Record<string, string>;
  body: object;
  allowPrivate: boolean;
  timeoutMs: number;
}
const MAX_BYTES = 256 * 1024;

export async function askJson(address: string, { headers, body, allowPrivate, timeoutMs }: JsonQuestion): Promise<JsonAnswer> {
  const url = new URL(address);
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Without TLS the key and the words could be read on the way.
  if (url.protocol !== 'https:' && !allowPrivate) throw new AiError('The address must start with https. An AI on the own network has to be allowed on the server first (WV_ALLOW_PRIVATE_SERVERS)', true);
  const found = await lookup(host, { all: true }).catch(() => {
    throw new AiError(`${host} was not found`, true);
  });
  if (!allowPrivate && found.some((item) => !isPublicAddress(item.address))) throw new AiError(`${host} is no server in the internet. An AI on the own network has to be allowed on the server first (WV_ALLOW_PRIVATE_SERVERS)`, true);
  if (url.protocol !== 'https:' && found.some((item) => isPublicAddress(item.address))) throw new AiError('An AI in the internet needs an address with https', true);
  const text = JSON.stringify(body);
  const silent = () => new AiError(`${host} does not answer`);
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? tlsRequest : plainRequest)(
      {
        host,
        agent: false,
        ...connectTo(found),
        port: url.port || undefined,
        path: url.pathname,
        method: 'POST',
        headers: { host: url.host, 'content-type': 'application/json', accept: 'application/json', 'content-length': Buffer.byteLength(text), ...headers },
        signal: AbortSignal.timeout(timeoutMs),
      },
      (response) => {
        const parts: Buffer[] = [];
        let size = 0;
        response.on('data', (part: Buffer) => {
          size += part.length;
          if (size > MAX_BYTES) request.destroy(silent());
          else parts.push(part);
        });
        response.on('error', () => reject(silent()));
        response.on('end', () => {
          let json: unknown = null;
          try {
            json = JSON.parse(Buffer.concat(parts).toString('utf8'));
          } catch {
            // Said by the status, or by an answer that cannot be used.
          }
          resolve({ status: response.statusCode ?? 0, body: json });
        });
      },
    );
    // What the library says could name the address or the key.
    request.on('error', () => reject(silent()));
    // Closed without an answer (an odd status such as 101); does nothing once there was one.
    request.on('close', () => reject(silent()));
    request.end(text);
  });
}

// Packs JSON and text answers (Brotli, else gzip) when the client accepts it. A server at home sends every answer through a
// slow home upload to the proxy, which would pack it only after that hop; packed here, a few KB cross it instead of
// a few hundred. Streams (files, logos) and answers already packed are left alone. A JSON answer the client still holds
// (If-None-Match) is not sent again at all.
import type { FastifyInstance } from 'fastify';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const brotli = promisify(brotliCompress);
const gzipAsync = promisify(gzip);

/** Below this size packing saves less than it costs. */
const MIN_BYTES = 1024;
const PACKABLE = /^(application\/json|text\/)/;

/** The encoding to use for an Accept-Encoding header: the higher q wins, Brotli on a tie; q=0 refuses it. */
export function chooseEncoding(accept: string | undefined): 'br' | 'gzip' | null {
  const weights = new Map<string, number>();
  for (const part of (accept ?? '').split(',')) {
    const [name, ...params] = part.split(';').map((item) => item.trim().toLowerCase());
    if (!name) continue;
    const q = params.find((param) => param.startsWith('q='));
    const weight = q === undefined ? 1 : Number(q.slice(2));
    weights.set(name, Number.isFinite(weight) ? weight : 0);
  }
  const weightOf = (encoding: string) => weights.get(encoding) ?? weights.get('*') ?? 0;
  const br = weightOf('br');
  const gzip = weightOf('gzip');
  if (br <= 0 && gzip <= 0) return null;
  return br >= gzip ? 'br' : 'gzip';
}

/** Whether an If-None-Match header names the tag. Compared weakly: a proxy may add or drop the W/. */
function holdsTag(ifNoneMatch: string | undefined, tag: string): boolean {
  const opaque = (value: string) => value.trim().replace(/^W\//, '');
  return (ifNoneMatch ?? '').split(',').some((value) => opaque(value) === opaque(tag));
}

/** Adds accept-encoding to the Vary header the answer already has. */
function varyOnEncoding(current: unknown): string {
  const values = String(current ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  return values.some((value) => value.toLowerCase() === 'accept-encoding' || value === '*') ? values.join(', ') : [...values, 'accept-encoding'].join(', ');
}

export function registerCompression(app: FastifyInstance): void {
  // One negotiation for everything: the static files (their packed copies) then see only the encoding chosen here, so
  // a refused one (q=0) is never sent. A part of a file (Range) refers to its plain bytes: it gets the plain file.
  app.addHook('onRequest', async (request) => {
    const encoding = request.headers.range === undefined ? chooseEncoding(request.headers['accept-encoding']) : null;
    if (encoding) request.raw.headers['accept-encoding'] = encoding;
    else delete request.raw.headers['accept-encoding'];
  });
  app.addHook('onSend', async (request, reply, payload) => {
    if (typeof payload !== 'string' && !Buffer.isBuffer(payload)) return payload;
    if (reply.hasHeader('content-encoding')) return payload;
    const type = String(reply.getHeader('content-type') ?? '');
    if (!PACKABLE.test(type)) return payload;
    // The answer differs by Accept-Encoding: caches must keep the variants apart (HEAD tells the same).
    reply.header('vary', varyOnEncoding(reply.getHeader('vary')));
    if (request.method === 'GET' && reply.statusCode === 200 && type.startsWith('application/json') && !reply.hasHeader('etag')) {
      // Weak: the same tag for the plain and every packed form of the answer (proxies leave weak tags alone too).
      const tag = `W/"${createHash('sha256').update(payload).digest('base64url')}"`;
      reply.header('etag', tag);
      if (holdsTag(request.headers['if-none-match'], tag)) {
        reply.code(304).removeHeader('content-type');
        return null;
      }
    }
    const size = Buffer.byteLength(payload);
    if (size < MIN_BYTES || request.method === 'HEAD') return payload;
    const encoding = chooseEncoding(request.headers['accept-encoding']);
    if (!encoding) return payload;
    const packed =
      encoding === 'br'
        ? // Quality 5: most of Brotli's gain at a fraction of its top setting's time (the server may have a small CPU).
          await brotli(payload, { params: { [constants.BROTLI_PARAM_QUALITY]: 5, [constants.BROTLI_PARAM_SIZE_HINT]: size } })
        : await gzipAsync(payload, { level: 6 });
    reply.header('content-encoding', encoding);
    reply.removeHeader('content-length');
    return packed;
  });
}

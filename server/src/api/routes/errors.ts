// Error answers of the route plugins: { error, message }. Errors with a 4xx statusCode
// (RequestError, Fastify's own validation errors) keep their message; anything else is a logged 500 without details.
import type { FastifyInstance } from 'fastify';
import type { Db } from '../../db/db';
import { getSource, type SourceRow } from '../../db/repo/sources';
import { isDiskFull } from '../../startError';
import { RequestError } from '../../sync/index';

const CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  413: 'payload_too_large',
  415: 'unsupported_media_type',
  429: 'too_many_requests',
};

export function useErrorAnswers(app: FastifyInstance): void {
  app.setErrorHandler((error: { statusCode?: number; message: string }, request, reply) => {
    if (isDiskFull(error)) {
      request.log.error(error);
      return reply.code(507).send({ error: 'disk_full', message: 'The server\'s disk is full, so nothing was saved. Free up some space and try again.' });
    }
    const status = error.statusCode ?? 500;
    if (status < 400 || status >= 500) {
      request.log.error(error);
      return reply.code(500).send({ error: 'internal_error', message: 'Internal server error' });
    }
    const message = status === 413 ? 'This file is too big' : error.message;
    return reply.code(status).send({ error: CODES[status] ?? 'bad_request', message });
  });
}

export function sourceOr404(db: Db, sourceId: string): SourceRow {
  const source = getSource(db, sourceId);
  if (!source) throw new RequestError(404, 'Unknown source');
  return source;
}

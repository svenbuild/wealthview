import type { FastifyReply, FastifyRequest } from 'fastify';

/** The answer for an address that does not exist; a closed setup route gives the same one (auth/setup.ts). */
export const notFound = (request: FastifyRequest, reply: FastifyReply) =>
  reply.code(404).send({ error: 'not_found', message: `${request.method} ${request.url} not found` });

// Logging in without https. The Origin header says how the browser itself opened the page, whatever proxies are in
// between, and every login is a POST, which always carries it. Over plain http a browser drops Secure cookies, so in the
// home network the session gets a cookie without that flag. An address of the internet is refused before the password is
// looked at: everybody on the way could read it and the numbers.
import { isHomeHost } from '@wealthview/shared';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** How the page that sent this request was opened: `http` at home, `refused` over http from anywhere else, else `https`. */
export function openedOver(request: FastifyRequest): 'https' | 'http' | 'refused' {
  const url = URL.parse(request.headers.origin ?? '');
  if (url?.protocol !== 'http:') return 'https';
  return isHomeHost(url.hostname) ? 'http' : 'refused';
}

/** Sends the refusal and returns true when the password would travel readable through the internet. */
export function refusesPlainHttp(request: FastifyRequest, reply: FastifyReply): boolean {
  if (openedOver(request) !== 'refused') return false;
  void reply.code(400).send({
    error: 'needs_https',
    message: 'This address is not encrypted, so the password could be read on the way. Open WealthView over https, or at its address in your home network.',
  });
  return true;
}

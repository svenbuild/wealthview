// Coin logos from the server's cache (server/src/logos): the list for the app, and the files themselves.
import type { FastifyPluginAsync } from 'fastify';
import { createReadStream } from 'node:fs';
import { API_ROUTES, buildPath, LOGO_MAX_BYTES, type LogosResponse } from '@wealthview/shared';
import { listAssets } from '../../db/repo/assets';
import { cachedLogos, logoFile } from '../../logos/index';
import { issuerMark } from '../../logos/issuers';
import { ownLogoFile, ownLogos } from '../../logos/own';
import { dropLogo, pickedLogo, pickedLogos, pickLogo } from '../../logos/picked';
import { defineRoute } from '../define';
import type { ApiDeps } from '../index';
import { useErrorAnswers } from './errors';

/** The cached logos by symbol: the address of each one's files; of a fund or share who issues it (LogosResponse). */
export function logoAddresses(deps: Pick<ApiDeps, 'db' | 'config'>): LogosResponse['logos'] {
  const ids = cachedLogos(deps.db, deps.config);
  const own = ownLogos(deps.config);
  // An empty name (a symbol two different held coins share) stays empty: the app shows a letter circle.
  const marks = listAssets(deps.db).flatMap((asset): [string, string][] => {
    const mark = issuerMark(asset, own.map((item) => item.name));
    return mark ? [[asset.symbol.toUpperCase(), mark]] : [];
  });
  return Object.fromEntries([...Object.entries(ids).map(([symbol, id]): [string, string] => [symbol, id && buildPath(API_ROUTES.logo.path, { file: id })]), ...marks, ...own.map(({ name, file, version }): [string, string] => [`OWN:${name.toUpperCase()}`, `${buildPath(API_ROUTES.ownLogo.path, { file })}?v=${version}`]), ...pickedLogos(deps.db)]);
}

export const logosRoutes: FastifyPluginAsync<ApiDeps> = async (app, deps) => {
  useErrorAnswers(app);

  defineRoute(app, 'logos', async () => ({ logos: logoAddresses(deps) }));

  defineRoute(app, 'ownLogo', async (request, reply) => {
    const own = ownLogoFile(deps.config, request.params.file);
    if (!own) return reply.code(404).send({ error: 'not_found', message: 'No such logo' });
    // An SVG opened by itself loads and runs nothing.
    reply.header('content-type', own.type).header('cache-control', 'private, max-age=604800').header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    return reply.send(createReadStream(own.path));
  });

  defineRoute(
    app,
    'pickLogo',
    async (request) => {
      await pickLogo(deps.db, request.body ?? {});
      return { logos: logoAddresses(deps) };
    },
    // As text it is a third longer.
    { bodyLimit: Math.ceil(LOGO_MAX_BYTES * 1.4) + 1024 },
  );

  defineRoute(app, 'dropLogo', async (request) => {
    dropLogo(deps.db, request.params.target);
    return { logos: logoAddresses(deps) };
  });

  defineRoute(app, 'pickedLogo', async (request, reply) => {
    const picture = pickedLogo(deps.db, request.params.target, Number(request.query.size) || 0);
    if (!picture) return reply.code(404).send({ error: 'not_found', message: 'No such logo' });
    reply.header('content-type', 'image/webp').header('cache-control', 'private, max-age=604800').header('x-content-type-options', 'nosniff');
    return reply.send(picture as never);
  });

  defineRoute(app, 'logo', async (request, reply) => {
    const path = logoFile(deps.config, request.params.file);
    if (!path) return reply.code(404).send({ error: 'not_found', message: 'No such logo' });
    // A logo of a coin never changes its file name; a week in the browser's own cache (private: behind the login).
    reply.header('content-type', 'image/webp').header('cache-control', 'private, max-age=604800').header('x-content-type-options', 'nosniff');
    return reply.send(createReadStream(path));
  });
};

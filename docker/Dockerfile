# One image: Fastify serves the API and the static web build. Build from the repo root:
#   docker build -f docker/Dockerfile -t wealthview .
#
# No compiler toolchain: better-sqlite3 ships prebuilt binaries for linux x64 and arm64 and has no install script,
# so nothing is compiled from source. --ignore-scripts keeps it that way for every other package too.

# The build output is plain JavaScript, so it is made once on the machine that builds (also for an arm64 image).
FROM --platform=$BUILDPLATFORM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
RUN npm ci --ignore-scripts
COPY . .
# Also bundles the backup and restore tools (server/dist/backup.js, restore.js) for `docker compose run`.
# Source maps stay out of the image.
RUN npm run build && find server/dist web/dist -name '*.map' -delete

# Production dependencies of the server only.
FROM node:24-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY web/package.json web/
# better-sqlite3 brings its C source and binaries for 8 platforms: only the binary of this one stays. More or less than one
# file left (renamed upstream) stops the build.
# The packages are the biggest layer. With fixed file times and without npm's own list (it holds the app version) the layer is
# byte for byte the same in every release with the same packages and base image, so an update does not download it again.
RUN npm ci --omit=dev --workspace=server --ignore-scripts && \
    (cd node_modules/better-sqlite3 && rm -rf deps src binding.gyp && \
      find prebuilds -type f ! -name "linux-$(node -p process.arch).node" -delete && [ "$(ls prebuilds | wc -l)" = 1 ]) && \
    rm node_modules/.package-lock.json && mkdir -p /out/app && mv node_modules /out/app/ && \
    find /out -exec touch -h -d 2020-01-01T00:00:00Z {} +

FROM node:24-slim
WORKDIR /app
ENV NODE_ENV=production \
    WV_DATA_DIR=/data \
    WV_HOST=0.0.0.0 \
    WV_PORT=8080
# With the folder app itself: its time is part of the layer too.
COPY --from=deps /out/ /
COPY package.json ./
COPY server/package.json server/
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/web/dist web/dist
COPY docker/healthcheck.mjs ./
# The commands of docs/INSTALL.md: docker compose exec wealthview wv <command>.
COPY --chmod=755 docker/wv /usr/local/bin/wv
RUN mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8080
# The first start may seed the demo database, hence the generous start period.
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD ["node", "healthcheck.mjs"]
CMD ["node", "server/dist/main.js"]

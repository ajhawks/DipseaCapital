# syntax=docker/dockerfile:1
#
# Production image (S4.6): one container serves the API and the built client on
# one origin. Used by Render (render.yaml) and by CI (`docker build`).
#
#   docker build -t voe .
#   docker run --rm -p 8080:10000 --env-file <file> voe     (see docs/deploy-render.md)
#
# Node 22 LTS, matching CI and local development.
ARG NODE_IMAGE=node:22-bookworm-slim

# ── build: install everything, compile shared → server + client, drop dev deps ──
FROM ${NODE_IMAGE} AS build
WORKDIR /app

# Manifests first, so the dependency layer is cached until they change.
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --no-audit --no-fund

COPY shared shared
COPY server server
COPY client client
RUN npm run build \
 && npm prune --omit=dev --no-audit --no-fund

# ── runtime: compiled output + production dependencies, non-root ──────────────
FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production \
    PORT=10000 \
    CLIENT_DIST_DIR=/app/client/dist \
    NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /app

COPY --from=build --chown=root:root /app/package.json /app/package-lock.json ./
COPY --from=build --chown=root:root /app/node_modules node_modules
COPY --from=build --chown=root:root /app/shared/package.json shared/package.json
COPY --from=build --chown=root:root /app/shared/dist shared/dist
COPY --from=build --chown=root:root /app/server/package.json /app/server/tsconfig.json server/
COPY --from=build --chown=root:root /app/server/dist server/dist
# Admin tools run from the Render shell / one-off jobs:
#   npm run user --workspace=server -- add name@dipseacapital.com --admin
#   npm run audit:verify --workspace=server
# They run TypeScript through tsx, so they need the server source too.
COPY --from=build --chown=root:root /app/server/src server/src
COPY --from=build --chown=root:root /app/server/scripts/user-admin.mts /app/server/scripts/audit-verify.mts server/scripts/
COPY --from=build --chown=root:root /app/client/package.json client/package.json
COPY --from=build --chown=root:root /app/client/dist client/dist

# Files are owned by root and read-only to the app; it runs as the unprivileged
# `node` user from the base image and writes nothing to disk (state is in Postgres).
USER node
EXPOSE 10000
# Exec form: node is PID 1 and receives SIGTERM directly for a graceful stop.
CMD ["node", "server/dist/index.js"]

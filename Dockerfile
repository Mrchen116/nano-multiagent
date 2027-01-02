# syntax=docker/dockerfile:1.7

ARG NODE_VERSION=24.22.3
ARG PNPM_VERSION=11.7.0
ARG PREVIOUS_IM_IMAGE=prod-deps

FROM node:${NODE_VERSION}-bookworm-slim AS builder
ARG PNPM_VERSION
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_ENABLE_STRICT=0 \
    CI=true
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

WORKDIR /src

# Copy workspace manifests first for deterministic dependency caching.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY apps/im-server/package.json apps/im-server/package.json
COPY apps/node/package.json apps/node/package.json
COPY packages/channels/package.json packages/channels/package.json
COPY packages/dsh-integration/package.json packages/dsh-integration/package.json
COPY packages/dsh-trajectory-viewer/package.json packages/dsh-trajectory-viewer/package.json
COPY packages/personal-assistant/package.json packages/personal-assistant/package.json
COPY packages/product-contracts/package.json packages/product-contracts/package.json
COPY packages/trajectory-ui/package.json packages/trajectory-ui/package.json

# packages/trajectory-ui postinstall materializes its fork sources before build.
COPY packages/trajectory-ui/ packages/trajectory-ui/

RUN pnpm --filter @nano/im-server... --filter @nano/dsh-trajectory-viewer... install --frozen-lockfile

COPY packages/product-contracts/ packages/product-contracts/
COPY apps/im-server/ apps/im-server/
COPY packages/dsh-trajectory-viewer/ packages/dsh-trajectory-viewer/

RUN pnpm --filter @nano/product-contracts build \
  && pnpm --filter @nano/im-server build \
  && pnpm --filter @nano/trajectory-ui build \
  && pnpm --filter @nano/dsh-trajectory-viewer build

# Build the Web frontend after @nano/product-contracts is compiled.
COPY src/IM/frontend/package.json src/IM/frontend/package-lock.json src/IM/frontend/
RUN npm --prefix src/IM/frontend ci
COPY src/IM/shared/ src/IM/shared/
COPY src/IM/frontend/ src/IM/frontend/
RUN npm --prefix src/IM/frontend run build

FROM node:${NODE_VERSION}-bookworm-slim AS prod-deps
ARG PNPM_VERSION
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0 \
    COREPACK_ENABLE_STRICT=0 \
    CI=true
RUN corepack enable && corepack prepare pnpm@${PNPM_VERSION} --activate

WORKDIR /app
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY apps/im-server/package.json apps/im-server/package.json
COPY apps/node/package.json apps/node/package.json
COPY packages/channels/package.json packages/channels/package.json
COPY packages/dsh-integration/package.json packages/dsh-integration/package.json
COPY packages/dsh-trajectory-viewer/package.json packages/dsh-trajectory-viewer/package.json
COPY packages/personal-assistant/package.json packages/personal-assistant/package.json
COPY packages/product-contracts/package.json packages/product-contracts/package.json
COPY packages/trajectory-ui/package.json packages/trajectory-ui/package.json

# Strip root workspace @deepseek-ai/dsh dependency so runtime contains strictly @nano/im-server + @nano/product-contracts prod deps.
RUN node -e "\
  const fs = require('node:fs'); \
  const pkg = JSON.parse(fs.readFileSync('/app/package.json', 'utf8')); \
  delete pkg.dependencies; \
  fs.writeFileSync('/app/package.json', JSON.stringify(pkg, null, 2) + '\n'); \
  const lock = fs.readFileSync('/app/pnpm-lock.yaml', 'utf8'); \
  const next = lock.replace(/(^importers:\r?\n\r?\n  \.:\r?\n)    dependencies:\r?\n(?:      .*\r?\n)+?(?=    devDependencies:|  [a-zA-Z0-9])/m, '\$1'); \
  if (next === lock) throw new Error('failed to strip root dependencies from pnpm-lock.yaml'); \
  fs.writeFileSync('/app/pnpm-lock.yaml', next); \
" \
  && pnpm --filter @nano/im-server... install --prod --frozen-lockfile \
  && test ! -d /app/node_modules/@deepseek-ai \
  && test -z "$(find /app/node_modules/.pnpm -maxdepth 1 -name '@deepseek-ai+*')"

# Local builds without a previous image use an empty asset directory.
RUN mkdir -p /app/src/IM/frontend/dist/assets
FROM ${PREVIOUS_IM_IMAGE} AS previous-web

FROM node:${NODE_VERSION}-bookworm-slim AS runtime
WORKDIR /app

COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=prod-deps /app/apps/im-server/node_modules ./apps/im-server/node_modules
COPY --from=prod-deps /app/packages/product-contracts/node_modules ./packages/product-contracts/node_modules

COPY --from=builder /src/package.json ./package.json
COPY --from=builder /src/packages/product-contracts/package.json ./packages/product-contracts/package.json
COPY --from=builder /src/packages/product-contracts/lib ./packages/product-contracts/lib
COPY --from=builder /src/apps/im-server/package.json ./apps/im-server/package.json
COPY --from=builder /src/apps/im-server/lib ./apps/im-server/lib
COPY --from=builder /src/apps/im-server/assets ./apps/im-server/assets
COPY --from=builder /src/src/IM/frontend/dist ./src/IM/frontend/dist
# Keep exactly one preceding bundle, never copy its HTML or its own fallback directory.
COPY --from=previous-web /app/src/IM/frontend/dist/assets ./previous-web/assets
ENV IM_PREVIOUS_FRONTEND_DIST_DIR=/app/previous-web
COPY --from=builder /src/packages/dsh-trajectory-viewer/dist ./packages/dsh-trajectory-viewer/dist

RUN mkdir -p /data/uploads && chown -R node:node /data

USER node

ENV NODE_ENV=production \
    IM_HOST=0.0.0.0 \
    IM_PORT=8011 \
    IM_DB_PATH=/data/im_service.sqlite3 \
    IM_UPLOAD_DIR=/data/uploads \
    IM_PUBLIC_URL=http://localhost:8011 \
    IM_FRONTEND_DIST_DIR=/app/src/IM/frontend/dist \
    IM_TRAJECTORY_DIST_DIR=/app/packages/dsh-trajectory-viewer/dist

EXPOSE 8011
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.IM_PORT||'8011')+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["node", "/app/apps/im-server/lib/main.js"]
CMD ["serve"]

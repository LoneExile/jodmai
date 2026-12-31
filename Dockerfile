FROM node:26.15.1-alpine AS build
RUN npm install --global pnpm@12.30.1
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json packages/core/
COPY packages/providers/package.json packages/providers/
COPY packages/server/package.json packages/server/
COPY packages/web/package.json packages/web/
COPY packages/worker/package.json packages/worker/
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.base.json LICENSE NOTICE ./
COPY scripts/licences.mjs scripts/
COPY packages packages
RUN pnpm build

FROM node:26.15.1-alpine
LABEL org.opencontainers.image.title="Jodmai" \
  org.opencontainers.image.licenses="Apache-2.0" \
  org.opencontainers.image.authors="LoneExile" \
  org.opencontainers.image.source="https://github.com/LoneExile/jodmai"
WORKDIR /app
# The notices of what the bundles carry are at web/third-party.txt.
COPY LICENSE NOTICE ./
# The bundles carry their dependencies: no node_modules in the image.
COPY --from=build /app/dist dist
COPY --from=build /app/packages/web/dist web
# Made-up mail to try it with: jodmai import /app/demo
COPY test/corpus/demo demo
RUN printf '#!/bin/sh\nexec node /app/dist/cli.js "$@"\n' > /usr/local/bin/jodmai \
  && chmod 755 /usr/local/bin/jodmai \
  && mkdir /data && chown node:node /data \
  && rm -rf /usr/local/lib/node_modules /usr/local/bin/npm /usr/local/bin/npx
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 WEB_DIR=/app/web DATA_DIR=/data
USER node
EXPOSE 3000
VOLUME /data
HEALTHCHECK --interval=10s --timeout=3s --start-period=30s \
  CMD wget -q -O /dev/null http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "dist/server.js"]

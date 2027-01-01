FROM oven/bun:1.4.5 AS bun
FROM node:24-bookworm-slim AS build
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /sendock
COPY . .
# Reinstall only the two process dependency trees. Preserve Bun's relative
# workspace links, the compiled dashboard and the reviewed migration journal.
RUN bun install --frozen-lockfile && bun run build && \
    rm -rf node_modules */*/node_modules && \
    bun install --frozen-lockfile --production --filter @sendock/server --filter @sendock/worker-app && \
    mkdir /runtime && \
    cp -a --parents LICENSE node_modules apps/dashboard/dist packages/database/migrations \
      packages/*/dist packages/*/package.json packages/*/node_modules \
      apps/server/dist apps/runtime/dist apps/worker/dist \
      apps/server/package.json apps/runtime/package.json apps/worker/package.json \
      apps/server/node_modules apps/runtime/node_modules apps/worker/node_modules /runtime && \
    rm -f /runtime/apps/*/dist/*.tsbuildinfo /runtime/packages/*/dist/*.tsbuildinfo && \
    rm -rf /root/.bun /sendock/node_modules

FROM node:24-bookworm-slim
WORKDIR /sendock
ENV NODE_ENV=production
COPY --from=build /runtime/ ./
USER node
CMD ["node","apps/server/dist/index.js"]

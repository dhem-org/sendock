FROM oven/bun:1.4.5 AS bun
FROM node:24-bookworm-slim
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /sendock
COPY . .
RUN --mount=type=cache,target=/root/.bun/install/cache bun install --frozen-lockfile && bun run build
USER node
CMD ["node","apps/server/dist/index.js"]

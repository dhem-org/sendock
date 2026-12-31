FROM oven/bun:1.4.5 AS bun
FROM node:24-bookworm-slim
COPY --from=bun /usr/local/bin/bun /usr/local/bin/bun
WORKDIR /sendock
COPY . .
RUN bun install --frozen-lockfile && bun run build && rm -rf /root/.bun/install/cache
USER node
CMD ["node","apps/server/dist/index.js"]

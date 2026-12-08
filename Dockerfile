FROM node:24-bookworm-slim

RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates git \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY src ./src
COPY public ./public
COPY fixture ./fixture
COPY licenses ./licenses
RUN npm run build

ENV NODE_ENV=production \
    PORT=10000 \
    ARCHITECTURE_DATA_DIR=/tmp/repoatlas \
    ARCHITECTURE_WORKERS=1 \
    ARCHITECTURE_WORKER_HEAP_MB=192 \
    ARCHITECTURE_GRAPH_CACHE_LIMIT=1

EXPOSE 10000
USER node
CMD ["node", "src/server.mjs"]

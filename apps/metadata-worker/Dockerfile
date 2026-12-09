FROM oven/bun:1.4.4-debian AS prune

WORKDIR /workspace
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun add -g turbo@2.9.14
COPY . .
RUN turbo prune @partyroom/metadata-worker --docker

FROM oven/bun:1.4.4-debian AS application

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter @partyroom/metadata-worker
COPY --from=prune /workspace/out/full/ ./
RUN bun build apps/metadata-worker/src/server.ts apps/metadata-worker/src/inference.ts --target=bun --outdir=/out --minify

FROM ollama/ollama:0.40.11
RUN apt-get update && apt-get install -y --no-install-recommends curl util-linux && rm -rf /var/lib/apt/lists/*
COPY --from=application /usr/local/bin/bun /usr/local/bin/bun
COPY --from=application /out/ /workspace/
ENV HOST=0.0.0.0 PORT=4500 OLLAMA_MODELS=/models
EXPOSE 4500
ENTRYPOINT ["bun", "/workspace/server.js"]

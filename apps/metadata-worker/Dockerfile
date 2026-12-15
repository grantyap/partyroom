FROM oven/bun:1.4.4-debian AS prune

WORKDIR /workspace
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun add -g turbo@2.9.14
COPY package.json bun.lock turbo.json ./
COPY packages ./packages
COPY apps/metadata-worker ./apps/metadata-worker
RUN turbo prune @partyroom/metadata-worker --docker

FROM oven/bun:1.4.4-debian AS application

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --production --filter @partyroom/metadata-worker
COPY --from=prune /workspace/out/full/ ./
RUN bun build apps/metadata-worker/src/server.ts apps/metadata-worker/src/inference.ts --target=bun --outdir=/out --minify

FROM ollama/ollama:0.40.11

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl util-linux

COPY --from=oven/bun:1.4.4-debian /usr/local/bin/bun /usr/local/bin/bun
COPY --from=application /out/ /workspace/
ENV HOST=0.0.0.0 PORT=4500 OLLAMA_MODELS=/models
EXPOSE 4500
ENTRYPOINT ["bun", "/workspace/server.js"]

FROM ghcr.io/convex/convex-backend:2cbcf8179207eb4521360e6d81ebee5e7abbfa07 AS convex

FROM oven/bun:1.4.4-debian AS prune

WORKDIR /workspace
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun add -g turbo@2.9.14
COPY package.json bun.lock turbo.json ./
COPY packages ./packages
RUN turbo prune @partyroom/backend --docker

FROM oven/bun:1.4.4-debian

COPY --from=convex /convex/generate_key /usr/local/bin/generate_key

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --filter @partyroom/backend

COPY tsconfig.json ./
COPY --from=prune /workspace/out/full/ ./
RUN bun run --cwd packages/backend check-types

COPY scripts/workflow-drain.ts ./scripts/workflow-drain.ts
COPY scripts/deploy-convex.sh /usr/local/bin/deploy-convex
COPY scripts/run-workflow-drain.sh /usr/local/bin/run-workflow-drain

WORKDIR /workspace/packages/backend
ENTRYPOINT ["deploy-convex"]

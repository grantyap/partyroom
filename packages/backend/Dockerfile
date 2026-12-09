FROM ghcr.io/convex/convex-backend:2cbcf8179207eb4521360e6d81ebee5e7abbfa07 AS convex

FROM oven/bun:1.4.4-debian AS prune

WORKDIR /workspace
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun add -g turbo@2.9.14
COPY . .
RUN turbo prune @partyroom/backend --docker

FROM oven/bun:1.4.4-debian

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --filter @partyroom/backend

COPY --from=prune /workspace/out/full/ ./
COPY tsconfig.json ./
COPY scripts/workflow-drain.ts ./scripts/workflow-drain.ts
RUN bunx tsc --noEmit -p packages/backend/convex/tsconfig.json
COPY scripts/deploy-convex.sh /usr/local/bin/deploy-convex
COPY scripts/run-workflow-drain.sh /usr/local/bin/run-workflow-drain
COPY --from=convex /convex/generate_key /usr/local/bin/generate_key

WORKDIR /workspace/packages/backend
ENTRYPOINT ["deploy-convex"]

FROM oven/bun:1.4.4-debian AS prune

WORKDIR /workspace
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun add -g turbo@2.9.14
COPY package.json bun.lock turbo.json ./
COPY packages ./packages
COPY apps/web ./apps/web
RUN turbo prune web --docker

FROM oven/bun:1.4.4-debian AS build

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --filter web

COPY tsconfig.json ./
COPY --from=prune /workspace/out/full/ ./
ARG ORIGIN
ARG PUBLIC_CONVEX_URL
ARG PUBLIC_CONVEX_SITE_URL
ARG PUBLIC_FEEDBACK_FORM_URL
RUN if [ -z "$PUBLIC_CONVEX_URL" ] || [ -z "$PUBLIC_CONVEX_SITE_URL" ] || [ -z "$PUBLIC_FEEDBACK_FORM_URL" ]; then \
      echo "PUBLIC_CONVEX_URL, PUBLIC_CONVEX_SITE_URL, and PUBLIC_FEEDBACK_FORM_URL are required" >&2; exit 1; \
    fi \
    && bun run --cwd apps/web build

FROM oven/bun:1.4.4-debian

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --production --filter web

COPY --from=build /workspace/apps/web/build ./build

ENV HOST=0.0.0.0 \
    PORT=3000 \
    NODE_ENV=production
EXPOSE 3000

CMD ["bun", "build/index.js"]

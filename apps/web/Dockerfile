FROM oven/bun:1.4.4-debian AS prune

WORKDIR /workspace
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun add -g turbo@2.9.14
COPY . .
RUN turbo prune web --docker

FROM oven/bun:1.4.4-debian AS build

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --filter web

COPY --from=prune /workspace/out/full/ ./
COPY tsconfig.json ./
ARG ORIGIN
ARG PUBLIC_CONVEX_URL
ARG PUBLIC_CONVEX_SITE_URL
ARG PUBLIC_FEEDBACK_FORM_URL
RUN if [ -z "$PUBLIC_CONVEX_URL" ] || [ -z "$PUBLIC_CONVEX_SITE_URL" ] || [ -z "$PUBLIC_FEEDBACK_FORM_URL" ]; then \
      echo "PUBLIC_CONVEX_URL, PUBLIC_CONVEX_SITE_URL, and PUBLIC_FEEDBACK_FORM_URL are required" >&2; exit 1; \
    fi
ENV ORIGIN=$ORIGIN \
    PUBLIC_CONVEX_URL=$PUBLIC_CONVEX_URL \
    PUBLIC_CONVEX_SITE_URL=$PUBLIC_CONVEX_SITE_URL \
    PUBLIC_FEEDBACK_FORM_URL=$PUBLIC_FEEDBACK_FORM_URL
RUN bun run --cwd apps/web build

FROM oven/bun:1.4.4-debian

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter web

COPY --from=build /workspace/apps/web/build ./build

ENV HOST=0.0.0.0 \
    PORT=3000 \
    NODE_ENV=production
EXPOSE 3000

CMD ["bun", "build/index.js"]

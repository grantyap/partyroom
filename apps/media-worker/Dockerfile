FROM debian:trixie-slim AS media-tools

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl unzip

ARG TARGETARCH
ARG DENO_VERSION=2.8.1

RUN case "$TARGETARCH" in \
      amd64) \
        deno_target=x86_64-unknown-linux-gnu; \
        deno_sha256=2d7bb6195226ac832e0bf7109a115f0af65ee69ac797a4bbde5b27a06cc242d9 ;; \
      arm64) \
        deno_target=aarch64-unknown-linux-gnu; \
        deno_sha256=67e9df91870fd0af700df924173e3009ea7ff6956e2c3c3bb86065d6070d0fd6 ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && deno_archive="deno-${deno_target}.zip" \
    && curl -fsSL \
      "https://github.com/denoland/deno/releases/download/v${DENO_VERSION}/${deno_archive}" \
      -o "/tmp/${deno_archive}" \
    && echo "${deno_sha256}  /tmp/${deno_archive}" | sha256sum -c - \
    && mkdir -p /out \
    && unzip -q "/tmp/${deno_archive}" -d /tmp/deno \
    && install -m 0755 /tmp/deno/deno /out/deno \
    && rm -rf "/tmp/${deno_archive}" /tmp/deno

# Keep yt-dlp on releases/latest: extractor fixes must ship without a source change.
# Never pin yt-dlp to a version or checksum.
RUN case "$TARGETARCH" in \
      amd64) yt_dlp_asset=yt-dlp_linux ;; \
      arm64) yt_dlp_asset=yt-dlp_linux_aarch64 ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && mkdir -p /out \
    && curl -fsSL \
      "https://github.com/yt-dlp/yt-dlp/releases/latest/download/${yt_dlp_asset}" \
      -o /tmp/yt-dlp \
    && install -m 0755 /tmp/yt-dlp /out/yt-dlp \
    && rm -f /tmp/yt-dlp

FROM oven/bun:1.4.4-debian AS prune

WORKDIR /workspace
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun add -g turbo@2.9.14
COPY package.json bun.lock turbo.json ./
COPY packages ./packages
COPY apps/media-worker ./apps/media-worker
RUN turbo prune @partyroom/media-worker --docker

FROM oven/bun:1.4.4-debian AS application

WORKDIR /workspace
COPY --from=prune /workspace/out/json/ ./
RUN --mount=type=cache,target=/root/.bun/install/cache,sharing=locked \
    bun install --frozen-lockfile --production --filter @partyroom/media-worker
COPY --from=prune /workspace/out/full/ ./
RUN bun build apps/media-worker/src/server.ts \
      --target=bun \
      --outfile=/out/server.js \
      --minify


FROM oven/bun:1.4.4-debian

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl ffmpeg

COPY --from=media-tools /out/deno /usr/local/bin/deno
COPY --from=media-tools /out/yt-dlp /usr/local/bin/yt-dlp

WORKDIR /workspace
COPY --from=application /out/server.js ./server.js

ENV HOST=0.0.0.0 \
    PORT=4100 \
    WORK_DIR=/work

EXPOSE 4100

CMD ["bun", "server.js"]

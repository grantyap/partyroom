FROM beveradb/audio-separator:latest AS dependencies

USER root
ENV UV_LINK_MODE=copy

WORKDIR /workspace/apps/stem-worker
# Mount dependency metadata only; local source changes must not reinstall third-party packages.
RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    --mount=type=bind,source=packages/activity-worker-python/pyproject.toml,target=/workspace/packages/activity-worker-python/pyproject.toml \
    --mount=type=bind,source=apps/stem-worker/pyproject.toml,target=/workspace/apps/stem-worker/pyproject.toml \
    --mount=type=bind,source=apps/stem-worker/uv.lock,target=/workspace/apps/stem-worker/uv.lock \
    uv venv --system-site-packages \
    && uv sync --frozen --no-dev --no-install-project --no-install-package partyroom-activity-worker


FROM beveradb/audio-separator:latest

USER root
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl

WORKDIR /workspace/apps/stem-worker
COPY --from=dependencies /workspace/apps/stem-worker/.venv ./.venv

# Install local workspace package above the reusable third-party environment layer.
RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    --mount=type=bind,source=packages/activity-worker-python/pyproject.toml,target=/workspace/packages/activity-worker-python/pyproject.toml \
    --mount=type=bind,source=packages/activity-worker-python/partyroom_activity_worker,target=/workspace/packages/activity-worker-python/partyroom_activity_worker \
    --mount=type=bind,source=apps/stem-worker/pyproject.toml,target=/workspace/apps/stem-worker/pyproject.toml \
    --mount=type=bind,source=apps/stem-worker/uv.lock,target=/workspace/apps/stem-worker/uv.lock \
    uv sync --frozen --no-dev --no-editable --no-install-project --link-mode=copy
COPY apps/stem-worker/app ./app

ENV PATH="/workspace/apps/stem-worker/.venv/bin:$PATH" \
    HOST=0.0.0.0 \
    PORT=4200 \
    WORK_DIR=/work \
    MODEL_DIR=/models

EXPOSE 4200

ENTRYPOINT []
CMD ["python3", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "4200"]

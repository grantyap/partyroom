FROM python:3.12-slim-trixie AS dependencies

# Keep parallel CUDA wheel downloads within the build host’s bandwidth.
ENV UV_LINK_MODE=copy \
    UV_CONCURRENT_DOWNLOADS=4 \
    UV_HTTP_CONNECT_TIMEOUT=60 \
    UV_HTTP_TIMEOUT=300

WORKDIR /workspace/apps/lyrics-worker
ARG PYTORCH_ACCELERATOR=cpu
# Mount dependency metadata only; local source changes must not reinstall CUDA.
RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    --mount=type=bind,source=packages/activity-worker-python/pyproject.toml,target=/workspace/packages/activity-worker-python/pyproject.toml \
    --mount=type=bind,source=apps/lyrics-worker/pyproject.toml,target=/workspace/apps/lyrics-worker/pyproject.toml \
    --mount=type=bind,source=apps/lyrics-worker/uv.lock,target=/workspace/apps/lyrics-worker/uv.lock \
    uv sync --frozen --no-dev --no-install-project --no-install-package partyroom-activity-worker --extra "${PYTORCH_ACCELERATOR}"


FROM python:3.12-slim-trixie

RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt/lists,sharing=locked \
    rm -f /etc/apt/apt.conf.d/docker-clean \
    && apt-get update \
    && apt-get install -y --no-install-recommends curl ffmpeg libsndfile1

WORKDIR /workspace/apps/lyrics-worker
COPY --from=dependencies /workspace/apps/lyrics-worker/.venv ./.venv
ARG PYTORCH_ACCELERATOR=cpu

# Install local code above the reusable third-party environment layer.
RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    --mount=type=bind,source=packages/activity-worker-python/pyproject.toml,target=/workspace/packages/activity-worker-python/pyproject.toml \
    --mount=type=bind,source=packages/activity-worker-python/partyroom_activity_worker,target=/workspace/packages/activity-worker-python/partyroom_activity_worker \
    --mount=type=bind,source=apps/lyrics-worker/pyproject.toml,target=/workspace/apps/lyrics-worker/pyproject.toml \
    --mount=type=bind,source=apps/lyrics-worker/uv.lock,target=/workspace/apps/lyrics-worker/uv.lock \
    uv sync --frozen --no-dev --no-editable --no-install-project --link-mode=copy --extra "${PYTORCH_ACCELERATOR}"
COPY apps/lyrics-worker/app ./app

ENV PATH="/workspace/apps/lyrics-worker/.venv/bin:$PATH" \
    HF_HOME=/models \
    PORT=4300 \
    WORK_DIR=/work

EXPOSE 4300
CMD ["python3", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "4300"]

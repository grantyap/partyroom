# Shared AMD ROCm 6.4 PyTorch runtime for stem-worker and lyrics-worker.
# Keeps the ~15.3 GB torch + pytorch-triton-rocm layer deduplicated across both
# workers and across retained deploys, and declares no build ARGs so host env
# changes never invalidate the ROCm base cache.

FROM python:3.12-slim-trixie AS rocm-base

ENV UV_LINK_MODE=copy \
    UV_CONCURRENT_DOWNLOADS=4 \
    UV_HTTP_CONNECT_TIMEOUT=60 \
    UV_HTTP_TIMEOUT=300

RUN apt-get update \
    && apt-get install -y --no-install-recommends curl ffmpeg libsndfile1 \
    && rm -rf /var/lib/apt/lists/*

RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv pip install --system --no-deps \
      --index-url https://download.pytorch.org/whl/rocm6.4 \
      torch==2.9.1+rocm6.4 pytorch-triton-rocm==3.5.1


FROM python:3.12-slim-trixie AS stem-dependencies

ENV UV_LINK_MODE=copy \
    UV_CONCURRENT_DOWNLOADS=4 \
    UV_HTTP_CONNECT_TIMEOUT=60 \
    UV_HTTP_TIMEOUT=300

RUN apt-get update \
    && apt-get install -y --no-install-recommends build-essential \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /workspace/apps/stem-worker
COPY packages/activity-worker-python/pyproject.toml /workspace/packages/activity-worker-python/pyproject.toml
COPY apps/stem-worker/pyproject.toml apps/stem-worker/uv.lock ./
RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv venv --system-site-packages \
    && uv sync --frozen --no-dev --no-install-project \
      --no-install-package partyroom-activity-worker \
      --no-install-package torch \
      --no-install-package pytorch-triton-rocm \
      --extra amd


FROM rocm-base AS stem-worker

WORKDIR /workspace/apps/stem-worker
COPY --from=stem-dependencies /workspace/apps/stem-worker/.venv ./.venv
COPY packages/activity-worker-python /workspace/packages/activity-worker-python
COPY apps/stem-worker/pyproject.toml apps/stem-worker/uv.lock ./

RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv sync --frozen --no-dev --no-install-project --link-mode=copy \
      --no-install-package torch \
      --no-install-package pytorch-triton-rocm \
      --extra amd
COPY apps/stem-worker/app ./app

ENV PATH="/workspace/apps/stem-worker/.venv/bin:$PATH" \
    HOST=0.0.0.0 \
    PORT=4200 \
    WORK_DIR=/work \
    MODEL_DIR=/models

EXPOSE 4200
CMD ["python3", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "4200"]


FROM python:3.12-slim-trixie AS lyrics-dependencies

ENV UV_LINK_MODE=copy \
    UV_CONCURRENT_DOWNLOADS=4 \
    UV_HTTP_CONNECT_TIMEOUT=60 \
    UV_HTTP_TIMEOUT=300

WORKDIR /workspace/apps/lyrics-worker
COPY packages/activity-worker-python/pyproject.toml /workspace/packages/activity-worker-python/pyproject.toml
COPY apps/lyrics-worker/pyproject.toml apps/lyrics-worker/uv.lock ./
RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv venv --system-site-packages \
    && uv sync --frozen --no-dev --no-install-project \
      --no-install-package partyroom-activity-worker \
      --no-install-package torch \
      --no-install-package pytorch-triton-rocm \
      --extra rocm64


FROM rocm-base AS lyrics-worker

WORKDIR /workspace/apps/lyrics-worker
COPY --from=lyrics-dependencies /workspace/apps/lyrics-worker/.venv ./.venv
COPY packages/activity-worker-python /workspace/packages/activity-worker-python
COPY apps/lyrics-worker/pyproject.toml apps/lyrics-worker/uv.lock ./

RUN --mount=from=ghcr.io/astral-sh/uv:0.11.28,source=/uv,target=/bin/uv \
    --mount=type=cache,target=/root/.cache/uv,sharing=locked \
    uv sync --frozen --no-dev --no-install-project --link-mode=copy \
      --no-install-package torch \
      --no-install-package pytorch-triton-rocm \
      --extra rocm64
COPY apps/lyrics-worker/app ./app

ENV PATH="/workspace/apps/lyrics-worker/.venv/bin:$PATH" \
    HF_HOME=/models \
    PORT=4300 \
    WORK_DIR=/work

EXPOSE 4300
CMD ["python3", "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "4300"]

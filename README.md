# partyroom

This project was created with [Better-T-Stack](https://github.com/AmanVarshney01/create-better-t-stack), a modern TypeScript stack that combines SvelteKit, Convex, and more.

## Features

- **TypeScript** - For type safety and improved developer experience
- **SvelteKit** - Web framework for building Svelte apps
- **TailwindCSS** - Utility-first CSS for rapid UI development
- **Convex** - Reactive backend-as-a-service platform
- **Turborepo** - Optimized monorepo build system

## Getting Started

First, install the dependencies:

```bash
bun install
```

## Branch history

Target all feature and hotfix pull requests at `develop` and use **Rebase and
merge** so `develop` keeps a clean linear history. To release, open a pull
request from `develop` into `main` and merge it with **Create a merge commit**
(enforced on `main` so commit SHAs stay aligned without rewriting `develop`).
Full CI on `main` then gates production deployment. See
[CI and promotion](.github/CI.md#promoting-develop-to-main) for branch rules.

For an issue fully resolved by a PR, put `Closes #123` on its own line in the
PR description (one line per issue, or comma-separated issue numbers). A merged
PR targeting `develop` closes those local issues automatically. Use
`Related to #123` for partial work.

## T3 worktrees

`t3.json` sets `defaultThreadEnvMode: "worktree"` so new T3 threads default to a
separate worktree unless overridden in T3 settings. It runs the **Setup Worktree**
action automatically on creation (`runOnWorktreeCreate: true`).
It requires Bun on PATH and copies `.env`, `apps/web/.env`, and
`packages/backend/.env.local` from `T3CODE_PROJECT_ROOT` (the original checkout)
only when missing. Copies are owner-readable/writable only; existing files and
symlinks are preserved. Missing source files produce a warning; create them using
the examples below before running services. Copies are independent, not synced.

Setup then runs `bun install --frozen-lockfile` inside the worktree. The action sets
`async: false` so T3 waits for it to exit before starting the agent. Rerunning the
action is safe; install failures fail setup. It does not start services, run
`dev:setup`, deploy Convex functions, or install Python dependencies. Keep each
worktree's `node_modules` and Python `.venv` local; do not symlink them between
checkouts. Native worker launchers prepare their Python environments when started.

**Use only one active full development stack and Convex watcher across all
checkouts.** Copied env files still target the same backend, Docker Compose project,
and fixed ports. Native workers also share scratch directories, which the lyrics
worker clears on startup. `dev:setup` changes the shared backend, `dev:down` stops
its containers, and `dev:reset` deletes its data volumes. T3 has no configuration
option to enforce this single-stack restriction. Other worktrees can edit code and
run isolated checks.

## Convex Setup

Create the local environment files:

```bash
cp .env.example .env
cp apps/web/.env.example apps/web/.env
cp packages/backend/.env.example packages/backend/.env.local
```

Generate distinct values for the two secrets in `.env` and
`BETTER_AUTH_SECRET` in `packages/backend/.env.local`. For example:

```bash
openssl rand -hex 32
```

Set up the local Convex backend:

```bash
bun run dev:setup
```

This starts the backend, updates `CONVEX_SELF_HOSTED_ADMIN_KEY` in
`packages/backend/.env.local`, applies the function settings from both that
file and the root `.env`, and pushes the functions. It does not print the admin
key.
Pass `mac`, `nvidia`, or `amd` on a fresh setup for that development mode, for example
`bun run dev:setup mac`. Later runs keep the mode of the existing backend.

Choose the command matching your host's hardware so ML workers run on the GPU rather than CPU:

| Host hardware | First-time setup | Start dev stack | Rebuild images |
| --- | --- | --- | --- |
| Apple Silicon macOS (Metal / MLX) | `bun run dev:setup mac` | `bun run dev:mac` | `bun run dev:mac:build` |
| Linux / WSL 2 with NVIDIA GPU (CUDA) | `bun run dev:setup nvidia` | `bun run dev:nvidia` | `bun run dev:nvidia:build` |
| Linux with AMD GPU (`/dev/kfd` + `/dev/dri`) | `bun run dev:setup amd` | `bun run dev:amd` | `bun run dev:amd:build` |
| CPU-only Docker host | `bun run dev:setup` | `bun run dev` | `bun run dev:build` |

Everything else, including local ports, worker addresses, resource limits, and
model names, has a development default in the Compose files.

Then, run the development server:

```bash
bun run dev
```

This reuses the existing local Docker Compose images, waits for the services to become healthy,
and then starts the Turborepo development tasks. Use `bun run dev:build` when the images need to be
rebuilt; Docker's build cache is still used. The containers, Convex data, and downloaded AI models
remain available between development sessions. The first separation and transcription download
their configured models into the `stem_models` and `lyrics_models` volumes.

### Apple Silicon development

`bun run dev:mac` runs the stem and lyrics workers natively on Apple Silicon. Stem separation uses
MLX on the Metal GPU; startup evaluates a small MLX operation and stops if the GPU is unavailable.
The separation model stays loaded in a persistent child process between jobs, and the worker health
response reports the effective backend and device.

The default stem settings favor local iteration speed while retaining FLAC outputs:

- `STEM_MDX_OVERLAP=0.1` controls the overlap between MDX inference windows. Increase it toward
  `0.25` if a quality comparison reveals boundary artifacts.
- `STEM_MDX_BATCH_SIZE=2` batches MLX inference windows. Reduce it to `1` if memory pressure is high.
- `STEM_WRITE_WORKERS=2` writes the instrumental and vocal FLAC files concurrently.

Docker and NVIDIA modes continue to use `audio-separator`. They reuse one loaded model across jobs
and skip the upstream MDX match-mix transform when its result would otherwise be discarded.

### NVIDIA development

The stem-separation and lyrics workers can use an NVIDIA GPU through Linux CUDA containers. This
mode works on Linux with the NVIDIA Container Toolkit and on Windows with Docker Desktop's WSL 2
backend. On Windows, update the NVIDIA driver and WSL before starting Docker Desktop:

```powershell
wsl --update
```

Verify that Docker can access the GPU before starting Partyroom:

```bash
docker run --rm --gpus all nvidia/cuda:12.8.1-base-ubuntu24.04 nvidia-smi
```

Then start the NVIDIA development mode:

```bash
bun run dev:nvidia
```

Use `bun run dev:nvidia:host` instead to expose the Vite development server on the local network.
Use `bun run dev:nvidia:build` or `bun run dev:nvidia:host:build` to rebuild the Compose images
before starting the corresponding mode.
Both NVIDIA workers validate CUDA during startup and stop rather than silently falling back to CPU.
The lyrics worker defaults to one concurrent activity in this mode to limit GPU memory pressure;
set `LYRICS_WORKER_CONCURRENCY` explicitly to override it.

On small shared hosts, set `LYRICS_DEVICE=cpu` and `LYRICS_CUDA_VISIBLE_DEVICES=-1`
to run lyrics without CUDA. CPU inference uses bfloat16 weights. The NVIDIA overlay
serializes stem and lyric model subprocesses through a shared file lock and releases
the stem model after each job, so their model memory does not overlap.

For an aggregate worker ceiling with Docker's systemd cgroup driver, set
`ML_WORKER_CGROUP_PARENT=partyroom-ml.slice` and install this host unit at
`/etc/systemd/system/partyroom-ml.slice`, then run `systemctl daemon-reload`:

```ini
[Unit]
Description=Partyroom model worker budget
[Slice]
MemoryMax=7G
MemorySwapMax=0
CPUQuota=400%
```

This budget requires at least 10 GiB of Linux RAM, leaving 3 GiB for the web app,
database, other workers, and kernel. Keep individual container limits in place too;
a model exceeding its budget should fail its task without exhausting the host.

The NVIDIA images use CUDA 12.8 PyTorch packages. The host does not need the CUDA toolkit installed,
but its NVIDIA driver must support the container's CUDA runtime. Docker Desktop GPU support on
Windows requires the WSL 2 backend; native Windows containers are not supported by this setup.

### AMD GPU (ROCm / Vulkan) deployment and development

`docker-compose.amd.yaml` is an opt-in Linux overlay verified on Debian 13 with an AMD Ryzen 7
7735HS / Radeon 680M iGPU (`gfx1035`) exposing `/dev/kfd` and `/dev/dri`:

- **`metadata-worker`**: uses the existing `ollama/ollama` image with Vulkan (`METADATA_DEVICE=vulkan`,
  `OLLAMA_VULKAN=1`, `OLLAMA_IGPU_ENABLE=1`) over `/dev/dri` and fails fast if the model loads on CPU.
- **`stem-worker`**: builds the `stem-worker` target of `docker/ml-worker.amd.Dockerfile` (sharing
  the PyTorch ROCm 6.4 base layer with `lyrics-worker`) over `/dev/kfd` and `/dev/dri` and executes
  `.onnx` MDX models on GPU via `onnx2torch` (`STEM_ONNX_RUNTIME=pytorch`, `STEM_USE_AUTOCAST=true`).
- **`lyrics-worker`**: builds the `lyrics-worker` target of `docker/ml-worker.amd.Dockerfile`
  over `/dev/kfd` and `/dev/dri` (`LYRICS_DEVICE=cuda:0`). Set `LYRICS_DEVICE=cpu` and
  `LYRICS_HIP_VISIBLE_DEVICES=-1` to fall back to CPU explicitly.
- **`media-worker` and `annotations-worker`**: remain explicitly CPU-only (video is stream-copied
  without transcoding, and SwiftF0 melody extraction is lightweight CPU inference).

Both ROCm workers run `python3 -m app.amd_check` on startup, executing a small GPU kernel check so
missing `/dev/kfd`, `/dev/dri`, or architecture overrides fail fast instead of crashing mid-job.
RDNA 2 APUs (`gfx1035`) default to `AMD_HSA_OVERRIDE_GFX_VERSION=10.3.0` and
`AMD_MIOPEN_FIND_MODE=FAST`. Override `AMD_HSA_OVERRIDE_GFX_VERSION` for other AMD GPUs if needed.
All three ML workers share the `ml_runtime:/resource-lock` file lock and optional
`ML_WORKER_CGROUP_PARENT` budget, and release stem/lyrics models between jobs by default.

For production / Coolify deployments using the AMD overlay:

```bash
docker compose -f docker-compose.yaml -f docker-compose.amd.yaml up -d --build
```

For local AMD development:

```bash
bun run dev:amd
```

Use `bun run dev:amd:host`, `bun run dev:amd:build`, or `bun run dev:amd:host:build` as in NVIDIA
mode.

To stop the local containers without deleting their data:

```bash
bun run dev:down
```

To stop the containers and permanently reset their local data:

```bash
bun run dev:reset
```

This removes the Convex database and downloaded model volumes. Run
`bun run dev:setup` again (or `bun run dev:setup mac` / `nvidia` / `amd` for that mode)
to generate and save the replacement admin key, restore the function settings,
and push the functions.

Open [http://localhost:5173](http://localhost:5173) in your browser to see the web application.
Your app will connect to the local self-hosted Convex backend automatically.

Client-side transposition uses AudioWorklet, which requires a secure browser context.
Use `localhost` on the development machine, or trusted HTTPS when testing from other
devices. Plain HTTP on a LAN IP address cannot transpose; native playback still works.

### Live vocals

The development stack starts LiveKit on loopback in every accelerator mode.
Use a current Docker Compose with [`!override` support](https://docs.docker.com/reference/compose-file/merge/).
If upgrading, stop any standalone LiveKit container and rerun `bun run dev:setup`
with the current mode. Leaving the three LiveKit values empty in
`packages/backend/.env.local` selects the built-in development server.
Other devices need HTTPS and their own reachable `wss://` endpoint. Set all
three local overrides together when using a different server. Keep the
development server and its public test credentials off the LAN.

Everyone joins muted. **Unmute** publishes the processed voice and **Mute**
releases the input. **Vocals** controls outgoing gain, delay and reverb, plus
local volume for each singer. Use headphones to prevent feedback. **Room settings
→ Use microphone** switches between open and host-only mics and reconnects
everyone muted. Live vocals can arrive late relative to the local backing track.
There is no automated network delay compensation.

With the development server running, use
`E2E_LIVEKIT=1 bun run test:e2e -g "Live vocals"` to test simulated microphones
in Chromium with an isolated Convex backend. The tests check decoded output,
listener volume, mute and host-only permissions. A duet test checks that both
singers receive each other and a third listener receives both streams, using
WebRTC statistics to verify UDP 7882 and TCP 7881 on loopback. To run only
LiveKit for these tests on a machine without a running development stack, use
the following commands from the repository root.

```bash
docker compose --env-file .env.example -p vocals-test -f docker-compose.yaml -f docker-compose.dev.yaml up -d --wait livekit
E2E_LIVEKIT=1 bun run test:e2e -g "Live vocals"
docker compose --env-file .env.example -p vocals-test -f docker-compose.yaml -f docker-compose.dev.yaml down
```

#### Production and Coolify

Live vocals are opt-in. To run the bundled server, enable the `livekit` profile
with `--profile livekit` before `build` and `up` in Coolify's existing Compose
commands. Preserve the project name and accelerator overlay. Route a signaling
hostname to the `livekit` service on internal HTTP port 7880 with WebSocket
support. Configure the following runtime values in Coolify.

| Setting | Value |
| --- | --- |
| `LIVEKIT_URL` | Browser-facing signaling URL, for example `wss://rtc.example.com` |
| `LIVEKIT_API_KEY` | Unique key generated with `openssl rand -hex 16` |
| `LIVEKIT_API_SECRET` | Separate secret generated with `openssl rand -hex 32` |
| `LIVEKIT_NODE_IP` | Public IPv4 address browsers use for media |
| `LIVEKIT_MEDIA_BIND_IP` | Docker host address receiving media, for example the LAN or WireGuard IP. Defaults to loopback |
| `LIVEKIT_SIGNAL_BIND_IP` | Private host address for a signaling proxy outside the Compose network. Defaults to loopback |

If a tunnel connector runs in a separate Docker network, verify its host gateway
address and bind signaling to that private address. Check from the connector
that the LiveKit root responds over HTTP on 7880. Publish only HTTPS and
WebSockets on the public signaling hostname. Keep port 7880 private.

Forward UDP 7882 and TCP 7881 to the same ports on the bind address. See
[LiveKit's firewall guide](https://docs.livekit.io/transport/self-hosting/ports-firewall/).
The deployment job installs the URL and credentials in Convex. Keep the secret
out of the web build. To use an external LiveKit deployment, omit the profile
and set only the URL and credentials. To disable live vocals, remove the profile,
clear all three connection settings and redeploy. Stop any old LiveKit instance
after clients have disconnected.

### Local Stripe and Resend webhooks

Install `cloudflared` once (`brew install cloudflared` on macOS). Set
`DEV_WEBHOOK_TUNNEL=true` in the root `.env`, then run your usual `bun run dev:*`
command. You can also enable it for one run:

```bash
DEV_WEBHOOK_TUNNEL=true bun run dev:mac
```

The shared web launcher starts a Cloudflare Quick Tunnel to the local Convex HTTP
server on port 3211 (or `SITE_PROXY_PORT`) and prints both complete webhook URLs.
It also saves them in `.cache/dev-webhooks.json` while running; use
`cat .cache/dev-webhooks.json` if Turbo's logs have scrolled past them.
Use that origin plus `/stripe/webhook` for the Partyroom Stripe sandbox destination,
and `/resend/webhook` for Resend. Put the signing secrets in the backend `.env.local`
and run `bun run dev:setup` to load them into local Convex. Your frontend and auth
URLs remain local. This does not deploy the branch.

Ctrl-C stops the tunnel with Vite and Caddy. The public URL changes each run, so
update the webhook destinations after restarting. Unset `DEV_WEBHOOK_TUNNEL` or
set it to `false` to disable the tunnel. Missing cloudflared or an exited tunnel
stops the development launcher with an error.

### LAN HTTPS and physical iPhone testing

Install [Caddy](https://caddyserver.com/docs/install) once (`brew install caddy` on macOS).
In macOS System Settings > General > Sharing, set the local hostname to `pmm`
so Bonjour advertises `pmm.local`. Choose another hostname if that name is already taken.
Both devices must be on the same network with Bonjour and device-to-device traffic allowed.

Set `DEV_HTTPS_HOST=pmm.local` in `apps/web/.env` (or the root `.env`), then run any
existing web development command, such as `bun run dev:mac`. Alternatively:

```bash
DEV_HTTPS_HOST=pmm.local bun run dev:mac
```

The web task starts Caddy alongside Vite and provides `https://pmm.local` for the
app and `https://pmm.local:8443` for Convex. Localhost remains available at
`http://localhost:5173`. No IP addresses or manual changes to `PUBLIC_CONVEX_*`
are needed. Startup leaves the backend's canonical `SITE_URL` unchanged and sets
local Convex's `DEV_SITE_URL` to allow the exact HTTPS origin alongside localhost.
Keep the normal Compose ports available and allow Caddy through the host firewall.
Port 5173 must be free; the task fails rather than silently switching ports.

On first startup, Caddy generates a persistent development CA under the ignored
`.cache/dev-https/` directory. The terminal prints the full path of `root.crt`.
AirDrop **only that public certificate** to your iPhone, install its profile,
and enable full trust in Settings > General > About > Certificate Trust Settings.
Never share the CA's private key. This trusts certificates issued by your local CA;
protect its keys and remove the profile when no longer needed.
On the Mac, import the same `root.crt` into Keychain Access and explicitly trust
it for SSL before opening the HTTPS URL in a browser. The dev server trusts it
automatically for its own backend requests; system trust is never changed by the script.

Open `https://pmm.local` in Safari without a certificate warning and sign in
separately from localhost. Test pitch up/down/reset, seeking, pause/resume,
and returning after locking the phone. A changing IP needs no certificate changes.
Do not delete `.cache/dev-https/` unless you intend to replace and re-trust the CA.

Ctrl-C stops Vite and Caddy together; Compose infrastructure remains available.
Unset `DEV_HTTPS_HOST` to return to the ordinary HTTP-only development workflow.
To revoke the extra local authentication origin, run
`bunx convex env remove DEV_SITE_URL --env-file .env.local` from `packages/backend`.
This setup affects development only, not production builds or deployments.

### Local test inbox

Mailpit is opt-in and is never started by the production Compose configuration.
After creating the local `.env` as described above, start it and run the synthetic
receiver check:

```bash
docker compose -f docker-compose.yaml -f docker-compose.dev.yaml --profile mailpit up -d --wait mailpit
python3 scripts/mailpit-smoke.py
```

The inbox and API are at http://127.0.0.1:8025 and SMTP is at
127.0.0.1:1025. From the Compose backend container use `mailpit:8025` or
`mailpit:1025`, not container localhost. SMTP accepts only `.test` recipients;
do not put personal data or real credentials in test messages. No relay or
forwarding is configured. Mail is disposable, limited to 100 messages and one
day, and disappears when the container is removed. Stop and remove just this
service with `docker compose -f docker-compose.yaml -f docker-compose.dev.yaml rm -sf mailpit`.

The check demonstrates local capture only. It does not exercise application auth,
Resend delivery, DNS authentication, or Gmail/Outlook folder placement. The
separately opted-in real delivery check remains in `scripts/production-smoke.md`.

## Coolify

Pull requests and branch pushes run the test and production-image checks described
in [CI setup](.github/CI.md). That guide also lists the remaining configuration
needed to make CI control production releases.

Deploy `docker-compose.yaml` as the production stack and route the `web` service to port `3000`.
Set the web, Convex, Google Form, and Google Sheets values listed in `.env.example` in Coolify before
building; the two `PUBLIC_CONVEX_*` values are build arguments and require a rebuild when changed.
The `backend-deploy` service automatically applies the Convex function environment and deploys the
functions after the backend is healthy. It reads the generated instance credentials from the
persistent `data` volume, so no admin key needs to be copied into Coolify.

Every long-running service has a Compose health check. Web and dashboard probes require a
successful HTTP response; worker probes also require `ok` and `started` to be true. The stem
and lyrics workers have a two-minute startup grace period for Python/accelerator initialization.
These checks verify local service readiness, not successful processing of a media job.

`backend-deploy` and `queue-release` are one-time jobs with `restart: "no"`, which
[Coolify excludes from overall health](https://github.com/coollabsio/coolify/blob/main/app/Traits/CalculatesExcludedStatus.php).
A completed job should show `Exited (0)`. Check their exit codes and deployment logs; a failed
`queue-release` now requires a redeploy or manual rerun rather than retrying indefinitely.
Coolify uses [the health checks in the Compose file](https://coolify.io/docs/applications/builds/docker-compose#health-checks),
so reload the Compose definition and redeploy to apply changes. Run
`bun test scripts/compose-health.test.ts` to verify the probe commands against ready, unready,
malformed, and unavailable HTTP responses.

### GPU build cache

The NVIDIA stem worker and lyrics worker install third-party dependencies in a separate image
layer, before copying local Python source. Changes to worker code reuse that layer; changes to
lockfiles, dependency metadata, accelerator, or base images rebuild it. The shared uv download
cache is locked during installation so concurrent worker builds can reuse completed downloads.
The first build after changing this layout still needs to populate the new layers.

Keep the same Docker builder and preserve its build cache between Coolify deployments. Check
host cleanup policies for `docker builder prune`, `docker buildx prune`, or
`docker system prune --all`; these can discard reusable build layers and download caches.
The runtime model volumes are separate and do not preserve Python dependency build caches.

To confirm reuse, inspect a second deployment with unchanged dependencies: the initial `uv sync`
and the runtime `COPY --from=dependencies .../.venv` should be `CACHED`. An edit to
`packages/activity-worker-python` source should rerun only the local install and subsequent
layers. Read-only host checks include `docker buildx ls` and `docker buildx du`.
Run `python3 scripts/check-worker-build-cache.py` to check this with an isolated source edit
and verify the shared package imports in the resulting stem-worker image. The check uses the
Docker host architecture; Apple silicon does not exercise the x86-only CUDA packages.

If builders are ephemeral, configure registry-backed `cache_from` and `cache_to` for each worker
using your private registry and supported builder. No registry cache is configured here because
its location and credentials depend on the deployment host. See
[Docker cache backends](https://docs.docker.com/build/cache/backends/) and
[uv Docker layer caching](https://docs.astral.sh/uv/guides/integration/docker/#intermediate-layers).

Development commands also merge `docker-compose.dev.yaml`, which disables the containerized `web`
service so Vite continues to run on the host with HMR.

## Project Structure

```
partyroom/
├── apps/
│   ├── media-worker/ # yt-dlp and FFmpeg worker
│   ├── stem-worker/  # Local stem-separation worker
│   ├── lyrics-worker/ # Local transcription and alignment worker
│   └── web/          # Frontend application (SvelteKit)
├── packages/
│   └── backend/      # Convex backend functions and schema
```

## Available Scripts

- `bun run dev`: Start all applications using existing Compose images
- `bun run dev:build`: Rebuild Compose images and start all applications
- `bun run dev:mac`: Start macOS mode using existing Compose images
- `bun run dev:mac:build`: Rebuild Compose images and start macOS mode
- `bun run dev:mac:host`: Start macOS mode and expose Vite on the local network
- `bun run dev:mac:host:build`: Rebuild Compose images and start exposed macOS mode
- `bun run dev:nvidia`: Start NVIDIA mode using existing Compose images
- `bun run dev:nvidia:build`: Rebuild Compose images and start NVIDIA mode
- `bun run dev:nvidia:host`: Start NVIDIA mode and expose Vite on the local network
- `bun run dev:nvidia:host:build`: Rebuild Compose images and start exposed NVIDIA mode
- `bun run dev:amd`: Start AMD GPU mode using existing Compose images
- `bun run dev:amd:build`: Rebuild Compose images and start AMD GPU mode
- `bun run dev:amd:host`: Start AMD GPU mode and expose Vite on the local network
- `bun run dev:amd:host:build`: Rebuild Compose images and start exposed AMD GPU mode
- `bun run build`: Build all applications
- `bun run dev:web`: Start only the web application
- `bun run dev:setup`: Setup and configure your Convex project
- `bun run check-types`: Check TypeScript types across all apps

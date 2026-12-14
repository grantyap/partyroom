# Continuous integration

`CI` runs on pull requests targeting `develop` or `main`, pushes to those branches,
and manual dispatch. It needs no production credentials. Make **CI required** the
required status check in branch protection/rulesets for both branches after the
first workflow run. The aggregate check fails when any dependency fails or is
cancelled, so a partial run cannot report success.

The workflow runs Bun and Vitest suites separately, checks TypeScript and Svelte,
verifies generated activity contracts, and runs Python unittest suites with Python
3.12 and frozen uv dependencies. The lyrics job uses CPU dependencies. Model
inference is mocked in unit tests; no model downloads or GPU are needed.

The first browser shard also runs the live vocal tests against a disposable
loopback LiveKit container and isolated Convex backend. Chromium uses simulated
microphones. The tests verify audio output, listener volume, room permissions
and simultaneous streams over UDP and TCP. Public routing and device latency
still require the [rollout checks](../scripts/production-smoke.md#live-vocals).

All standard production images (`web`, `backend-deploy`, `media-worker`,
`annotations-worker`, `stem-worker`, `lyrics-worker`, and `metadata-worker`) are
built independently on Linux with in-container runtime smoke or unit tests. The
web image is also started and its login page rendered without source mounts.
Public build URLs are test fixtures, never production secrets. Bun is pinned to
1.4.4 in CI, packageManager, and every Bun Docker stage: 1.4.2 attempts to rewrite
the current workpool dependency resolution and rejects the frozen lockfile.

Accelerator deployability across CPU, Apple Silicon (MLX), NVIDIA (CUDA 12.8),
and AMD (ROCm 6.4 / Vulkan) is checked by:
- `scripts/compose-health.test.ts` (merged `docker compose config` resolution and
  4-mode dev script/Turbo/Dockerfile parity),
- `scripts/test_worker_dependencies.py` (locked import parity across all 8 Python
  worker platform/accelerator profiles),
- `python-mac` (`macos-15` `uv sync --frozen --group mac` and MLX unit tests), and
- `gpu-deployability` (`docker buildx build --check` on NVIDIA/AMD Dockerfiles and
  `uv sync --frozen --dry-run` for CUDA/ROCm extras, avoiding multi-GB GPU wheel
  downloads on GitHub-hosted runners).

`Crash recovery` runs daily at 08:30 UTC on the default branch, or manually on a
selected branch. It runs the existing restart harness against a disposable Convex
database, not production, and retains logs/results for seven days. See
`scripts/restart-test/README.md` for the scenarios it covers.

## Promoting develop to main

Open a pull request from `develop` into `main` whenever you are ready to
promote tested changes, and merge it with **Create a merge commit**. Using a
merge commit on `main` preserves `develop`'s exact commit SHAs as the second
parent, so future `develop` -> `main` PRs diff cleanly from the previous
release without rebasing or back-merging `develop`.

Keep these controls in place on GitHub.

- Enable **Rebase and merge** and **Create a merge commit** at the repository
  level (keep squash merges disabled).
- On `develop`: require **CI required** from GitHub Actions with up-to-date
  branches (`strict: true`), enforce for administrators, require linear history
  (which enforces **Rebase and merge** only for feature PRs), and block force
  pushes and deletions.
- On `main`: require **CI required** from GitHub Actions with `strict: false`
  (so previous release merge commits on `main` do not mark `develop` out of
  date), enforce for administrators, allow merge commits, and block force
  pushes and deletions.
- Add a branch ruleset on `refs/heads/main` requiring pull requests with
  `allowed_merge_methods: ["merge"]` so `develop` -> `main` promotions always
  use a merge commit and never rewrite SHAs with a rebase merge.

Full push CI runs on `main` after each promotion merge and gates production
deployment. Revert a bad release through `develop`, then promote `develop` ->
`main`.

## Production releases

`Production release` is disabled until the repository variable
`PRODUCTION_RELEASE_ENABLED` is set to `true`. After a successful push CI run
on `main`, it calls Coolify's deploy webhook using the protected `production`
environment. Pull request and manually dispatched CI runs cannot deploy.

Before enabling the workflow, require `CI required` on `develop` and `main`;
restrict the production environment to trusted `main` releases. Store
`COOLIFY_DEPLOY_WEBHOOK` and a Coolify deploy-only `COOLIFY_DEPLOY_TOKEN` as
production environment secrets. Disable Coolify's independent Git deploy-on-push
only when the replacement is ready; otherwise it bypasses CI. After cutover,
verify that a successful push requests a deployment and a failed CI run does not.
The workflow must exist on the default branch for `workflow_run` to fire.

A successful request means Coolify accepted it, not that deployment succeeded.
Check Coolify's deployment logs and notifications and run the checks in
`scripts/production-smoke.md` after deployment. A branch can advance while CI
runs, so this webhook does not guarantee Coolify deploys the commit that passed
that particular CI run. This workflow does not publish immutable images.

Real GPU inference and a complete media/playback check need a separate trusted
GPU runner and fixtures. Run them for worker releases; the fast checks do not
establish model accuracy, accelerator compatibility, or successful end-to-end media
processing.

## Pull request previews

`PR preview` (`.github/workflows/pr-preview.yml`) deploys isolated HTTPS preview
environments for trusted pull requests into Coolify's separate `Partyroom` /
`previews` environment without modifying production (`kp6jq7ujpahe9scygna8fkm9`).

### Lifecycle (launch, update, retire)

- **Launch:** Opening or reopening any same-repository pull request from a
  trusted maintainer (`OWNER`, `MEMBER`, or `COLLABORATOR`) automatically deploys
  an isolated preview and comments its URL on the PR. You can also trigger or
  redeploy any trusted PR manually via **Actions -> PR preview -> Run workflow**
  (`action=deploy`, `pr_number=<N>`).
- **Update:** Pushing new commits to the PR automatically updates its Coolify
  preview app pinned to the exact PR head SHA while preserving that preview's
  isolated per-PR secrets and runtime configuration (including any PR-specific
  runtime `LIVEKIT_*` settings).
- **Retire:** Closing or merging the PR automatically deletes the preview app,
  containers, network, and volumes. A daily scheduled `prune` run cleans up any
  orphaned previews for closed PRs.

### URLs, isolation, and security boundaries

- Single-level subdomains under `partyroom.lol` reuse Cloudflare Universal SSL
  and the existing `*.partyroom.lol` Tunnel route without extra DNS records:
  - Web: `https://pr-<N>.partyroom.lol`
  - Convex Cloud API: `https://api-pr-<N>.partyroom.lol`
  - Convex Site HTTP: `https://site-pr-<N>.partyroom.lol`
- All three preview origins send `X-Robots-Tag: noindex, nofollow`.
- Each preview gets its own Coolify application (`partyroom-pr-<N>`), Docker
  Compose project/network/volumes, and randomly generated `BETTER_AUTH_SECRET`,
  `ACTIVITY_WORKER_TOKEN`, and `WORKER_SIGNING_SECRET`.
- Previews never start or route the Convex `dashboard`, never enable the bundled
  `--profile livekit` service or AMD/NVIDIA GPU overlays, and never receive
  production Stripe, Resend, S3, or Google Form credentials (`RESEND_TEST_MODE=true`).
- Untrusted fork and cross-repository PRs are rejected natively by GitHub's
  `pull_request` secret isolation and by both the workflow gate and
  `scripts/pr-preview.ts`. The workflow always checks out the trusted default
  branch (`main`), never PR head code, and passes only validated metadata to
  Coolify.

### One-time activation

The GitHub `previews` environment variables (`COOLIFY_URL`,
`COOLIFY_PROJECT_UUID`, `COOLIFY_PREVIEWS_ENV_UUID`, `COOLIFY_SERVER_UUID`,
`COOLIFY_DESTINATION_UUID`, `PREVIEW_BASE_DOMAIN`) are preconfigured. To
activate automated GitHub Actions triggers after promoting this workflow to
`main`:

1. Create a dedicated Coolify API token for previews and store it as the
   `COOLIFY_PREVIEW_API_TOKEN` secret in the GitHub `previews` environment.
2. Set the repository variable `PR_PREVIEWS_ENABLED` to `true`.


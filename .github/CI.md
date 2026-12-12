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

On a push to `develop`, `Promote develop to main` opens or updates a bot-authored
PR (`develop` -> `main`) listing the commits ahead of `main`. No code reaches
`main` automatically.

When `grantyap` approves that PR, **Fast-forward main** verifies that `develop`
has not moved past the reviewed commit (`review.commit_id`), that `main` is
still an ancestor of that commit, and that **CI required** passed on that exact
SHA. It then pushes that exact SHA to `refs/heads/main` without force; GitHub
marks the promotion PR as merged automatically with no rewritten commit SHAs.

Keep these controls in place on GitHub.

- Require **CI required** from GitHub Actions on both branches, enforce it for
  administrators, require linear history, and block force pushes and deletions.
- Restrict updates to `refs/heads/main` with a separate branch ruleset.
  Only deploy keys may bypass the update restriction so nobody can merge the
  promotion PR with GitHub's rebase button and diverge the branches. GitHub
  groups all deploy keys together, so keep the promotion key as the only
  writable deploy key.
- Enable **Allow GitHub Actions to create and approve pull requests** while
  keeping default workflow permissions read-only, so `github-actions[bot]` can
  open and update the promotion PR and `grantyap` can approve it.
- Restrict the `main-promotion` environment to the branch `main` (where
  `pull_request_review` workflows execute). Store the private Ed25519 key in
  its `MAIN_PROMOTION_KEY` secret and register the public half as a
  write-enabled deploy key on this repository. The deploy key allows the push
  to trigger full CI on `main` and the production release workflow.

If promotion fails, check the PR comment or workflow run, wait for **CI
required** (or refresh if `develop` moved), and approve again. If the branches
diverge, stop and investigate with `git fetch origin` and
`git log --left-right --oneline origin/main...origin/develop`. Never force-push
or manually merge a promotion PR. Revert a bad release through `develop`.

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

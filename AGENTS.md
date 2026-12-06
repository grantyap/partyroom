# Agent instructions

## Local development stack

- Match the `bun run dev:*` and `bun run dev:setup <mode>` variant to the host's
  accelerator instead of defaulting to plain `bun run dev` (which runs CPU-only
  Docker workers):
  - **Apple Silicon macOS (Metal / MLX)**: `bun run dev:setup mac`, then `bun run dev:mac`
  - **Linux / WSL 2 with NVIDIA GPU (CUDA)**: `bun run dev:setup nvidia`, then `bun run dev:nvidia`
  - **Linux with AMD GPU (`/dev/kfd` + `/dev/dri`, ROCm / Vulkan)**: `bun run dev:setup amd`, then `bun run dev:amd`
  - **CPU-only hosts**: `bun run dev:setup`, then `bun run dev`
- Append `:build` when Dockerfiles or worker dependencies changed, and `:host`
  when Vite must be reachable on the LAN (e.g. `bun run dev:amd:build`,
  `bun run dev:mac:host`).
- Before starting or switching modes, check if a `partyroom` stack is already
  running (`partyroom.dev.mode` label on the `backend` container). Only run one
  active full dev stack across all checkouts/worktrees, and run
  `bun run dev:down` before switching modes.

## Generated files

- Whenever you add, remove, rename, or change files under
  `packages/backend/convex/` or `packages/activities/component/`, run
  `bun run generate:convex` and commit any updates in
  `packages/backend/convex/_generated/` and
  `packages/activities/component/_generated/`.
- Whenever you change activity contracts in `packages/media-activities/`, run
  `bun run generate:activities` and commit any updates in
  `apps/*/app/activities_generated.py` and
  `packages/media-activities/generated/contracts.json`.

## GitHub issues

- When creating or substantially rewriting an issue, read and use the appropriate
  template in [.github/ISSUE_TEMPLATE](.github/ISSUE_TEMPLATE):
  [bug report](.github/ISSUE_TEMPLATE/bug_report.md) or
  [implementation task](.github/ISSUE_TEMPLATE/implementation_task.md).
- This applies to `gh`, API calls, and delegated work. When supplying a body with
  `--body-file` or an API, fill the template's Markdown sections explicitly;
  GitHub does not enforce the template on these paths. Omit YAML frontmatter and
  replace the instructional comments with concrete details.
- Keep each issue focused on one outcome. Use a descriptive title, observable
  acceptance criteria, relevant code pointers, and specific validation steps.
  Distinguish reproduced bugs from suspected failures; label unknowns explicitly.
  Remove optional sections that do not apply. Never include secrets or customer data.
- For larger work, use a parent issue with focused sub-issues. Record actual
  prerequisites as GitHub blocking relationships and summarize them in the body.
- Before implementing an issue, read its dependencies and confirm its baseline
  branch/commit is present. Link the resulting PR and report validation evidence.

The templates adapt GitHub's [issue-writing checklist](https://github.blog/developer-skills/github/how-to-create-issues-and-pull-requests-in-record-time-on-github/#the-anatomy-of-a-great-github-issue)
and [issue manager guidance](https://docs.github.com/en/copilot/tutorials/customization-library/custom-instructions/issue-manager).

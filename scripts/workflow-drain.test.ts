import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

async function runWorkflowDrainWithFakeBunx(functionSpecJson: string) {
  const dir = await mkdtemp(resolve(tmpdir(), "partyroom-workflow-drain-"));
  try {
    await mkdir(resolve(dir, "scripts"));
    await mkdir(resolve(dir, "packages/backend"), { recursive: true });
    await writeFile(
      resolve(dir, "scripts/workflow-drain.ts"),
      await readFile(resolve(import.meta.dir, "workflow-drain.ts")),
    );
    const logPath = resolve(dir, "calls.log");
    const fakeBunx = `#!/usr/bin/env bash
set -euo pipefail
echo "$*" >> "${logPath}"
if [[ "$*" == "convex run migration/workflowStateRedesign:getRoutingVersion {}" ]]; then
  exit 1
fi
if [[ "$*" == "convex function-spec" ]]; then
  printf '%s\n' '${functionSpecJson}'
  exit 0
fi
if [[ "$*" == "convex env set "* ]]; then
  exit 0
fi
if [[ "$*" == "convex env get MEDIA_WORKFLOW_DRAIN" ]]; then
  echo "0"
  exit 0
fi
if [[ "$*" == "convex run migration/drain:statusPage "* || "$*" == "convex run --component activities drain:statusPage "* ]]; then
  echo '{"scanned":1,"active":[],"isDone":true,"continueCursor":null}'
  exit 0
fi
exit 1
`;
    const binDir = resolve(dir, "bin");
    await mkdir(binDir);
    await writeFile(resolve(binDir, "bunx"), fakeBunx);
    await chmod(resolve(binDir, "bunx"), 0o755);

    const result = spawnSync(process.execPath, [resolve(dir, "scripts/workflow-drain.ts"), "prepare-v2", "--production"], {
      env: {
        ...process.env,
        PATH: `${binDir}:${process.env.PATH}`,
        MIGRATION_TARGET: "production",
        CONVEX_SELF_HOSTED_URL: "http://127.0.0.1:3210",
        CONVEX_SELF_HOSTED_ADMIN_KEY: "test-admin-key",
      },
      encoding: "utf8",
    });
    const calls = (await readFile(logPath, "utf8").catch(() => ""))
      .trim()
      .split("\n")
      .filter(Boolean);
    return { ...result, calls };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("prepare-v2 authorizes v2 immediately on a fresh empty Convex deployment", async () => {
  const result = await runWorkflowDrainWithFakeBunx('{"functions":[]}');
  expect(result.status).toBe(0);
  expect(result.stdout).toContain("Fresh empty deployment with no functions; authorizing v2");
  expect(result.calls).toContain("convex function-spec");
  expect(result.calls).toContain("convex env set MEDIA_WORKFLOW_DRAIN 1");
  expect(result.calls).toContain("convex env set MEDIA_WORKFLOW_CUTOVER_AUTHORIZED 1");
});

test("prepare-v2 still enforces v1 drain when functions are already deployed", async () => {
  const result = await runWorkflowDrainWithFakeBunx('{"functions":[{"identifier":"rooms:list"}]}');
  expect(result.status).not.toBe(0);
  expect(result.stderr).toContain("the v1 drain is not enabled");
  expect(result.calls).not.toContain("convex env set MEDIA_WORKFLOW_CUTOVER_AUTHORIZED 1");
});

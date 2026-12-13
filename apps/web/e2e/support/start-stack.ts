import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { mediaQueues } from "@partyroom/media-activities";

const here = fileURLToPath(new URL(".", import.meta.url));
const webDir = resolve(here, "../..");
const rootDir = resolve(webDir, "../..");
const backendDir = resolve(rootDir, "packages/backend");
const convexCli = resolve(
  rootDir,
  "node_modules/.bin",
  process.platform === "win32" ? "convex.cmd" : "convex",
);

const convexPort = Number(process.env.E2E_CONVEX_PORT ?? 3220);
const sitePort = Number(process.env.E2E_CONVEX_SITE_PORT ?? 3221);
const webPort = Number(process.env.E2E_WEB_PORT ?? 4173);
const workerControlPort = Number(process.env.E2E_WORKER_CONTROL_PORT ?? 4199);

function envWithoutConvex(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("CONVEX_")) env[key] = value;
  }
  return { ...env, ...extra };
}

function convexBinariesDir(homeDir = homedir(), localAppData = process.env.LOCALAPPDATA) {
  if (process.platform === "win32") {
    const base = localAppData ?? join(homeDir, "AppData", "Local");
    return join(base, "convex", "binaries");
  }
  return join(homeDir, ".cache", "convex", "binaries");
}

function findCachedConvexBinary(binariesDir = convexBinariesDir()): string | null {
  if (
    binariesDir === convexBinariesDir() &&
    process.env.CONVEX_LOCAL_BACKEND_PATH &&
    existsSync(process.env.CONVEX_LOCAL_BACKEND_PATH)
  ) {
    return process.env.CONVEX_LOCAL_BACKEND_PATH;
  }
  if (!existsSync(binariesDir)) return null;
  const binName = process.platform === "win32" ? "convex-local-backend.exe" : "convex-local-backend";
  const entries = readdirSync(binariesDir).sort().reverse();
  for (const entry of entries) {
    const candidate = join(binariesDir, entry, binName);
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function ensureConvexBinary(): string {
  const existing = findCachedConvexBinary();
  if (existing) return existing;

  console.log("Downloading local Convex backend binary via convex CLI...");
  const scratch = mkdtempSync(join(tmpdir(), "partyroom-convex-dl-"));
  const scratchHome = join(scratch, "home");
  const scratchLocalAppData = join(scratchHome, "AppData", "Local");
  try {
    mkdirSync(join(scratch, "convex"), { recursive: true });
    mkdirSync(scratchHome, { recursive: true });
    writeFileSync(join(scratch, "package.json"), JSON.stringify({ dependencies: { convex: "*" } }) + "\n");
    // Isolate both HOME and all CONVEX_* env vars so bootstrap can never contact a real deployment.
    const env = envWithoutConvex({
      CONVEX_AGENT_MODE: "anonymous",
      HOME: scratchHome,
      USERPROFILE: scratchHome,
      LOCALAPPDATA: scratchLocalAppData,
    });
    spawnSync(convexCli, ["dev", "--once", "--tail-logs", "disable"], {
      cwd: scratch,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 90_000,
    });

    const scratchBinaries = convexBinariesDir(scratchHome, scratchLocalAppData);
    const scratchBinary = findCachedConvexBinary(scratchBinaries);
    if (scratchBinary) {
      const versionDir = dirname(scratchBinary);
      const targetDir = join(convexBinariesDir(), versionDir.split(/[\\/]/).pop()!);
      mkdirSync(convexBinariesDir(), { recursive: true });
      cpSync(versionDir, targetDir, { recursive: true });
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }

  const downloaded = findCachedConvexBinary();
  if (!downloaded) {
    throw new Error(
      `Could not find convex-local-backend in ${convexBinariesDir()}. Set CONVEX_LOCAL_BACKEND_PATH or run \`CONVEX_AGENT_MODE=anonymous bunx convex dev --once\` once.`,
    );
  }
  return downloaded;
}

async function waitForHttp(url: string, timeoutMs = 30_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Server not listening yet.
    }
    await new Promise((done) => setTimeout(done, 150));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function runChecked(command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; input?: string }) {
  const result = spawnSync(command, args, {
    cwd: options.cwd,
    env: options.env,
    input: options.input,
    encoding: "utf8",
    stdio: options.input === undefined ? ["ignore", "inherit", "inherit"] : ["pipe", "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status}`);
  }
}

function runCheckedAsync(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<void> {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: options.env,
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.on("error", rejectRun);
    child.on("exit", (code, signal) => {
      if (code === 0) resolveRun();
      else rejectRun(new Error(`${command} ${args.join(" ")} exited with code=${code} signal=${signal}`));
    });
  });
}

async function main() {
  const convexBinary = ensureConvexBinary();
  const stateDir = mkdtempSync(join(tmpdir(), "partyroom-e2e-"));
  const children = new Set<ChildProcess>();
  let stopping = false;

  const stop = async (code = 0) => {
    if (stopping) return;
    stopping = true;
    const running = [...children];
    const waitForExit = Promise.all(
      running.map(
        (child) =>
          new Promise<void>((done) => {
            if (child.exitCode !== null || child.signalCode !== null) {
              done();
              return;
            }
            child.once("exit", () => done());
            child.kill("SIGTERM");
          }),
      ),
    );
    await Promise.race([
      waitForExit,
      new Promise<void>((done) => setTimeout(done, 3_500)),
    ]);
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill("SIGKILL");
      }
    }
    rmSync(stateDir, { recursive: true, force: true });
    process.exit(code);
  };

  process.on("SIGINT", () => void stop(0));
  process.on("SIGTERM", () => void stop(0));
  process.on("SIGHUP", () => void stop(0));

  const track = (child: ChildProcess, label: string) => {
    children.add(child);
    child.on("exit", (code, signal) => {
      children.delete(child);
      if (!stopping) {
        console.error(`${label} exited unexpectedly (code=${code}, signal=${signal})`);
        void stop(code ?? 1);
      }
    });
    return child;
  };

  try {
    const instanceName = "partyroom-e2e";
    const instanceSecret = randomBytes(32).toString("hex");
    const betterAuthSecret = randomBytes(32).toString("hex");
    const workerToken = randomBytes(24).toString("hex");
    const workerSigningSecret = randomBytes(32).toString("hex");

    const keygen = spawnSync(
      convexBinary,
      ["keygen", "admin-key", "--instance-name", instanceName, "--instance-secret", instanceSecret],
      { encoding: "utf8" },
    );
    if (keygen.error) throw keygen.error;
    if (keygen.status !== 0) throw new Error(`keygen failed: ${keygen.stderr}`);
    const adminKey = keygen.stdout.trim();

    const dbPath = join(stateDir, "db.sqlite3");
    const storageDir = join(stateDir, "storage");
    mkdirSync(storageDir, { recursive: true });

    track(
      spawn(
        convexBinary,
        [
          dbPath,
          "--interface",
          "127.0.0.1",
          "--port",
          String(convexPort),
          "--site-proxy-port",
          String(sitePort),
          "--local-storage",
          storageDir,
          "--instance-name",
          instanceName,
          "--instance-secret",
          instanceSecret,
          "--disable-beacon",
        ],
        { stdio: ["ignore", "ignore", "inherit"] },
      ),
      "convex-local-backend",
    );

    const convexUrl = `http://127.0.0.1:${convexPort}`;
    const convexSiteUrl = `http://127.0.0.1:${sitePort}`;
    const webUrl = `http://127.0.0.1:${webPort}`;
    const wakeUrls = Object.values(mediaQueues)
      .map((queue) => `${queue}=http://127.0.0.1:${workerControlPort}/wake/${queue}`)
      .join(",");

    const webBuildEnv: NodeJS.ProcessEnv = {
      ...process.env,
      ORIGIN: webUrl,
      PUBLIC_CONVEX_URL: convexUrl,
      PUBLIC_CONVEX_SITE_URL: convexSiteUrl,
      PUBLIC_FEEDBACK_FORM_URL: "https://example.com/feedback",
    };

    const useDevServer = process.env.E2E_USE_DEV_SERVER === "1";
    const buildWebPromise = useDevServer
      ? Promise.resolve()
      : runCheckedAsync("bun", ["run", "vite", "build"], {
          cwd: webDir,
          env: webBuildEnv,
        });

    await waitForHttp(`${convexUrl}/version`, 20_000);

    const convexEnvFile = join(stateDir, "convex.env");
    writeFileSync(
      convexEnvFile,
      `CONVEX_SELF_HOSTED_URL=${convexUrl}\nCONVEX_SELF_HOSTED_ADMIN_KEY=${adminKey}\n`,
      { mode: 0o600 },
    );

    const cliEnv = envWithoutConvex();

    runChecked(convexCli, ["env", "set", "--force", "--env-file", convexEnvFile], {
      cwd: backendDir,
      env: cliEnv,
      input: [
        `SITE_URL=${webUrl}`,
        ...(process.env.E2E_LIVEKIT === "1"
          ? ["LIVEKIT_URL=ws://127.0.0.1:7880", "LIVEKIT_API_KEY=devkey", "LIVEKIT_API_SECRET=secret"]
          : []),
        `BETTER_AUTH_SECRET=${betterAuthSecret}`,
        `WORKER_CONVEX_CLOUD_ORIGIN=${convexUrl}`,
        `ACTIVITY_WORKER_TOKEN=${workerToken}`,
        `ACTIVITY_WORKER_WAKE_URLS=${wakeUrls}`,
        `WORKER_SIGNING_SECRET=${workerSigningSecret}`,
        `YOUTUBE_ORIGIN=http://127.0.0.1:${workerControlPort}`,
        `LRCLIB_ORIGIN=http://127.0.0.1:${workerControlPort}`,
      ].join("\n") + "\n",
    });

    runChecked(
      convexCli,
      [
        "deploy",
        "--typecheck",
        "disable",
        "--codegen",
        "disable",
        "--env-file",
        convexEnvFile,
      ],
      { cwd: backendDir, env: cliEnv },
    );

    track(
      spawn("bun", ["run", resolve(here, "fake-worker.ts")], {
        cwd: webDir,
        env: {
          ...process.env,
          ACTIVITY_WORKER_API_URL: `${convexSiteUrl}/activities/workers`,
          ACTIVITY_WORKER_TOKEN: workerToken,
          E2E_WORKER_CONTROL_PORT: String(workerControlPort),
        },
        stdio: "inherit",
      }),
      "fake-worker",
    );
    await Promise.all([
      waitForHttp(`http://127.0.0.1:${workerControlPort}/health`, 15_000),
      buildWebPromise,
    ]);

    if (useDevServer) {
      track(
        spawn("bun", ["run", "vite", "dev", "--host", "127.0.0.1", "--port", String(webPort), "--strictPort"], {
          cwd: webDir,
          env: webBuildEnv,
          stdio: "inherit",
        }),
        "vite",
      );
    } else {
      track(
        spawn("bun", ["build/index.js"], {
          cwd: webDir,
          env: {
            ...webBuildEnv,
            HOST: "127.0.0.1",
            PORT: String(webPort),
            NODE_ENV: "production",
          },
          stdio: "inherit",
        }),
        "web-server",
      );
    }
    await waitForHttp(webUrl, 60_000);
    console.log(`E2E stack ready: web=${webUrl} convex=${convexUrl} worker=http://127.0.0.1:${workerControlPort}`);
  } catch (error) {
    console.error(error);
    await stop(1);
  }
}

await main();

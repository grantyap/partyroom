import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = fileURLToPath(new URL(".", import.meta.url));
const rootDir = resolve(here, "..");
const backendDir = resolve(rootDir, "packages/backend");
const convexCli = resolve(
  rootDir,
  "node_modules/.bin",
  process.platform === "win32" ? "convex.cmd" : "convex",
);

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
  const binName =
    process.platform === "win32" ? "convex-local-backend.exe" : "convex-local-backend";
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
    writeFileSync(
      join(scratch, "package.json"),
      JSON.stringify({ dependencies: { convex: "*" } }) + "\n",
    );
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

function getFreePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const server = createServer();
    server.unref();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close(() => reject(new Error("Could not allocate an ephemeral port")));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolvePort(port)));
    });
  });
}

async function waitForHttp(url: string, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {
      // Server not listening yet.
    }
    await new Promise((done) => setTimeout(done, 100));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

function runChecked(command: string, args: string[], cwd: string, env: NodeJS.ProcessEnv) {
  const result = spawnSync(command, args, {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(" ")} exited with code ${result.status}`);
  }
}

async function main() {
  const convexBinary = ensureConvexBinary();
  const stateDir = mkdtempSync(join(tmpdir(), "partyroom-convex-codegen-"));
  const [convexPort, sitePort] = await Promise.all([getFreePort(), getFreePort()]);
  const instanceName = "partyroom-codegen";
  const instanceSecret = randomBytes(32).toString("hex");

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

  const backend = spawn(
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
  );

  try {
    const convexUrl = `http://127.0.0.1:${convexPort}`;
    await waitForHttp(`${convexUrl}/version`, 20_000);

    const env = envWithoutConvex({
      CONVEX_SELF_HOSTED_URL: convexUrl,
      CONVEX_SELF_HOSTED_ADMIN_KEY: adminKey,
    });

    runChecked(convexCli, ["codegen", "--typecheck", "disable"], backendDir, env);
  } finally {
    if (backend.exitCode === null && backend.signalCode === null) {
      const exited = new Promise<void>((done) => backend.once("exit", () => done()));
      backend.kill("SIGTERM");
      await Promise.race([exited, new Promise<void>((done) => setTimeout(done, 3_000))]);
      if (backend.exitCode === null && backend.signalCode === null) {
        backend.kill("SIGKILL");
      }
    }
    rmSync(stateDir, { recursive: true, force: true });
  }
}

await main();

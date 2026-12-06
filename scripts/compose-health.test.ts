import { expect, test } from "bun:test";
import { parseWakeUrls } from "../packages/backend/convex/activities/wakeUrls";

const compose = Bun.YAML.parse(
  await Bun.file(new URL("../docker-compose.yaml", import.meta.url)).text(),
) as {
  services: Record<string, { restart?: string; healthcheck?: { test: string[] } }>;
};

test("completed deployment jobs are excluded from Coolify's overall health", () => {
  for (const name of ["backend-deploy", "queue-release"]) {
    expect(compose.services[name]!.restart).toBe("no");
    expect(compose.services[name]!.healthcheck).toBeUndefined();
  }
});

for (const [name, service] of Object.entries(compose.services)) {
  if (["backend-deploy", "queue-release"].includes(name)) continue;

  test(`${name} probe accepts readiness and rejects failures`, async () => {
    expect(service.healthcheck).toBeDefined();
    let response = Response.json({ ok: true, started: true });
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: () => response.clone(),
    });
    const command = service
      .healthcheck!.test.slice(1)
      .map((arg) => arg.replace(/http:\/\/127\.0\.0\.1:\d+/g, `http://127.0.0.1:${server.port}`));
    const probe = async () => {
      const process = Bun.spawn(command, { stdout: "ignore", stderr: "ignore" });
      return await process.exited;
    };
    try {
      expect(await probe()).toBe(0);
      response = new Response("unavailable", { status: 503 });
      expect(await probe()).not.toBe(0);
      if (name.endsWith("-worker")) {
        for (const body of [{ ok: false, started: true }, { ok: true, started: false }, {}]) {
          response = Response.json(body);
          expect(await probe()).not.toBe(0);
        }
        response = new Response("invalid JSON");
        expect(await probe()).not.toBe(0);
      }
      server.stop(true);
      expect(await probe()).not.toBe(0);
    } finally {
      server.stop(true);
    }
  });
}

test("metadata worker uses explicit CPU/CUDA modes and native Metal in Mac mode", async () => {
  const base = Bun.YAML.parse(
    await Bun.file(new URL("../docker-compose.yaml", import.meta.url)).text(),
  );
  const mac = Bun.YAML.parse(
    await Bun.file(new URL("../docker-compose.mac.yaml", import.meta.url)).text(),
  );
  const nvidia = Bun.YAML.parse(
    await Bun.file(new URL("../docker-compose.nvidia.yaml", import.meta.url)).text(),
  );
  expect(base.services["metadata-worker"].environment.METADATA_DEVICE).toBe("cpu");
  expect(base.services["metadata-worker"].environment.METADATA_WORKER_PORT).toBe("4500");
  expect(base.services["metadata-worker"].healthcheck.test.join(" ")).toContain(
    "http://127.0.0.1:4500/health",
  );
  expect(base.services["metadata-worker"].ports).toBeUndefined();
  expect(base.services["metadata-worker"].environment.ACTIVITY_WORKER_API_URL).toContain(
    "/activities/workers/",
  );
  expect(base.services["backend-deploy"].environment.METADATA_WORKER_URL).toBeUndefined();
  expect(nvidia.services["metadata-worker"].environment.METADATA_DEVICE).toBe("cuda");
  expect(
    nvidia.services["metadata-worker"].deploy.resources.reservations.devices[0].capabilities,
  ).toContain("gpu");
  expect(mac.services["metadata-worker"].profiles).toEqual(["docker-metadata-worker"]);
  expect(nvidia.services["metadata-worker"].environment.ACTIVITY_PROCESS_LOCK_PATH).toBe(
    "/resource-lock/model.lock",
  );
  expect(nvidia.services["metadata-worker"].volumes).toContain("ml_runtime:/resource-lock");
  const worker = await Bun.file(
    new URL("../apps/metadata-worker/package.json", import.meta.url),
  ).json();
  for (const name of ["dev:mac", "dev:mac:build", "dev:mac:host", "dev:mac:host:build"]) {
    expect(worker.scripts[name]).toBeDefined();
  }
  expect(worker.scripts["dev:mac"]).toContain("METADATA_DEVICE=metal");
  expect(mac.services.backend.extra_hosts).toContain("host.docker.internal:host-gateway");
  const extractDefault = (raw: string) => {
    const match = /^\$\{ACTIVITY_WORKER_WAKE_URLS:-(.+)\}$/.exec(raw);
    expect(match).not.toBeNull();
    return match![1]!;
  };
  const baseWake = parseWakeUrls(
    extractDefault(base.services.backend.environment.ACTIVITY_WORKER_WAKE_URLS),
  );
  const baseDeployWake = parseWakeUrls(
    extractDefault(base.services["backend-deploy"].environment.ACTIVITY_WORKER_WAKE_URLS),
  );
  const macWake = parseWakeUrls(
    extractDefault(mac.services.backend.environment.ACTIVITY_WORKER_WAKE_URLS),
  );
  const macDeployWake = parseWakeUrls(
    extractDefault(mac.services["backend-deploy"].environment.ACTIVITY_WORKER_WAKE_URLS),
  );
  const expectedBaseWake = {
    media: ["http://media-worker:4100/wake"],
    stems: ["http://stem-worker:4200/wake"],
    lyrics: ["http://lyrics-worker:4300/wake"],
    annotations: ["http://annotations-worker:4400/wake"],
    metadata: ["http://metadata-worker:4500/wake"],
  };
  const expectedMacWake = {
    media: ["http://media-worker:4100/wake"],
    stems: ["http://host.docker.internal:4200/wake"],
    lyrics: ["http://host.docker.internal:4300/wake"],
    annotations: ["http://annotations-worker:4400/wake"],
    metadata: ["http://host.docker.internal:4500/wake"],
  };
  expect(Object.fromEntries(baseWake)).toEqual(expectedBaseWake);
  expect(Object.fromEntries(baseDeployWake)).toEqual(expectedBaseWake);
  expect(Object.fromEntries(macWake)).toEqual(expectedMacWake);
  expect(Object.fromEntries(macDeployWake)).toEqual(expectedMacWake);
  expect(parseWakeUrls("http://host.docker.internal:4300/wake").size).toBe(0);

  const deployConvex = await Bun.file(new URL("./deploy-convex.sh", import.meta.url)).text();
  expect(deployConvex).toContain("ACTIVITY_WORKER_WAKE_URLS");
  const devSetup = await Bun.file(new URL("./dev-setup.ts", import.meta.url)).text();
  expect(devSetup).toContain("ACTIVITY_WORKER_WAKE_URLS");
});

test("Mac Compose stack profiles out all host-native workers and wires dev:mac scripts", async () => {
  const mac = Bun.YAML.parse(
    await Bun.file(new URL("../docker-compose.mac.yaml", import.meta.url)).text(),
  );
  const rootPkg = await Bun.file(new URL("../package.json", import.meta.url)).json();

  expect(mac.services.backend.labels["partyroom.dev.mode"]).toBe("mac");

  const hostWorkers = [
    {
      service: "stem-worker",
      profile: "docker-stem-worker",
      port: "4200",
      backendEnv: 'STEM_BACKEND: "mlx"',
      scriptPath: "../apps/stem-worker/scripts/dev-macos.ts",
    },
    {
      service: "lyrics-worker",
      profile: "docker-lyrics-worker",
      port: "4300",
      backendEnv: 'LYRICS_BACKEND: "mlx"',
      scriptPath: "../apps/lyrics-worker/scripts/dev-macos.ts",
    },
    {
      service: "metadata-worker",
      profile: "docker-metadata-worker",
      port: "4500",
      backendEnv: "METADATA_DEVICE=metal",
      scriptPath: null,
    },
  ] as const;

  for (const worker of hostWorkers) {
    expect(mac.services[worker.service].profiles).toEqual([worker.profile]);
    expect(rootPkg.scripts["dev:infra:mac"]).toContain(worker.service);
    expect(rootPkg.scripts["dev:infra:mac:build"]).toContain(worker.service);

    const pkg = await Bun.file(
      new URL(`../apps/${worker.service}/package.json`, import.meta.url),
    ).json();
    for (const task of ["dev:mac", "dev:mac:build", "dev:mac:host", "dev:mac:host:build"]) {
      expect(pkg.scripts[task]).toBeDefined();
    }

    if (worker.scriptPath) {
      const script = await Bun.file(new URL(worker.scriptPath, import.meta.url)).text();
      expect(script).toContain('"--group"');
      expect(script).toContain('"mac"');
      expect(script).toContain(worker.backendEnv);
      expect(script).toContain(`"${worker.port}"`);
    } else {
      expect(pkg.scripts["dev:mac"]).toContain(`PORT=${worker.port}`);
      expect(pkg.scripts["dev:mac"]).toContain(worker.backendEnv);
    }
  }

  for (const containerized of ["media-worker", "annotations-worker"]) {
    expect(mac.services[containerized]).toBeUndefined();
  }
});

test("merged Mac Compose configuration resolves cleanly with only containerized services", async () => {
  if (!Bun.which("docker")) {
    return;
  }
  const proc = Bun.spawn(
    [
      "docker",
      "compose",
      "-f",
      "docker-compose.yaml",
      "-f",
      "docker-compose.dev.yaml",
      "-f",
      "docker-compose.mac.yaml",
      "config",
      "--services",
    ],
    {
      cwd: new URL("..", import.meta.url).pathname,
      env: {
        ...process.env,
        ACTIVITY_WORKER_TOKEN: "test-token",
        BETTER_AUTH_SECRET: "test-secret",
        CONVEX_CLOUD_ORIGIN: "http://localhost:3210",
        CONVEX_SITE_ORIGIN: "http://localhost:3211",
        NEXT_PUBLIC_DEPLOYMENT_URL: "http://localhost:3210",
        ORIGIN: "http://localhost:3000",
        PUBLIC_CONVEX_SITE_URL: "http://localhost:3211",
        PUBLIC_CONVEX_URL: "http://localhost:3210",
        PUBLIC_FEEDBACK_FORM_URL: "https://example.com/feedback",
        WORKER_SIGNING_SECRET: "test-signing-secret",
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  );
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  expect(exitCode, stderr).toBe(0);
  const services = stdout
    .trim()
    .split("\n")
    .filter(Boolean)
    .sort();
  expect(services).toEqual([
    "annotations-worker",
    "backend",
    "backend-deploy",
    "dashboard",
    "media-worker",
    "queue-release",
  ]);
});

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
    "livekit",
    "media-worker",
    "queue-release",
  ]);
}, 15_000);

test("AMD Compose overlay wires verified GPU paths, resource controls, and explicit CPU workers", async () => {
  const amd = Bun.YAML.parse(
    await Bun.file(new URL("../docker-compose.amd.yaml", import.meta.url)).text(),
  );
  const rootPkg = await Bun.file(new URL("../package.json", import.meta.url)).json();

  expect(amd.services.backend.labels["partyroom.dev.mode"]).toBe("amd");
  expect(amd.volumes).toHaveProperty("ml_runtime");

  // metadata-worker: Vulkan over /dev/dri with iGPU enabled and shared ML lock/cgroup
  expect(amd.services["metadata-worker"].environment.METADATA_DEVICE).toBe(
    "${METADATA_DEVICE:-vulkan}",
  );
  expect(amd.services["metadata-worker"].environment.OLLAMA_IGPU_ENABLE).toBe(
    "${OLLAMA_IGPU_ENABLE:-1}",
  );
  expect(amd.services["metadata-worker"].devices).toContain("/dev/dri:/dev/dri");
  expect(amd.services["metadata-worker"].volumes).toContain("ml_runtime:/resource-lock");
  expect(amd.services["metadata-worker"].environment.ACTIVITY_PROCESS_LOCK_PATH).toBe(
    "/resource-lock/model.lock",
  );
  expect(amd.services["metadata-worker"].cgroup_parent).toBe("${ML_WORKER_CGROUP_PARENT:-}");

  // stem-worker: shared PyTorch ROCm 6.4 base over /dev/kfd + /dev/dri using PyTorch ONNX inference
  expect(amd.services["stem-worker"].build.dockerfile).toBe("docker/ml-worker.amd.Dockerfile");
  expect(amd.services["stem-worker"].build.target).toBe("stem-worker");
  expect(amd.services["stem-worker"].devices).toEqual(["/dev/kfd:/dev/kfd", "/dev/dri:/dev/dri"]);
  expect(amd.services["stem-worker"].command.join(" ")).toContain("python3 -m app.amd_check");
  expect(amd.services["stem-worker"].environment.STEM_ONNX_RUNTIME).toBe("pytorch");
  expect(amd.services["stem-worker"].environment.HSA_OVERRIDE_GFX_VERSION).toBe(
    "${AMD_HSA_OVERRIDE_GFX_VERSION:-10.3.0}",
  );
  expect(amd.services["stem-worker"].environment.MIOPEN_FIND_MODE).toBe(
    "${AMD_MIOPEN_FIND_MODE:-FAST}",
  );
  expect(amd.services["stem-worker"].environment.STEM_KEEP_MODEL_WARM).toBe(
    "${STEM_KEEP_MODEL_WARM:-false}",
  );
  expect(amd.services["stem-worker"].volumes).toContain("ml_runtime:/resource-lock");
  expect(amd.services["stem-worker"].cgroup_parent).toBe("${ML_WORKER_CGROUP_PARENT:-}");

  // lyrics-worker: shared PyTorch ROCm 6.4 base over /dev/kfd + /dev/dri with explicit CPU fallback hook
  expect(amd.services["lyrics-worker"].build.dockerfile).toBe("docker/ml-worker.amd.Dockerfile");
  expect(amd.services["lyrics-worker"].build.target).toBe("lyrics-worker");
  expect(amd.services["lyrics-worker"].devices).toEqual(["/dev/kfd:/dev/kfd", "/dev/dri:/dev/dri"]);
  expect(amd.services["lyrics-worker"].command.join(" ")).toContain("python3 -m app.amd_check");
  expect(amd.services["lyrics-worker"].environment.LYRICS_DEVICE).toBe("${LYRICS_DEVICE:-cuda:0}");
  expect(amd.services["lyrics-worker"].environment.HSA_OVERRIDE_GFX_VERSION).toBe(
    "${AMD_HSA_OVERRIDE_GFX_VERSION:-10.3.0}",
  );
  expect(amd.services["lyrics-worker"].environment.MIOPEN_FIND_MODE).toBe(
    "${AMD_MIOPEN_FIND_MODE:-FAST}",
  );
  expect(amd.services["lyrics-worker"].environment.LYRICS_KEEP_MODEL_WARM).toBe(
    "${LYRICS_KEEP_MODEL_WARM:-false}",
  );
  expect(amd.services["lyrics-worker"].environment.LYRICS_WORKER_CONCURRENCY).toBe(
    "${LYRICS_WORKER_CONCURRENCY:-1}",
  );
  expect(amd.services["lyrics-worker"].volumes).toContain("ml_runtime:/resource-lock");
  expect(amd.services["lyrics-worker"].cgroup_parent).toBe("${ML_WORKER_CGROUP_PARENT:-}");

  // media-worker and annotations-worker stay explicitly CPU-only
  expect(amd.services["media-worker"]).toBeUndefined();
  expect(amd.services["annotations-worker"]).toBeUndefined();

  // dev scripts wired for AMD mode
  for (const script of [
    "dev:amd",
    "dev:amd:build",
    "dev:amd:host",
    "dev:amd:host:build",
    "dev:infra:amd",
    "dev:infra:amd:build",
    "dev:require-mode:amd",
  ]) {
    expect(rootPkg.scripts[script]).toBeDefined();
  }
});

test("merged CPU, NVIDIA, and AMD Compose configurations resolve cleanly", async () => {
  if (!Bun.which("docker")) {
    return;
  }
  const baseEnv = {
    ...process.env,
    COMPOSE_PROFILES: "",
    LIVEKIT_API_KEY: "examplekey",
    LIVEKIT_API_SECRET: "a".repeat(64),
    LIVEKIT_URL: "wss://rtc.example.com",
    LIVEKIT_NODE_IP: "192.0.2.1",
    LIVEKIT_MEDIA_BIND_IP: "10.0.0.2",
    LIVEKIT_SIGNAL_BIND_IP: "",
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
  };
  const renderCompose = async (files: string[], extraEnv: Record<string, string> = {}) => {
    const proc = Bun.spawn(
      ["docker", "compose", ...files.flatMap((file) => ["-f", file]), "config"],
      {
        cwd: new URL("..", import.meta.url).pathname,
        env: { ...baseEnv, ...extraEnv },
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
    return Bun.YAML.parse(stdout) as {
      services: Record<string, Record<string, any>>;
    };
  };

  const [cpu, nvidia, nvidiaDev, amdProd, amdDev] = await Promise.all([
    renderCompose(["docker-compose.yaml"]),
    renderCompose(["docker-compose.yaml", "docker-compose.nvidia.yaml"]),
    renderCompose([
      "docker-compose.yaml",
      "docker-compose.dev.yaml",
      "docker-compose.nvidia.yaml",
    ]),
    renderCompose(["docker-compose.yaml", "docker-compose.amd.yaml"], {
      ML_WORKER_CGROUP_PARENT: "partyroom-ml.slice",
    }),
    renderCompose([
      "docker-compose.yaml",
      "docker-compose.dev.yaml",
      "docker-compose.amd.yaml",
    ]),
  ]);

  expect(cpu.services.livekit).toBeUndefined();
  const enabled = await renderCompose(["docker-compose.yaml", "docker-compose.amd.yaml"], {
    COMPOSE_PROFILES: "livekit",
  });
  const server = enabled.services.livekit!;
  expect(server.image).toBe("livekit/livekit-server:v1.14.0");
  expect(server.environment.NODE_IP).toBe(baseEnv.LIVEKIT_NODE_IP);
  expect(server.environment.LIVEKIT_API_SECRET).toBe(baseEnv.LIVEKIT_API_SECRET);
  expect(server.command.join(" ")).not.toContain("--dev");
  expect(server.expose).toContain("7880");
  expect(server.ports).toEqual([
    expect.objectContaining({ host_ip: "127.0.0.1", published: "7880", protocol: "tcp" }),
    expect.objectContaining({ host_ip: "10.0.0.2", published: "7881", protocol: "tcp" }),
    expect.objectContaining({ host_ip: "10.0.0.2", published: "7882", protocol: "udp" }),
  ]);
  const connector = await renderCompose(["docker-compose.yaml", "docker-compose.amd.yaml"], {
    COMPOSE_PROFILES: "livekit",
    LIVEKIT_SIGNAL_BIND_IP: "10.0.0.3",
  });
  expect(connector.services.livekit!.ports[0]).toMatchObject({
    host_ip: "10.0.0.3",
    published: "7880",
    target: 7880,
    protocol: "tcp",
  });
  expect(enabled.services["backend-deploy"]!.environment).toMatchObject({
    LIVEKIT_URL: baseEnv.LIVEKIT_URL,
    LIVEKIT_API_KEY: baseEnv.LIVEKIT_API_KEY,
    LIVEKIT_API_SECRET: baseEnv.LIVEKIT_API_SECRET,
  });
  expect(JSON.stringify(enabled.services.web)).not.toContain(baseEnv.LIVEKIT_API_SECRET);
  for (const { services } of [nvidiaDev, amdDev]) {
    const local = services.livekit!;
    expect(local.command).toContain("--dev");
    expect(local.ports.map((port: { host_ip: string }) => port.host_ip)).toEqual([
      "127.0.0.1",
      "127.0.0.1",
      "127.0.0.1",
    ]);
    expect(local.ports[0].published).toBe("7880");
    expect(local.environment?.LIVEKIT_API_SECRET).toBeUndefined();
    expect(services["backend-deploy"]!.environment.LIVEKIT_URL).toBeUndefined();
    expect(services["backend-deploy"]!.environment.LIVEKIT_API_SECRET).toBeUndefined();
  }

  // Base CPU stack stays untouched
  expect(cpu.services["metadata-worker"]!.environment.METADATA_DEVICE).toBe("cpu");
  expect(cpu.services["stem-worker"]!.build.dockerfile).toBe("apps/stem-worker/Dockerfile");
  expect(cpu.services["lyrics-worker"]!.build.args).toBeUndefined();
  expect(cpu.services["stem-worker"]!.devices).toBeUndefined();

  // NVIDIA stack stays untouched (production and dev overlays)
  expect(nvidia.services["metadata-worker"]!.environment.METADATA_DEVICE).toBe("cuda");
  expect(nvidia.services["stem-worker"]!.build.dockerfile).toBe("apps/stem-worker/Dockerfile.nvidia");
  expect(nvidia.services["lyrics-worker"]!.build.args.PYTORCH_ACCELERATOR).toBe("cu128");
  expect(nvidiaDev.services.backend!.labels["partyroom.dev.mode"]).toBe("nvidia");
  expect(nvidiaDev.services["metadata-worker"]!.ports).toBeDefined();

  // AMD production stack preserves limits, lock, cgroup_parent, and device mappings
  expect(amdProd.services["metadata-worker"]!.environment.METADATA_DEVICE).toBe("vulkan");
  expect(amdProd.services["metadata-worker"]!.environment.OLLAMA_IGPU_ENABLE).toBe("1");
  expect(amdProd.services["metadata-worker"]!.cgroup_parent).toBe("partyroom-ml.slice");
  expect(amdProd.services["metadata-worker"]!.mem_limit).toBe("2147483648");
  expect(amdProd.services["stem-worker"]!.build.dockerfile).toBe("docker/ml-worker.amd.Dockerfile");
  expect(amdProd.services["stem-worker"]!.build.target).toBe("stem-worker");
  expect(amdProd.services["stem-worker"]!.environment.STEM_ONNX_RUNTIME).toBe("pytorch");
  expect(amdProd.services["stem-worker"]!.environment.HSA_OVERRIDE_GFX_VERSION).toBe("10.3.0");
  expect(amdProd.services["stem-worker"]!.environment.MIOPEN_FIND_MODE).toBe("FAST");
  expect(amdProd.services["stem-worker"]!.cgroup_parent).toBe("partyroom-ml.slice");
  expect(amdProd.services["stem-worker"]!.mem_limit).toBe("3221225472");
  expect(amdProd.services["lyrics-worker"]!.build.dockerfile).toBe("docker/ml-worker.amd.Dockerfile");
  expect(amdProd.services["lyrics-worker"]!.build.target).toBe("lyrics-worker");
  expect(amdProd.services["lyrics-worker"]!.environment.LYRICS_DEVICE).toBe("cuda:0");
  expect(amdProd.services["lyrics-worker"]!.environment.HSA_OVERRIDE_GFX_VERSION).toBe("10.3.0");
  expect(amdProd.services["lyrics-worker"]!.cgroup_parent).toBe("partyroom-ml.slice");
  expect(amdProd.services["lyrics-worker"]!.mem_limit).toBe("7516192768");
  expect(amdProd.services["media-worker"]!.devices).toBeUndefined();
  expect(amdProd.services["annotations-worker"]!.devices).toBeUndefined();

  // AMD dev stack resolves cleanly alongside docker-compose.dev.yaml
  expect(amdDev.services.backend!.labels["partyroom.dev.mode"]).toBe("amd");
  expect(amdDev.services["metadata-worker"]!.ports).toBeDefined();
}, 15_000);

test("all four accelerator modes stay wired across dev scripts, Turbo, and Dockerfiles", async () => {
  const rootPkg = await Bun.file(new URL("../package.json", import.meta.url)).json();
  const turbo = await Bun.file(new URL("../turbo.json", import.meta.url)).json();
  const webPkg = await Bun.file(new URL("../apps/web/package.json", import.meta.url)).json();
  const backendPkg = await Bun.file(
    new URL("../packages/backend/package.json", import.meta.url),
  ).json();
  const devSetup = await Bun.file(new URL("./dev-setup.ts", import.meta.url)).text();
  const requireMode = await Bun.file(new URL("./require-dev-mode.ts", import.meta.url)).text();

  for (const mode of ["mac", "nvidia", "amd"] as const) {
    expect(rootPkg.scripts[`dev:require-mode:${mode}`]).toBe(
      `bun scripts/require-dev-mode.ts ${mode}`,
    );
    expect(rootPkg.scripts[`dev:infra:${mode}`]).toContain(`docker-compose.${mode}.yaml`);
    expect(rootPkg.scripts[`dev:infra:${mode}:build`]).toContain(`docker-compose.${mode}.yaml`);
    expect(turbo.tasks[`//#dev:require-mode:${mode}`]).toBeDefined();
    expect(turbo.tasks[`//#dev:infra:${mode}`]).toBeDefined();
    expect(turbo.tasks[`//#dev:infra:${mode}:build`]).toBeDefined();
    for (const suffix of ["", ":build", ":host", ":host:build"] as const) {
      const task = `dev:${mode}${suffix}`;
      expect(rootPkg.scripts[task]).toBe(`turbo run ${task}`);
      expect(turbo.tasks[task]).toBeDefined();
      expect(webPkg.scripts[task]).toBeDefined();
      expect(backendPkg.scripts[task]).toBeDefined();
    }
    expect(devSetup).toContain(`docker-compose.${mode}.yaml`);
    expect(requireMode).toContain(`"${mode}"`);
  }

  // Every Dockerfile referenced in base and GPU overlays exists on disk.
  const composeFiles = [
    "../docker-compose.yaml",
    "../docker-compose.nvidia.yaml",
    "../docker-compose.amd.yaml",
  ];
  const lyricsPyproject = await Bun.file(
    new URL("../apps/lyrics-worker/pyproject.toml", import.meta.url),
  ).text();
  for (const relative of composeFiles) {
    const parsed = Bun.YAML.parse(await Bun.file(new URL(relative, import.meta.url)).text()) as {
      services: Record<string, { build?: { dockerfile?: string; args?: Record<string, string> } }>;
    };
    for (const service of Object.values(parsed.services)) {
      if (service.build?.dockerfile) {
        expect(
          await Bun.file(new URL(`../${service.build.dockerfile}`, import.meta.url)).exists(),
          `Missing Dockerfile ${service.build.dockerfile}`,
        ).toBe(true);
      }
      const accelerator = service.build?.args?.PYTORCH_ACCELERATOR;
      if (accelerator) {
        expect(lyricsPyproject).toContain(`${accelerator} = [`);
      }
    }
  }
});

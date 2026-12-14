import { expect, test } from "bun:test";
import {
  assertTrustedPullRequest,
  buildAppUpdatePayload,
  buildComposeCommands,
  buildPreviewComposeDomains,
  buildPreviewEnvEntries,
  buildPreviewUrls,
  cleanupPreview,
  CoolifyClient,
  deployPreview,
  FORBIDDEN_PREVIEW_ENV_KEYS,
  parsePreviewAppPrNumber,
  parsePullRequestNumber,
  PRESERVED_PREVIEW_SECRET_KEYS,
  previewAppName,
  pruneClosedPreviews,
  validateBaseDomain,
  validateCommitSha,
  verifyPublicPreview,
} from "./pr-preview";

const VALID_SHA = "a39873003160415ccf621720651dbabe5e769f52";

test("buildPreviewUrls uses single-level subdomains compatible with Cloudflare Universal SSL", () => {
  const urls = buildPreviewUrls(61);
  expect(urls).toEqual({
    web: "https://pr-61.partyroom.lol",
    api: "https://api-pr-61.partyroom.lol",
    site: "https://site-pr-61.partyroom.lol",
  });
  for (const url of Object.values(urls)) {
    const hostname = new URL(url).hostname;
    expect(hostname.endsWith(".partyroom.lol")).toBe(true);
    const label = hostname.slice(0, -".partyroom.lol".length);
    expect(label).not.toContain(".");
  }
});

test("validators reject malformed PR numbers, SHAs, and domains", () => {
  expect(parsePullRequestNumber("61")).toBe(61);
  for (const bad of ["0", "-1", "61a", "abc", ""]) {
    expect(() => parsePullRequestNumber(bad)).toThrow();
  }
  expect(validateCommitSha(VALID_SHA.toUpperCase())).toBe(VALID_SHA);
  for (const bad of ["HEAD", "main", "1234", `${VALID_SHA}a`]) {
    expect(() => validateCommitSha(bad)).toThrow();
  }
  expect(validateBaseDomain("https://Partyroom.LOL/")).toBe("partyroom.lol");
  for (const bad of ["localhost", "bad domain", "partyroom.lol/path"]) {
    expect(() => validateBaseDomain(bad)).toThrow();
  }
  expect(previewAppName(61)).toBe("partyroom-pr-61");
  expect(parsePreviewAppPrNumber("partyroom-pr-61")).toBe(61);
  expect(parsePreviewAppPrNumber("Partyroom")).toBeNull();
  expect(parsePreviewAppPrNumber("partyroom-pr-0")).toBeNull();
});

test("assertTrustedPullRequest blocks forks, cross-repo PRs, and untrusted authors", () => {
  const trusted = {
    number: 61,
    baseRepo: "grantyap/partyroom",
    headRepo: "grantyap/partyroom",
    headFork: false,
    authorAssociation: "OWNER",
    headRef: "t3/live-mic-audio-stream",
    headSha: VALID_SHA,
  };
  expect(() => assertTrustedPullRequest(trusted)).not.toThrow();
  expect(() => assertTrustedPullRequest({ ...trusted, headFork: true })).toThrow(/fork/i);
  expect(() =>
    assertTrustedPullRequest({ ...trusted, headRepo: "attacker/partyroom" }),
  ).toThrow(/cross-repository/i);
  expect(() =>
    assertTrustedPullRequest({ ...trusted, headRepo: null }),
  ).toThrow(/cross-repository/i);
  expect(() =>
    assertTrustedPullRequest({ ...trusted, authorAssociation: "FIRST_TIME_CONTRIBUTOR" }),
  ).toThrow(/untrusted/i);
});

test("buildComposeCommands excludes dashboard, livekit profile, and GPU overlay", () => {
  const { buildCommand, startCommand } = buildComposeCommands("eb5gg0cdnncghtqdmygu76iq");
  expect(buildCommand).toContain("--project-name eb5gg0cdnncghtqdmygu76iq");
  expect(startCommand).toContain("--project-name eb5gg0cdnncghtqdmygu76iq");
  for (const cmd of [buildCommand, startCommand]) {
    expect(cmd).not.toContain("dashboard");
    expect(cmd).not.toContain("livekit");
    expect(cmd).not.toContain("docker-compose.amd.yaml");
    expect(cmd).not.toContain("docker-compose.nvidia.yaml");
  }
  expect(startCommand).toContain("web backend backend-deploy queue-release");
  expect(startCommand).toContain("media-worker stem-worker lyrics-worker metadata-worker annotations-worker");
});

test("buildPreviewEnvEntries isolates secrets, preserves existing ones, and never sets forbidden prod keys", () => {
  const urls = buildPreviewUrls(61);
  let counter = 0;
  const fresh = buildPreviewEnvEntries(urls, [], () => `secret-${++counter}`);
  const freshMap = new Map(fresh.map((e) => [e.key, e]));

  for (const key of PRESERVED_PREVIEW_SECRET_KEYS) {
    expect(freshMap.has(key)).toBe(true);
    expect(freshMap.get(key)?.is_buildtime).toBe(false);
    expect(freshMap.get(key)?.is_runtime).toBe(true);
    expect(freshMap.get(key)?.is_shown_once).toBe(true);
  }
  for (const entry of fresh) {
    expect(FORBIDDEN_PREVIEW_ENV_KEYS.has(entry.key)).toBe(false);
    expect(entry.is_preview).toBe(false);
  }
  expect(freshMap.get("ORIGIN")?.is_buildtime).toBe(true);
  expect(freshMap.get("PUBLIC_CONVEX_URL")?.value).toBe("https://api-pr-61.partyroom.lol");
  expect(freshMap.get("PUBLIC_CONVEX_SITE_URL")?.value).toBe("https://site-pr-61.partyroom.lol");
  expect(freshMap.get("RESEND_TEST_MODE")?.value).toBe("true");
  expect(freshMap.get("METADATA_KEEP_MODEL_WARM")?.value).toBe("false");

  const redeploy = buildPreviewEnvEntries(
    urls,
    [...PRESERVED_PREVIEW_SECRET_KEYS, "LIVEKIT_URL", "LIVEKIT_API_KEY", "LIVEKIT_API_SECRET"],
    () => {
      throw new Error("should not rotate existing secrets");
    },
  );
  const redeployKeys = new Set(redeploy.map((e) => e.key));
  for (const key of PRESERVED_PREVIEW_SECRET_KEYS) {
    expect(redeployKeys.has(key)).toBe(false);
  }
  expect(redeployKeys.has("LIVEKIT_URL")).toBe(false);
});

test("buildAppUpdatePayload routes only web and backend with noindex on all preview origins", () => {
  const urls = buildPreviewUrls(61);
  const payload = buildAppUpdatePayload({
    prNumber: 61,
    branch: "t3/live-mic-audio-stream",
    sha: VALID_SHA,
    repository: "grantyap/partyroom",
    appUuid: "eb5gg0cdnncghtqdmygu76iq",
    urls,
  });
  expect(payload.description).not.toContain("#");
  expect(payload.is_force_https_enabled).toBe(false);
  expect(payload.docker_compose_domains).toEqual([
    { name: "web", domain: "https://pr-61.partyroom.lol:3000" },
    {
      name: "backend",
      domain: "https://api-pr-61.partyroom.lol:3210,https://site-pr-61.partyroom.lol:3211",
    },
  ]);
  expect(payload.noindex_domains).toEqual([
    "https://pr-61.partyroom.lol",
    "https://api-pr-61.partyroom.lol",
    "https://site-pr-61.partyroom.lol",
  ]);
});

test("deployPreview, cleanupPreview, and pruneClosedPreviews isolate operations to the previews environment", async () => {
  const calls: Array<{ method: string; url: string; body?: unknown }> = [];
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, url, body });

    if (url.endsWith("/projects/proj1/env-previews") && method === "GET") {
      return Response.json({
        applications: [
          { uuid: "apppr61abc123", name: "partyroom-pr-61" },
          { uuid: "appother999", name: "unrelated-app" },
        ],
      });
    }
    if (url.endsWith("/applications/apppr61abc123") && method === "GET") {
      return Response.json({
        uuid: "apppr61abc123",
        name: "partyroom-pr-61",
        docker_compose_raw: "services:\n  web:\n    expose: ['3000']\n",
        docker_compose_domains: JSON.stringify({ web: { domain: "https://pr-61.partyroom.lol" } }),
      });
    }
    if (url.endsWith("/applications/apppr61abc123") && method === "PATCH") {
      return Response.json({ uuid: "apppr61abc123" });
    }
    if (url.endsWith("/applications/apppr61abc123/envs") && method === "GET") {
      return Response.json([
        { key: "BETTER_AUTH_SECRET", is_preview: false },
        { key: "ACTIVITY_WORKER_TOKEN", is_preview: false },
        { key: "WORKER_SIGNING_SECRET", is_preview: false },
      ]);
    }
    if (url.endsWith("/applications/apppr61abc123/envs/bulk") && method === "PATCH") {
      return Response.json({ ok: true });
    }
    if (url.endsWith("/deploy") && method === "POST") {
      expect(body).toEqual({ uuid: "apppr61abc123", force: false });
      return Response.json({ deployments: [{ deployment_uuid: "dep-1" }] });
    }
    if (url.endsWith("/deployments/dep-1")) {
      return Response.json({ status: "finished" });
    }
    if (url.includes("/applications/apppr61abc123?") && method === "DELETE") {
      return Response.json({ ok: true });
    }
    if (url === "https://api.github.com/repos/grantyap/partyroom/pulls/61") {
      return Response.json({
        number: 61,
        state: "closed",
        author_association: "OWNER",
        base: { repo: { full_name: "grantyap/partyroom" } },
        head: {
          ref: "t3/live-mic-audio-stream",
          sha: VALID_SHA,
          repo: { full_name: "grantyap/partyroom", fork: false },
        },
      });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }) as unknown as typeof fetch;

  const client = new CoolifyClient("https://coolify.example.com", "token", mockFetch);
  const config = {
    url: "https://coolify.example.com",
    token: "token",
    projectUuid: "proj1",
    previewsEnvUuid: "env-previews",
    serverUuid: "srv1",
    destinationUuid: "dst1",
    baseDomain: "partyroom.lol",
    repository: "grantyap/partyroom",
  };

  const deployed = await deployPreview(
    client,
    config,
    {
      number: 61,
      baseRepo: "grantyap/partyroom",
      headRepo: "grantyap/partyroom",
      headFork: false,
      authorAssociation: "OWNER",
      headRef: "t3/live-mic-audio-stream",
      headSha: VALID_SHA,
    },
    { wait: true, verify: false },
  );
  expect(deployed.created).toBe(false);
  expect(deployed.appUuid).toBe("apppr61abc123");
  expect(deployed.deploymentUuid).toBe("dep-1");

  const cleaned = await cleanupPreview(client, config, 61);
  expect(cleaned).toEqual({ deleted: true, appUuid: "apppr61abc123" });
  expect(
    calls.some(
      (c) => c.method === "DELETE" && c.url.includes("/applications/apppr61abc123?delete_volumes=true"),
    ),
  ).toBe(true);

  const pruned = await pruneClosedPreviews(client, config, undefined, mockFetch);
  expect(pruned).toEqual([{ prNumber: 61, appUuid: "apppr61abc123" }]);
  expect(calls.some((c) => c.url.includes("appother999"))).toBe(false);
});

test("deployPreview sets docker_compose_domains on POST for new apps, avoids 422 before first deploy, and recovers uninitialized shells", async () => {
  const calls: Array<{ method: string; url: string; body?: Record<string, unknown> }> = [];
  let listCount = 0;
  const expectedDomains = buildPreviewComposeDomains(buildPreviewUrls(64));

  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ method, url, body });

    if (url.endsWith("/projects/proj1/env-previews") && method === "GET") {
      listCount += 1;
      if (listCount === 1) {
        return Response.json({ applications: [] });
      }
      if (listCount === 2) {
        return Response.json({
          applications: [{ uuid: "createdpr64uuid", name: "partyroom-pr-64" }],
        });
      }
      return Response.json({
        applications: [{ uuid: "brokenpr64uuid", name: "partyroom-pr-64" }],
      });
    }
    if (url.endsWith("/applications/createdpr64uuid") && method === "GET") {
      return Response.json({
        uuid: "createdpr64uuid",
        name: "partyroom-pr-64",
        docker_compose_raw: null,
        docker_compose_domains: JSON.stringify({
          web: { domain: "https://pr-64.partyroom.lol" },
          backend: { domain: "https://api-pr-64.partyroom.lol,https://site-pr-64.partyroom.lol" },
        }),
      });
    }
    if (url.endsWith("/applications/brokenpr64uuid") && method === "GET") {
      return Response.json({
        uuid: "brokenpr64uuid",
        name: "partyroom-pr-64",
        docker_compose_raw: null,
        docker_compose_domains: null,
      });
    }
    if (url.includes("/applications/brokenpr64uuid?") && method === "DELETE") {
      return Response.json({ ok: true });
    }
    if (url.endsWith("/applications/public") && method === "POST") {
      expect(body?.docker_compose_domains).toEqual(expectedDomains);
      expect(body?.is_force_https_enabled).toBe(false);
      expect(body?.autogenerate_domain).toBe(false);
      expect(body?.git_commit_sha).toBe(VALID_SHA);
      return Response.json({ uuid: "freshpr64uuid" });
    }
    if (
      (url.endsWith("/applications/freshpr64uuid") || url.endsWith("/applications/createdpr64uuid")) &&
      method === "PATCH"
    ) {
      expect(body?.docker_compose_domains).toBeUndefined();
      expect(body?.noindex_domains).toEqual([
        "https://pr-64.partyroom.lol",
        "https://api-pr-64.partyroom.lol",
        "https://site-pr-64.partyroom.lol",
      ]);
      expect(body?.is_force_https_enabled).toBe(false);
      return Response.json({ uuid: url.split("/").pop() });
    }
    if (
      (url.endsWith("/applications/freshpr64uuid/envs") ||
        url.endsWith("/applications/createdpr64uuid/envs")) &&
      method === "GET"
    ) {
      return Response.json([]);
    }
    if (
      (url.endsWith("/applications/freshpr64uuid/envs/bulk") ||
        url.endsWith("/applications/createdpr64uuid/envs/bulk")) &&
      method === "PATCH"
    ) {
      return Response.json({ ok: true });
    }
    if (url.endsWith("/deploy") && method === "POST") {
      expect(["freshpr64uuid", "createdpr64uuid"]).toContain(String(body?.uuid));
      expect(body?.force).toBe(false);
      return Response.json({ deployments: [{ deployment_uuid: "dep-64" }] });
    }
    if (url.endsWith("/deployments/dep-64")) {
      return Response.json({ status: "finished" });
    }
    throw new Error(`Unexpected fetch: ${method} ${url}`);
  }) as unknown as typeof fetch;

  const client = new CoolifyClient("https://coolify.example.com", "token", mockFetch);
  const config = {
    url: "https://coolify.example.com",
    token: "token",
    projectUuid: "proj1",
    previewsEnvUuid: "env-previews",
    serverUuid: "srv1",
    destinationUuid: "dst1",
    baseDomain: "partyroom.lol",
    repository: "grantyap/partyroom",
  };
  const pr = {
    number: 64,
    baseRepo: "grantyap/partyroom",
    headRepo: "grantyap/partyroom",
    headFork: false,
    authorAssociation: "OWNER",
    headRef: "fix/pr-preview-trigger",
    headSha: VALID_SHA,
  };

  // Case 1: brand-new preview sets docker_compose_domains on POST and omits it on PATCH.
  const fresh = await deployPreview(client, config, pr, { wait: true, verify: false });
  expect(fresh.created).toBe(true);
  expect(fresh.appUuid).toBe("freshpr64uuid");

  // Case 2: app created with domains before first deploy completes is reused without 422.
  const retried = await deployPreview(client, config, pr, { wait: true, verify: false });
  expect(retried.created).toBe(false);
  expect(retried.appUuid).toBe("createdpr64uuid");
  expect(
    calls.some((c) => c.method === "DELETE" && c.url.includes("/applications/createdpr64uuid?")),
  ).toBe(false);

  // Case 3: uninitialized shell (missing both docker_compose_raw and docker_compose_domains) is recreated.
  const recovered = await deployPreview(client, config, pr, { wait: true, verify: false });
  expect(recovered.created).toBe(true);
  expect(recovered.appUuid).toBe("freshpr64uuid");
  expect(
    calls.some((c) => c.method === "DELETE" && c.url.includes("/applications/brokenpr64uuid?")),
  ).toBe(true);
});

test("verifyPublicPreview validates login, noindex, Better Auth session, and isolated Convex query", async () => {
  const urls = buildPreviewUrls(61);
  const mockFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    if (url === `${urls.web}/login`) {
      return new Response('<form><input type="password" /></form>', {
        status: 200,
        headers: { "x-robots-tag": "noindex, nofollow" },
      });
    }
    if (url === `${urls.web}/api/auth/get-session`) {
      if (headers.get("cookie")?.includes("better-auth.session_token=abc")) {
        return Response.json({ user: { id: "user-123", isAnonymous: true } });
      }
      return Response.json(null);
    }
    if (url === `${urls.api}/version`) {
      return new Response("0.0.1\n", { status: 200 });
    }
    if (url === `${urls.web}/api/auth/sign-in/anonymous`) {
      return new Response(JSON.stringify({ user: { id: "user-123" } }), {
        status: 200,
        headers: { "set-cookie": "better-auth.session_token=abc; Path=/; HttpOnly; Secure" },
      });
    }
    if (url === `${urls.web}/api/auth/convex/token`) {
      expect(headers.get("cookie")).toContain("better-auth.session_token=abc");
      return Response.json({ token: "jwt-token-xyz" });
    }
    if (url === `${urls.api}/api/query`) {
      expect(headers.get("authorization")).toBe("Bearer jwt-token-xyz");
      return Response.json({
        status: "success",
        value: { _id: "user-123", isAnonymous: true },
      });
    }
    throw new Error(`Unexpected verify fetch: ${url}`);
  }) as unknown as typeof fetch;

  const result = await verifyPublicPreview(urls, { timeoutMs: 5_000, fetchImpl: mockFetch });
  expect(result).toEqual({ userId: "user-123", convexVersion: "0.0.1" });
});

#!/usr/bin/env bun
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";

export const PREVIEW_APP_PREFIX = "partyroom-pr-";
export const PREVIEW_COMPOSE_BUILD_SERVICES = [
  "web",
  "backend-deploy",
  "queue-release",
  "media-worker",
  "stem-worker",
  "lyrics-worker",
  "metadata-worker",
  "annotations-worker",
] as const;

export const PREVIEW_COMPOSE_START_SERVICES = [
  "web",
  "backend",
  "backend-deploy",
  "queue-release",
  "media-worker",
  "stem-worker",
  "lyrics-worker",
  "metadata-worker",
  "annotations-worker",
] as const;

export const TRUSTED_AUTHOR_ASSOCIATIONS = new Set(["OWNER", "MEMBER", "COLLABORATOR"]);

export const PRESERVED_PREVIEW_SECRET_KEYS = [
  "BETTER_AUTH_SECRET",
  "ACTIVITY_WORKER_TOKEN",
  "WORKER_SIGNING_SECRET",
] as const;

export const FORBIDDEN_PREVIEW_ENV_KEYS = new Set([
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "STRIPE_PREMIUM_PRICE_ID",
  "RESEND_API_KEY",
  "RESEND_FROM_EMAIL",
  "RESEND_WEBHOOK_SECRET",
  "AWS_ACCESS_KEY_ID",
  "AWS_SECRET_ACCESS_KEY",
  "AWS_SESSION_TOKEN",
  "S3_ENDPOINT_URL",
  "S3_STORAGE_FILES_BUCKET",
  "S3_STORAGE_EXPORTS_BUCKET",
  "S3_STORAGE_MODULES_BUCKET",
  "S3_STORAGE_SEARCH_BUCKET",
  "S3_STORAGE_SNAPSHOT_IMPORTS_BUCKET",
  "GOOGLE_FORM_ACTION_URL",
  "GOOGLE_SHEETS_ACCESS_URL",
  "GOOGLE_SHEETS_ACCESS_SECRET",
  "LIVEKIT_URL",
  "LIVEKIT_API_KEY",
  "LIVEKIT_API_SECRET",
  "LIVEKIT_NODE_IP",
  "LIVEKIT_SIGNAL_BIND_IP",
  "LIVEKIT_MEDIA_BIND_IP",
]);

export interface PreviewUrls {
  web: string;
  api: string;
  site: string;
}

export interface CoolifyEnvEntry {
  key: string;
  value: string;
  is_preview: boolean;
  is_literal: boolean;
  is_buildtime: boolean;
  is_runtime: boolean;
  is_shown_once?: boolean;
}

export interface PullRequestTrustMetadata {
  number: number;
  baseRepo: string;
  headRepo: string | null;
  headFork: boolean;
  authorAssociation: string;
  headRef: string;
  headSha: string;
  state?: string;
}

export interface CoolifyConfig {
  url: string;
  token: string;
  projectUuid: string;
  previewsEnvUuid: string;
  serverUuid: string;
  destinationUuid: string;
  baseDomain: string;
  repository: string;
}

export function parsePullRequestNumber(raw: string | number): number {
  const value = String(raw).trim();
  if (!/^[1-9]\d*$/.test(value)) {
    throw new Error(`Invalid pull request number: ${raw}`);
  }
  return Number.parseInt(value, 10);
}

export function validateCommitSha(sha: string): string {
  const normalized = sha.trim().toLowerCase();
  if (!/^[0-9a-f]{40}$/.test(normalized)) {
    throw new Error(`Expected a 40-character hexadecimal commit SHA, got: ${sha}`);
  }
  return normalized;
}

export function validateBaseDomain(domain: string): string {
  const normalized = domain.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  if (!/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/.test(normalized)) {
    throw new Error(`Invalid preview base domain: ${domain}`);
  }
  return normalized;
}

export function previewAppName(prNumber: number): string {
  const pr = parsePullRequestNumber(prNumber);
  return `${PREVIEW_APP_PREFIX}${pr}`;
}

export function parsePreviewAppPrNumber(name: string): number | null {
  const match = /^partyroom-pr-([1-9]\d*)$/.exec(name.trim());
  return match ? Number.parseInt(match[1]!, 10) : null;
}

/**
 * Single-level subdomains under the base domain so Cloudflare Universal SSL
 * (`*.partyroom.lol`) and the existing wildcard Tunnel route apply without extra DNS.
 */
export function buildPreviewUrls(prNumber: number, baseDomain = "partyroom.lol"): PreviewUrls {
  const pr = parsePullRequestNumber(prNumber);
  const domain = validateBaseDomain(baseDomain);
  return {
    web: `https://pr-${pr}.${domain}`,
    api: `https://api-pr-${pr}.${domain}`,
    site: `https://site-pr-${pr}.${domain}`,
  };
}

export function assertTrustedPullRequest(pr: PullRequestTrustMetadata): void {
  parsePullRequestNumber(pr.number);
  validateCommitSha(pr.headSha);
  if (!pr.headRef.trim()) {
    throw new Error("Pull request head branch must be non-empty");
  }
  if (pr.headFork) {
    throw new Error(`Refusing to deploy fork pull request #${pr.number}`);
  }
  if (!pr.headRepo || pr.headRepo.toLowerCase() !== pr.baseRepo.toLowerCase()) {
    throw new Error(
      `Refusing to deploy cross-repository pull request #${pr.number} (${pr.headRepo ?? "unknown"} -> ${pr.baseRepo})`,
    );
  }
  if (!TRUSTED_AUTHOR_ASSOCIATIONS.has(pr.authorAssociation.toUpperCase())) {
    throw new Error(
      `Refusing to deploy pull request #${pr.number} from untrusted author association: ${pr.authorAssociation}`,
    );
  }
}

export function buildComposeCommands(appUuid: string): {
  buildCommand: string;
  startCommand: string;
} {
  const uuid = appUuid.trim();
  if (!/^[a-z0-9]+$/i.test(uuid)) {
    throw new Error(`Invalid Coolify application UUID: ${appUuid}`);
  }
  return {
    buildCommand: `docker compose --project-name ${uuid} -f docker-compose.yaml build ${PREVIEW_COMPOSE_BUILD_SERVICES.join(" ")}`,
    startCommand: `docker compose --project-name ${uuid} -f docker-compose.yaml up -d --remove-orphans ${PREVIEW_COMPOSE_START_SERVICES.join(" ")}`,
  };
}

export function buildPreviewEnvEntries(
  urls: PreviewUrls,
  existingKeys: Iterable<string>,
  generateSecret: () => string = () => randomBytes(32).toString("hex"),
): CoolifyEnvEntry[] {
  const present = new Set(existingKeys);
  const entries: CoolifyEnvEntry[] = [
    {
      key: "ORIGIN",
      value: urls.web,
      is_preview: false,
      is_literal: true,
      is_buildtime: true,
      is_runtime: true,
    },
    {
      key: "PUBLIC_CONVEX_URL",
      value: urls.api,
      is_preview: false,
      is_literal: true,
      is_buildtime: true,
      is_runtime: true,
    },
    {
      key: "PUBLIC_CONVEX_SITE_URL",
      value: urls.site,
      is_preview: false,
      is_literal: true,
      is_buildtime: true,
      is_runtime: true,
    },
    {
      key: "PUBLIC_FEEDBACK_FORM_URL",
      value: "https://example.com/feedback",
      is_preview: false,
      is_literal: true,
      is_buildtime: true,
      is_runtime: true,
    },
    {
      key: "CONVEX_CLOUD_ORIGIN",
      value: urls.api,
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
    {
      key: "CONVEX_SITE_ORIGIN",
      value: urls.site,
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
    {
      // Satisfies Compose interpolation; the dashboard service is never started or routed.
      key: "NEXT_PUBLIC_DEPLOYMENT_URL",
      value: urls.api,
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
    {
      key: "RESEND_TEST_MODE",
      value: "true",
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
    {
      key: "METADATA_KEEP_MODEL_WARM",
      value: "false",
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
    {
      key: "LYRICS_KEEP_MODEL_WARM",
      value: "false",
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
    {
      key: "ACTIVITY_IDLE_POLL_MS",
      value: "60000",
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
    {
      key: "DISABLE_BEACON",
      value: "true",
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
    {
      key: "DISABLE_METRICS_ENDPOINT",
      value: "true",
      is_preview: false,
      is_literal: true,
      is_buildtime: false,
      is_runtime: true,
    },
  ];

  // Generate isolated random secrets once per preview app and preserve them on redeploys.
  for (const key of PRESERVED_PREVIEW_SECRET_KEYS) {
    if (!present.has(key)) {
      entries.push({
        key,
        value: generateSecret(),
        is_preview: false,
        is_literal: true,
        is_buildtime: false,
        is_runtime: true,
        is_shown_once: true,
      });
    }
  }

  for (const entry of entries) {
    if (FORBIDDEN_PREVIEW_ENV_KEYS.has(entry.key)) {
      throw new Error(`Forbidden preview environment variable generated: ${entry.key}`);
    }
  }

  return entries;
}

export function buildPreviewComposeDomains(urls: PreviewUrls) {
  return [
    { name: "web", domain: `${urls.web}:3000` },
    { name: "backend", domain: `${urls.api}:3210,${urls.site}:3211` },
  ];
}

export function buildAppUpdatePayload(options: {
  prNumber: number;
  branch: string;
  sha: string;
  repository: string;
  appUuid: string;
  urls: PreviewUrls;
  includeComposeDomains?: boolean;
}) {
  const pr = parsePullRequestNumber(options.prNumber);
  const sha = validateCommitSha(options.sha);
  const { buildCommand, startCommand } = buildComposeCommands(options.appUuid);
  const safeRepo = options.repository.replace(/[^a-zA-Z0-9._/-]/g, "");
  const safeBranch = options.branch.replace(/[^a-zA-Z0-9._/-]/g, "");
  return {
    description: `PR ${pr} preview (${safeRepo} PR ${pr}, ${safeBranch})`,
    git_branch: options.branch,
    git_commit_sha: sha,
    is_force_https_enabled: false,
    ...(options.includeComposeDomains === false
      ? {}
      : { docker_compose_domains: buildPreviewComposeDomains(options.urls) }),
    noindex_domains: [options.urls.web, options.urls.api, options.urls.site],
    docker_compose_custom_build_command: buildCommand,
    docker_compose_custom_start_command: startCommand,
  };
}

export class CoolifyClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(url: string, token: string, fetchImpl: typeof fetch = fetch) {
    this.baseUrl = url.replace(/\/+$/, "");
    this.token = token;
    this.fetchImpl = fetchImpl;
  }

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const response = await this.fetchImpl(`${this.baseUrl}/api/v1${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${this.token}`,
        Accept: "application/json",
        "User-Agent": "partyroom-pr-preview/1.0",
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(init.headers ?? {}),
      },
    });
    const text = await response.text();
    if (!response.ok) {
      const summary = text.slice(0, 400).replace(/\s+/g, " ").trim();
      throw new Error(`Coolify ${init.method ?? "GET"} ${path} failed (${response.status}): ${summary}`);
    }
    return text ? (JSON.parse(text) as T) : (undefined as T);
  }

  async listEnvironmentApplications(
    projectUuid: string,
    environmentUuid: string,
  ): Promise<Array<{ uuid: string; name: string; status?: string }>> {
    const env = await this.request<{
      applications?: Array<{ uuid: string; name: string; status?: string }>;
    }>(`/projects/${encodeURIComponent(projectUuid)}/${encodeURIComponent(environmentUuid)}`);
    return env.applications ?? [];
  }

  async getApplication(uuid: string): Promise<{
    uuid: string;
    name: string;
    status?: string;
    docker_compose_raw?: string | null;
    docker_compose_domains?: string | null;
  }> {
    return this.request<{
      uuid: string;
      name: string;
      status?: string;
      docker_compose_raw?: string | null;
      docker_compose_domains?: string | null;
    }>(`/applications/${encodeURIComponent(uuid)}`);
  }

  async createPublicComposeApplication(body: {
    project_uuid: string;
    environment_uuid: string;
    server_uuid: string;
    destination_uuid: string;
    name: string;
    description: string;
    git_repository: string;
    git_branch: string;
    git_commit_sha: string;
    build_pack: "dockercompose";
    docker_compose_location: string;
    docker_compose_domains: Array<{ name: string; domain: string }>;
    is_force_https_enabled: false;
    autogenerate_domain?: false;
    instant_deploy: false;
  }): Promise<{ uuid: string }> {
    return this.request<{ uuid: string }>("/applications/public", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async updateApplication(uuid: string, body: Record<string, unknown>): Promise<void> {
    await this.request(`/applications/${encodeURIComponent(uuid)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    });
  }

  async listApplicationEnvKeys(uuid: string): Promise<string[]> {
    const envs = await this.request<Array<{ key: string; is_preview?: boolean }>>(
      `/applications/${encodeURIComponent(uuid)}/envs`,
    );
    return envs.filter((item) => !item.is_preview).map((item) => item.key);
  }

  async bulkUpdateApplicationEnvs(uuid: string, entries: CoolifyEnvEntry[]): Promise<void> {
    await this.request(`/applications/${encodeURIComponent(uuid)}/envs/bulk`, {
      method: "PATCH",
      body: JSON.stringify({ data: entries }),
    });
  }

  async deployApplication(uuid: string, force = false): Promise<string> {
    const result = await this.request<{
      deployments?: Array<{ deployment_uuid?: string }>;
      deployment_uuid?: string;
    }>("/deploy", {
      method: "POST",
      body: JSON.stringify({ uuid, force }),
    });
    const deploymentUuid = result.deployment_uuid ?? result.deployments?.[0]?.deployment_uuid;
    if (!deploymentUuid) {
      throw new Error(`Coolify did not return a deployment UUID for application ${uuid}`);
    }
    return deploymentUuid;
  }

  async getDeployment(deploymentUuid: string): Promise<{ status: string; commit?: string }> {
    return this.request<{ status: string; commit?: string }>(
      `/deployments/${encodeURIComponent(deploymentUuid)}`,
    );
  }

  async deleteApplication(uuid: string): Promise<void> {
    const params = new URLSearchParams({
      delete_volumes: "true",
      delete_connected_networks: "true",
      delete_configurations: "true",
      docker_cleanup: "true",
    });
    await this.request(`/applications/${encodeURIComponent(uuid)}?${params.toString()}`, {
      method: "DELETE",
    });
  }
}

export async function waitForDeployment(
  client: CoolifyClient,
  deploymentUuid: string,
  options: { timeoutMs?: number; pollMs?: number } = {},
): Promise<void> {
  const timeoutMs = options.timeoutMs ?? 25 * 60 * 1000;
  const pollMs = options.pollMs ?? 10_000;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    const deployment = await client.getDeployment(deploymentUuid);
    if (deployment.status === "finished") {
      return;
    }
    if (deployment.status === "failed" || deployment.status === "cancelled") {
      throw new Error(`Coolify deployment ${deploymentUuid} ended with status: ${deployment.status}`);
    }
    await Bun.sleep(pollMs);
  }
  throw new Error(`Timed out waiting for Coolify deployment ${deploymentUuid}`);
}

export async function fetchGitHubPullRequest(
  repository: string,
  prNumber: number,
  token?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<PullRequestTrustMetadata> {
  const pr = parsePullRequestNumber(prNumber);
  const response = await fetchImpl(`https://api.github.com/repos/${repository}/pulls/${pr}`, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "partyroom-pr-preview/1.0",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!response.ok) {
    throw new Error(`GitHub API failed fetching PR #${pr} (${response.status})`);
  }
  const data = (await response.json()) as {
    number: number;
    state: string;
    author_association: string;
    base: { repo: { full_name: string } };
    head: { ref: string; sha: string; repo: { full_name: string; fork: boolean } | null };
  };
  return {
    number: data.number,
    state: data.state,
    baseRepo: data.base.repo.full_name,
    headRepo: data.head.repo?.full_name ?? null,
    headFork: Boolean(data.head.repo?.fork),
    authorAssociation: data.author_association,
    headRef: data.head.ref,
    headSha: data.head.sha,
  };
}

function extractSetCookies(response: Response): string {
  const headerValues =
    typeof response.headers.getSetCookie === "function"
      ? response.headers.getSetCookie()
      : [response.headers.get("set-cookie") ?? ""].filter(Boolean);
  return headerValues
    .map((cookie) => cookie.split(";")[0]?.trim())
    .filter(Boolean)
    .join("; ");
}

export async function verifyPublicPreview(
  urls: PreviewUrls,
  options: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<{ userId: string; convexVersion: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const deadline = Date.now() + (options.timeoutMs ?? 120_000);
  let lastError: Error | null = null;

  while (Date.now() < deadline) {
    try {
      const loginRes = await fetchImpl(`${urls.web}/login`, { redirect: "manual" });
      if (loginRes.status !== 200) {
        throw new Error(`GET ${urls.web}/login returned HTTP ${loginRes.status}`);
      }
      const loginHtml = await loginRes.text();
      if (!loginHtml.includes('type="password"')) {
        throw new Error(`Login page at ${urls.web}/login did not render password input`);
      }
      const robotsHeader = loginRes.headers.get("x-robots-tag") ?? "";
      if (!robotsHeader.toLowerCase().includes("noindex")) {
        throw new Error(`Preview web response missing X-Robots-Tag noindex header`);
      }

      const unauthSessionRes = await fetchImpl(`${urls.web}/api/auth/get-session`, {
        redirect: "manual",
      });
      if (unauthSessionRes.status !== 200) {
        throw new Error(`GET ${urls.web}/api/auth/get-session returned HTTP ${unauthSessionRes.status}`);
      }
      const unauthSession = await unauthSessionRes.json();
      if (unauthSession !== null) {
        throw new Error("Expected unauthenticated session endpoint to return null");
      }

      const versionRes = await fetchImpl(`${urls.api}/version`, { redirect: "manual" });
      if (versionRes.status !== 200) {
        throw new Error(`GET ${urls.api}/version returned HTTP ${versionRes.status}`);
      }
      const convexVersion = (await versionRes.text()).trim();

      const anonRes = await fetchImpl(`${urls.web}/api/auth/sign-in/anonymous`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Origin: urls.web,
        },
        body: "{}",
        redirect: "manual",
      });
      if (anonRes.status !== 200) {
        throw new Error(`POST ${urls.web}/api/auth/sign-in/anonymous returned HTTP ${anonRes.status}`);
      }
      const cookieHeader = extractSetCookies(anonRes);
      if (!cookieHeader) {
        throw new Error("Anonymous sign-in did not set a session cookie");
      }

      const authSessionRes = await fetchImpl(`${urls.web}/api/auth/get-session`, {
        headers: { Cookie: cookieHeader },
        redirect: "manual",
      });
      if (authSessionRes.status !== 200) {
        throw new Error(`Authenticated get-session returned HTTP ${authSessionRes.status}`);
      }
      const authSession = (await authSessionRes.json()) as {
        user?: { id?: string; isAnonymous?: boolean };
      } | null;
      const userId = authSession?.user?.id;
      if (!userId || authSession?.user?.isAnonymous !== true) {
        throw new Error("Authenticated get-session did not return an anonymous preview user");
      }

      const tokenRes = await fetchImpl(`${urls.web}/api/auth/convex/token`, {
        headers: { Cookie: cookieHeader },
        redirect: "manual",
      });
      if (tokenRes.status !== 200) {
        throw new Error(`GET ${urls.web}/api/auth/convex/token returned HTTP ${tokenRes.status}`);
      }
      const tokenPayload = (await tokenRes.json()) as { token?: string };
      if (!tokenPayload.token) {
        throw new Error("Convex auth token endpoint returned empty token");
      }

      const queryRes = await fetchImpl(`${urls.api}/api/query`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${tokenPayload.token}`,
        },
        body: JSON.stringify({
          path: "auth:getCurrentUser",
          args: {},
          format: "json",
        }),
      });
      if (queryRes.status !== 200) {
        throw new Error(`POST ${urls.api}/api/query (auth:getCurrentUser) returned HTTP ${queryRes.status}`);
      }
      const queryPayload = (await queryRes.json()) as {
        status?: string;
        value?: { _id?: string; isAnonymous?: boolean };
      };
      if (
        queryPayload.status !== "success" ||
        queryPayload.value?._id !== userId ||
        queryPayload.value?.isAnonymous !== true
      ) {
        throw new Error("Isolated Convex auth:getCurrentUser query did not match signed-in session");
      }

      return { userId, convexVersion };
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      await Bun.sleep(5_000);
    }
  }

  throw lastError ?? new Error("Preview verification timed out");
}

export async function deployPreview(
  client: CoolifyClient,
  config: CoolifyConfig,
  pr: PullRequestTrustMetadata,
  options: {
    wait?: boolean;
    verify?: boolean;
    force?: boolean;
  } = {},
): Promise<{ appUuid: string; deploymentUuid: string; urls: PreviewUrls; created: boolean }> {
  assertTrustedPullRequest(pr);
  const name = previewAppName(pr.number);
  const urls = buildPreviewUrls(pr.number, config.baseDomain);
  const existingApps = await client.listEnvironmentApplications(
    config.projectUuid,
    config.previewsEnvUuid,
  );
  const existing = existingApps.find((app) => app.name === name);

  let appUuid: string | null = null;
  let created = false;
  let includeComposeDomains = false;
  if (existing) {
    const details = await client.getApplication(existing.uuid);
    const missingComposeRaw =
      details.docker_compose_raw === null || details.docker_compose_raw === "";
    const missingDomains = !details.docker_compose_domains || details.docker_compose_domains === "[]";
    if (missingComposeRaw && missingDomains) {
      // Coolify strips docker_compose_raw on POST /applications/public and rejects
      // docker_compose_domains on PATCH until the first deploy loads docker-compose.yaml.
      // Recreate an uninitialized shell that was created without docker_compose_domains.
      if (parsePreviewAppPrNumber(existing.name) !== pr.number) {
        throw new Error(`Refusing to recreate non-preview application ${existing.name}`);
      }
      await client.deleteApplication(existing.uuid);
    } else {
      appUuid = existing.uuid;
      includeComposeDomains = !missingComposeRaw;
    }
  }

  if (!appUuid) {
    const createdApp = await client.createPublicComposeApplication({
      project_uuid: config.projectUuid,
      environment_uuid: config.previewsEnvUuid,
      server_uuid: config.serverUuid,
      destination_uuid: config.destinationUuid,
      name,
      description: `PR ${pr.number} preview (${config.repository} PR ${pr.number})`,
      git_repository: `https://github.com/${config.repository}`,
      git_branch: pr.headRef,
      git_commit_sha: pr.headSha,
      build_pack: "dockercompose",
      docker_compose_location: "/docker-compose.yaml",
      docker_compose_domains: buildPreviewComposeDomains(urls),
      is_force_https_enabled: false,
      autogenerate_domain: false,
      instant_deploy: false,
    });
    appUuid = createdApp.uuid;
    created = true;
    includeComposeDomains = false;
  }

  await client.updateApplication(
    appUuid,
    buildAppUpdatePayload({
      prNumber: pr.number,
      branch: pr.headRef,
      sha: pr.headSha,
      repository: config.repository,
      appUuid,
      urls,
      includeComposeDomains,
    }),
  );

  const existingKeys = await client.listApplicationEnvKeys(appUuid);
  const envEntries = buildPreviewEnvEntries(urls, existingKeys);
  await client.bulkUpdateApplicationEnvs(appUuid, envEntries);

  const deploymentUuid = await client.deployApplication(appUuid, options.force ?? false);
  if (options.wait !== false) {
    await waitForDeployment(client, deploymentUuid);
  }
  if (options.verify !== false && options.wait !== false) {
    await verifyPublicPreview(urls);
  }

  return { appUuid, deploymentUuid, urls, created };
}

export async function cleanupPreview(
  client: CoolifyClient,
  config: Pick<CoolifyConfig, "projectUuid" | "previewsEnvUuid">,
  prNumber: number,
): Promise<{ deleted: boolean; appUuid?: string }> {
  const name = previewAppName(prNumber);
  const apps = await client.listEnvironmentApplications(config.projectUuid, config.previewsEnvUuid);
  const target = apps.find((app) => app.name === name);
  if (!target) {
    return { deleted: false };
  }
  if (parsePreviewAppPrNumber(target.name) !== prNumber) {
    throw new Error(`Refusing to delete non-preview application ${target.name}`);
  }
  await client.deleteApplication(target.uuid);
  return { deleted: true, appUuid: target.uuid };
}

export async function pruneClosedPreviews(
  client: CoolifyClient,
  config: Pick<CoolifyConfig, "projectUuid" | "previewsEnvUuid" | "repository">,
  githubToken?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Array<{ prNumber: number; appUuid: string }>> {
  const apps = await client.listEnvironmentApplications(config.projectUuid, config.previewsEnvUuid);
  const removed: Array<{ prNumber: number; appUuid: string }> = [];
  for (const app of apps) {
    const prNumber = parsePreviewAppPrNumber(app.name);
    if (prNumber === null) continue;
    const pr = await fetchGitHubPullRequest(config.repository, prNumber, githubToken, fetchImpl);
    if (pr.state === "closed") {
      await client.deleteApplication(app.uuid);
      removed.push({ prNumber, appUuid: app.uuid });
    }
  }
  return removed;
}

/**
 * Host-only helper on binkcentre: feeds a mode-0600 key=value file directly over stdin
 * into an isolated preview's Convex backend without ever printing or passing values to builds.
 */
export function applyConvexEnvFileOnHost(appUuid: string, envFilePath: string): string[] {
  const uuid = appUuid.trim();
  if (!/^[a-z0-9]+$/i.test(uuid)) {
    throw new Error(`Invalid Coolify application UUID: ${appUuid}`);
  }
  const fileStat = statSync(envFilePath);
  if ((fileStat.mode & 0o077) !== 0) {
    throw new Error(`Refusing to read env file with group/other permissions: ${envFilePath}`);
  }
  const raw = readFileSync(envFilePath, "utf8");
  const keys = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"))
    .map((line) => {
      const idx = line.indexOf("=");
      if (idx <= 0) {
        throw new Error(`Malformed env line in ${envFilePath}`);
      }
      return line.slice(0, idx).trim();
    });
  if (keys.length === 0) {
    throw new Error(`No environment variables found in ${envFilePath}`);
  }

  const imageLookup = spawnSync(
    "docker",
    [
      "ps",
      "-a",
      "--filter",
      `label=com.docker.compose.project=${uuid}`,
      "--filter",
      "label=com.docker.compose.service=backend-deploy",
      "--format",
      "{{.Image}}",
    ],
    { encoding: "utf8" },
  );
  const image = imageLookup.stdout.trim().split(/\r?\n/).filter(Boolean)[0];
  if (imageLookup.status !== 0 || !image) {
    throw new Error(`Could not locate backend-deploy image for preview project ${uuid}`);
  }

  const result = spawnSync(
    "docker",
    [
      "run",
      "--rm",
      "-i",
      "--network",
      uuid,
      "-v",
      `${uuid}_data:/convex/data:ro`,
      "--entrypoint",
      "bash",
      image,
      "-c",
      'set -euo pipefail; creds=/convex/data/credentials; export CONVEX_SELF_HOSTED_URL=http://backend:3210; export CONVEX_SELF_HOSTED_ADMIN_KEY="$(generate_key "$(<"$creds/instance_name")" "$(<"$creds/instance_secret")")"; bunx convex env set --force >/dev/null',
    ],
    {
      input: raw,
      stdio: ["pipe", "pipe", "pipe"],
      encoding: "utf8",
    },
  );
  if (result.status !== 0) {
    throw new Error(`Failed applying Convex env file to preview ${uuid} (exit ${result.status})`);
  }
  return keys;
}

function loadCoolifyConfigFromEnv(env: Record<string, string | undefined>): CoolifyConfig {
  const required = (key: string) => {
    const value = env[key]?.trim();
    if (!value) throw new Error(`Missing required environment variable: ${key}`);
    return value;
  };
  return {
    url: required("COOLIFY_URL"),
    token: required("COOLIFY_API_TOKEN"),
    projectUuid: required("COOLIFY_PROJECT_UUID"),
    previewsEnvUuid: required("COOLIFY_PREVIEWS_ENV_UUID"),
    serverUuid: required("COOLIFY_SERVER_UUID"),
    destinationUuid: required("COOLIFY_DESTINATION_UUID"),
    baseDomain: validateBaseDomain(env.PREVIEW_BASE_DOMAIN || "partyroom.lol"),
    repository: env.GITHUB_REPOSITORY?.trim() || "grantyap/partyroom",
  };
}

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith("--")) continue;
    const key = arg.slice(2);
    const next = argv[i + 1];
    if (!next || next.startsWith("--")) {
      flags[key] = true;
    } else {
      flags[key] = next;
      i++;
    }
  }
  return flags;
}

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);

  if (command === "verify") {
    const pr = parsePullRequestNumber(String(flags.pr ?? ""));
    const urls = buildPreviewUrls(pr, String(flags["base-domain"] ?? process.env.PREVIEW_BASE_DOMAIN ?? "partyroom.lol"));
    const result = await verifyPublicPreview(urls);
    console.log(JSON.stringify({ ok: true, pr, urls, ...result }));
    return;
  }

  if (command === "set-convex-env") {
    const appUuid = String(flags["app-uuid"] ?? "");
    const envFile = String(flags["env-file"] ?? "");
    const keys = applyConvexEnvFileOnHost(appUuid, envFile);
    console.log(JSON.stringify({ ok: true, appUuid, appliedKeys: keys }));
    return;
  }

  const config = loadCoolifyConfigFromEnv(process.env);
  const client = new CoolifyClient(config.url, config.token);
  const githubToken = process.env.GITHUB_TOKEN;

  if (command === "deploy") {
    const prNumber = parsePullRequestNumber(String(flags.pr ?? ""));
    const pr = await fetchGitHubPullRequest(config.repository, prNumber, githubToken);
    if (flags.sha) {
      const requestedSha = validateCommitSha(String(flags.sha));
      if (requestedSha !== pr.headSha.toLowerCase()) {
        throw new Error(`PR #${prNumber} head moved (${requestedSha} != ${pr.headSha})`);
      }
    }
    const result = await deployPreview(client, config, pr, {
      wait: flags["no-wait"] !== true,
      verify: flags["no-verify"] !== true,
      force: flags.force === true,
    });
    console.log(JSON.stringify({ ok: true, pr: pr.number, sha: pr.headSha, ...result }));
    return;
  }

  if (command === "cleanup") {
    const prNumber = parsePullRequestNumber(String(flags.pr ?? ""));
    const result = await cleanupPreview(client, config, prNumber);
    console.log(JSON.stringify({ ok: true, pr: prNumber, ...result }));
    return;
  }

  if (command === "prune") {
    const removed = await pruneClosedPreviews(client, config, githubToken);
    console.log(JSON.stringify({ ok: true, removed }));
    return;
  }

  if (command === "list") {
    const apps = await client.listEnvironmentApplications(config.projectUuid, config.previewsEnvUuid);
    const previews = apps
      .map((app) => ({ ...app, prNumber: parsePreviewAppPrNumber(app.name) }))
      .filter((app) => app.prNumber !== null);
    console.log(JSON.stringify({ ok: true, previews }));
    return;
  }

  throw new Error(
    "Usage: bun scripts/pr-preview.ts <deploy|cleanup|prune|list|verify|set-convex-env> [options]",
  );
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}

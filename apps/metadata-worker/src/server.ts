import type { ChildProcess } from "node:child_process";
import { ActivityWorker, runManagedProcess } from "@partyroom/activity-worker";
import {
  createExtractMetadataActivity,
  extractMetadataActivity,
  inferenceCommand,
  processResultSchema,
} from "./activity";
import {
  ensureModelAvailable,
  startOllamaProcess,
  stopModelProcess,
} from "./inference";
import {
  extractMetadata,
  loadedModel,
  ollama,
  validateDevice,
  type Device,
  type MetadataInput,
} from "./model";

export function createHealthHandler(
  health: () => Record<string, unknown>,
  onWake?: (request: Request) => Response,
) {
  return (request: Request) => {
    const pathname = new URL(request.url).pathname;
    if (request.method === "GET" && pathname === "/health") {
      return Response.json(health());
    }
    if (onWake && request.method === "POST" && pathname === "/wake") {
      return onWake(request);
    }
    return new Response("Not found", { status: 404 });
  };
}

class WarmOllamaRuntime {
  private child: ChildProcess | null = null;
  private queue: Promise<void> = Promise.resolve();

  constructor(private readonly device: Device) {}

  private async ensureRunning(signal: AbortSignal) {
    if (this.child && this.child.exitCode === null && this.child.signalCode === null) {
      return;
    }
    this.child = await startOllamaProcess(signal, this.device);
  }

  async reset() {
    const child = this.child;
    this.child = null;
    if (child) await stopModelProcess(child);
  }

  async prepareAndVerify(signal: AbortSignal) {
    await this.ensureRunning(signal);
    await ensureModelAvailable(signal);
    await extractMetadata({ title: "Example Artist - Example Song" }, this.device, 90_000, signal);
    return loadedModel(await ollama("/api/ps", undefined, 1_000, signal), this.device);
  }

  async extract(
    input: MetadataInput,
    signal: AbortSignal,
  ): Promise<{ artistName?: string; trackName?: string }> {
    const run = async () => {
      signal.throwIfAborted();
      try {
        await this.ensureRunning(signal);
        const output = await extractMetadata(input, this.device, 20_000, signal);
        return {
          ...(output.artistName ? { artistName: output.artistName } : {}),
          ...(output.trackName ? { trackName: output.trackName } : {}),
        };
      } catch (error) {
        // Reset the warm daemon on cancellation or error so subsequent jobs start clean.
        await this.reset();
        throw error;
      }
    };
    const next = this.queue.then(run, run);
    this.queue = next.then(
      () => undefined,
      () => undefined,
    );
    return await next;
  }
}

/**
 * dev:mac variants require native Ollama (`brew install ollama`).
 * When ACTIVITY_PROCESS_LOCK_PATH is unset, keeps one private Ollama daemon warm
 * on 11435 to avoid per-job cold reloads; resets on failure or cancellation.
 * Native models are cached in .cache/metadata-models; Docker mounts /models.
 */
async function main() {
  const device = validateDevice(process.env.METADATA_DEVICE ?? "cpu");
  const apiUrl =
    process.env.ACTIVITY_WORKER_API_URL ??
    (process.platform === "darwin"
      ? `http://127.0.0.1:${process.env.SITE_PROXY_PORT ?? "3211"}/activities/workers/`
      : undefined);
  const token = process.env.ACTIVITY_WORKER_TOKEN;
  if (!apiUrl || !token)
    throw new Error("ACTIVITY_WORKER_API_URL and ACTIVITY_WORKER_TOKEN are required");
  if (!Bun.which("ollama")) throw new Error("Ollama is required. On macOS: brew install ollama");

  const keepWarm =
    process.env.METADATA_KEEP_MODEL_WARM !== "false" && !process.env.ACTIVITY_PROCESS_LOCK_PATH;
  const shutdown = new AbortController();
  const warmRuntime = keepWarm ? new WarmOllamaRuntime(device) : undefined;
  let worker: ActivityWorker | undefined;
  let server: ReturnType<typeof Bun.serve> | undefined;
  const stop = async () => {
    shutdown.abort();
    await worker?.stop();
    await warmRuntime?.reset();
    server?.stop();
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void stop();
    });
  }
  try {
    let inference: {
      device: Device;
      model: string;
      sizeBytes: number;
      gpuBytes: number;
    };
    if (warmRuntime) {
      inference = await warmRuntime.prepareAndVerify(
        AbortSignal.any([shutdown.signal, AbortSignal.timeout(600_000)]),
      );
    } else {
      await runManagedProcess(inferenceCommand("prepare"), {
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(600_000)]),
        terminateTimeoutMs: 10_000,
      });
      const verified = await runManagedProcess(inferenceCommand("verify"), {
        signal: AbortSignal.any([shutdown.signal, AbortSignal.timeout(120_000)]),
        terminateTimeoutMs: 10_000,
      });
      inference = processResultSchema.parse(JSON.parse(verified.stdout)).inference;
    }
    console.log("Metadata inference verified:", inference);
    const activityHandler = warmRuntime
      ? createExtractMetadataActivity((input, signal) => warmRuntime.extract(input, signal))
      : extractMetadataActivity;
    worker = new ActivityWorker({
      apiUrl,
      token,
      workerId: process.env.ACTIVITY_WORKER_ID ?? "metadata-worker",
      taskQueue: activityHandler.definition.queue.name,
      maxConcurrentActivities: 1,
      activities: [activityHandler],
    });
    if (shutdown.signal.aborted) return;
    worker.start();
    const runningWorker = worker;
    server = Bun.serve({
      hostname: process.env.HOST ?? "127.0.0.1",
      port: Number(process.env.METADATA_WORKER_PORT ?? process.env.PORT ?? 4500),
      fetch: createHealthHandler(
        () => ({
          ...runningWorker.health(),
          inference,
          residentModel: keepWarm,
        }),
        (request) => runningWorker.handleWakeRequest(request),
      ),
    });
    console.log(`Metadata activity worker listening on ${server.url}`);
  } catch (error) {
    const interrupted = shutdown.signal.aborted;
    await stop();
    if (!interrupted) throw error;
  }
}

if (import.meta.main)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });

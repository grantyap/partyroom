import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  ActivityWorker,
  ApplicationError,
  defineHandler,
  type ActivityContext,
} from "@partyroom/activity-worker";
import { mediaActivities } from "@partyroom/media-activities";

const here = fileURLToPath(new URL(".", import.meta.url));
const apiUrl = (process.env.ACTIVITY_WORKER_API_URL ?? "http://127.0.0.1:3211/activities/workers").replace(/\/?$/, "/");
const token = process.env.ACTIVITY_WORKER_TOKEN ?? "local-dev-worker-token";
const controlPort = Number(process.env.E2E_WORKER_CONTROL_PORT ?? 4199);
const videoPath = process.env.E2E_VIDEO_PATH ?? resolve(here, "../fixtures/sample.mp4");
const audioPath = process.env.E2E_AUDIO_PATH ?? resolve(here, "../fixtures/sample.flac");

const videoBytes = new Uint8Array(await Bun.file(videoPath).arrayBuffer());
const audioBytes = new Uint8Array(await Bun.file(audioPath).arrayBuffer());

const resolveCounts = new Map<string, number>();
const holds = new Map<string, Set<() => void>>();
const released = new Set<string>();
let resolveHold: string | null = null;
let transcribeHold: string | null = null;

function waitForRelease(name: string, signal: AbortSignal): Promise<void> {
  if (released.has(name)) return Promise.resolve();
  return new Promise((done, reject) => {
    const waiters = holds.get(name) ?? new Set();
    const wake = () => {
      signal.removeEventListener("abort", onAbort);
      waiters.delete(wake);
      done();
    };
    const onAbort = () => {
      waiters.delete(wake);
      reject(signal.reason ?? new Error("Aborted"));
    };
    waiters.add(wake);
    holds.set(name, waiters);
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchSourceUrl(attemptToken: string) {
  const response = await fetch(new URL("media-source", apiUrl), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ attemptToken }),
  });
  if (!response.ok) throw new Error(`media-source failed: HTTP ${response.status}`);
  const body = (await response.json()) as { sourceUrl: string };
  return new URL(body.sourceUrl);
}

function parseSource(url: URL) {
  if (url.origin === "https://www.youtube.com" && url.pathname === "/watch") {
    const id = url.searchParams.get("v");
    if (id) return { id, title: `YouTube ${id}`, duration: 15, fail: false, retrySucceeds: false, hold: null };
  }
  const id = url.searchParams.get("id") ?? url.pathname.replace(/^\/+/, "") ?? "sample";
  const title = url.searchParams.get("title") ?? `Song ${id}`;
  const duration = Number(url.searchParams.get("duration") ?? 15);
  const fail = url.searchParams.get("fail") === "1";
  const retrySucceeds = url.searchParams.get("retrySucceeds") === "1";
  const hold = url.searchParams.get("hold");
  return { id, title, duration, fail, retrySucceeds, hold };
}

function delay(ms: number, signal: AbortSignal) {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((done, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      done();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason ?? new Error("Aborted"));
    };
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  });
}

const sampleLyricsJson = JSON.stringify({
  observations: [
    { time: 0.2, duration: 2.0, value: "Welcome" },
    { time: 2.3, duration: 2.0, value: "to" },
    { time: 4.4, duration: 2.5, value: "Partyroom" },
    { time: 7.2, duration: 3.0, value: "sing" },
    { time: 10.3, duration: 3.0, value: "along" },
  ],
});

const sampleVtt = `WEBVTT

00:00.200 --> 00:06.900
Welcome to Partyroom

00:07.200 --> 00:13.300
sing along
`;

// Convex wakes workers directly via ACTIVITY_WORKER_WAKE_URLS, so idle polling
// only acts as a low-pressure safety net against the SQLite local backend.
const idlePollIntervalMs = Number(process.env.E2E_WORKER_POLL_MS ?? 1_000);

const workers = [
  new ActivityWorker({
    apiUrl,
    token,
    workerId: "e2e-media-worker",
    taskQueue: "media",
    maxConcurrentActivities: 3,
    idlePollIntervalMs,
    activities: [
      defineHandler(mediaActivities.resolve, async (context: ActivityContext) => {
        const url = await fetchSourceUrl(context.info.attemptToken);
        const spec = parseSource(url);
        const count = (resolveCounts.get(url.href) ?? 0) + 1;
        resolveCounts.set(url.href, count);
        await context.reportProgress(0.5, "Resolving media");
        if (resolveHold) await waitForRelease(resolveHold, context.signal);
        if (spec.fail && (!spec.retrySucceeds || count === 1)) {
          throw new ApplicationError("Video is private or unavailable", "UnsupportedMedia", true);
        }
        return {
          extractor: "e2e",
          sourceId: spec.id,
          title: spec.title,
          duration: spec.duration,
        };
      }),
      defineHandler(mediaActivities.download, async (context: ActivityContext) => {
        const url = await fetchSourceUrl(context.info.attemptToken);
        const spec = parseSource(url);
        await context.reportProgress(0.5, "Downloading media");
        if (spec.hold) {
          await waitForRelease(spec.hold, context.signal);
        }
        await context.reportProgress(1, "Uploading media");
        const artifactId = await context.uploadArtifact(
          "artifactId",
          videoBytes,
          "video/mp4",
        );
        return {
          artifactId,
          duration: spec.duration,
          fileName: "source.mp4",
          contentType: "video/mp4",
        };
      }),
      defineHandler(mediaActivities.ingest, async (context: ActivityContext) => {
        const url = await fetchSourceUrl(context.info.attemptToken);
        const spec = parseSource(url);
        await context.reportProgress(0.5, "Downloading media");
        if (spec.hold) {
          await waitForRelease(spec.hold, context.signal);
        }
        await context.reportProgress(1, "Uploading media");
        const [videoArtifactId, audioArtifactId] = await Promise.all([
          context.uploadArtifact("videoArtifactId", videoBytes, "video/mp4"),
          context.uploadArtifact("audioArtifactId", audioBytes, "audio/flac"),
        ]);
        return {
          videoArtifactId,
          audioArtifactId,
          duration: spec.duration,
          videoContentType: "video/mp4",
          audioContentType: "audio/flac",
        };
      }),
      defineHandler(mediaActivities.extractAudio, async (context: ActivityContext) => {
        await context.reportProgress(0.5, "Extracting audio");
        const artifactId = await context.uploadArtifact(
          "artifactId",
          audioBytes,
          "audio/flac",
        );
        return { artifactId, duration: 15, contentType: "audio/flac" };
      }),
      defineHandler(mediaActivities.mux, async (context: ActivityContext) => {
        await context.reportProgress(0.5, "Building final video");
        const artifactId = await context.uploadArtifact(
          "artifactId",
          videoBytes,
          "video/mp4",
        );
        return { artifactId, duration: 15, contentType: "video/mp4" };
      }),
    ],
  }),
  new ActivityWorker({
    apiUrl,
    token,
    workerId: "e2e-stem-worker",
    taskQueue: "stems",
    maxConcurrentActivities: 1,
    idlePollIntervalMs,
    activities: [
      defineHandler(mediaActivities.separate, async (context: ActivityContext) => {
        await context.reportProgress(0.5, "Separating stems");
        const [instrumentalArtifactId, vocalsArtifactId] = await Promise.all([
          context.uploadArtifact("instrumentalArtifactId", audioBytes, "audio/flac"),
          context.uploadArtifact("vocalsArtifactId", audioBytes, "audio/flac"),
        ]);
        return {
          instrumentalArtifactId,
          vocalsArtifactId,
          contentType: "audio/flac",
          model: "e2e-mock",
        };
      }),
    ],
  }),
  new ActivityWorker({
    apiUrl,
    token,
    workerId: "e2e-lyrics-worker",
    taskQueue: "lyrics",
    maxConcurrentActivities: 1,
    idlePollIntervalMs,
    activities: [
      defineHandler(mediaActivities.transcribe, async (context: ActivityContext) => {
        await context.reportProgress(0.625, "Transcribed and aligned chunk 1 of 2");
        if (transcribeHold) await waitForRelease(transcribeHold, context.signal);
        const delayMs = Number(process.env.E2E_TRANSCRIBE_DELAY_MS ?? 0);
        await delay(delayMs, context.signal);
        const [lyricsArtifactId, timedLyricsArtifactId] = await Promise.all([
          context.uploadArtifact("lyricsArtifactId", sampleVtt, "text/vtt"),
          context.uploadArtifact("timedLyricsArtifactId", sampleLyricsJson, "application/json"),
        ]);
        return {
          lyricsArtifactId,
          timedLyricsArtifactId,
          contentType: "application/json",
          model: "e2e-mock",
          language: "en",
        };
      }),
      defineHandler(mediaActivities.alignLyrics, async (context: ActivityContext) => {
        const timedLyricsArtifactId = await context.uploadArtifact(
          "timedLyricsArtifactId",
          sampleLyricsJson,
          "application/json",
        );
        return {
          timedLyricsArtifactId,
          contentType: "application/json",
          model: "e2e-mock",
          language: "en",
        };
      }),
    ],
  }),
  new ActivityWorker({
    apiUrl,
    token,
    workerId: "e2e-metadata-worker",
    taskQueue: "metadata",
    maxConcurrentActivities: 1,
    idlePollIntervalMs,
    activities: [
      defineHandler(mediaActivities.extractMetadata, async () => ({})),
    ],
  }),
  new ActivityWorker({
    apiUrl,
    token,
    workerId: "e2e-annotations-worker",
    taskQueue: "annotations",
    maxConcurrentActivities: 1,
    idlePollIntervalMs,
    activities: [
      defineHandler(mediaActivities.analyzeMelody, async (context: ActivityContext) => {
        const artifactId = await context.uploadArtifact("artifactId", "{}", "application/json");
        return { artifactId, contentType: "application/json", model: "e2e-mock" };
      }),
      defineHandler(mediaActivities.assembleAnnotations, async (context: ActivityContext) => {
        const [annotationsArtifactId, midiArtifactId, musicXmlArtifactId] = await Promise.all([
          context.uploadArtifact("annotationsArtifactId", "{}", "application/json"),
          context.uploadArtifact("midiArtifactId", "MThd", "audio/midi"),
          context.uploadArtifact("musicXmlArtifactId", "<score-partwise/>", "application/xml"),
        ]);
        return {
          annotationsArtifactId,
          midiArtifactId,
          musicXmlArtifactId,
          contentType: "application/json",
        };
      }),
    ],
  }),
];

const workersByQueue = new Map<string, ActivityWorker>(
  workers.map((worker) => [worker.health().taskQueue, worker]),
);

for (const worker of workers) worker.start();

const server = Bun.serve({
  port: controlPort,
  hostname: "127.0.0.1",
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return Response.json({ ok: true });
    if (url.pathname === "/youtubei/v1/search" && request.method === "POST") {
      const { query } = await request.json() as { query: string };
      const contents = query === "party band" ? ["a", "b"].map((suffix) => ({
        videoRenderer: {
          videoId: `partyroom-${suffix}`,
          title: { runs: [{ text: `Track ${suffix}` }] },
          ownerText: { runs: [{ text: "Party Band" }] },
          lengthText: { simpleText: "3:45" },
        },
      })) : [];
      const sectionListRenderer = { contents: [{ itemSectionRenderer: { contents } }] };
      return Response.json({
        contents: { twoColumnSearchResultsRenderer: { primaryContents: { sectionListRenderer } } },
      });
    }
    if (url.pathname === "/api/search") return Response.json([]);
    if (request.method === "POST" && url.pathname.startsWith("/wake/")) {
      const queue = url.pathname.slice("/wake/".length);
      const worker = workersByQueue.get(queue);
      return worker ? worker.handleWakeRequest(request) : new Response("Not found", { status: 404 });
    }
    if (request.method === "POST" && url.pathname === "/hold") {
      const stage = url.searchParams.get("stage");
      const name = url.searchParams.get("name");
      if (stage === "resolve" && name) resolveHold = name;
      if (stage === "transcribe" && name) {
        released.delete(name);
        transcribeHold = name;
      }
      return Response.json({ ok: true, stage, name });
    }
    if (request.method === "POST" && url.pathname === "/release") {
      const name = url.searchParams.get("name");
      if (name) {
        if (resolveHold === name) resolveHold = null;
        if (transcribeHold === name) transcribeHold = null;
        released.add(name);
        for (const wake of holds.get(name) ?? []) wake();
        holds.delete(name);
      }
      return Response.json({ ok: true, released: name });
    }
    if (request.method === "POST" && url.pathname === "/reset") {
      resolveCounts.clear();
      released.clear();
      resolveHold = null;
      transcribeHold = null;
      for (const waiters of holds.values()) {
        for (const wake of waiters) wake();
      }
      holds.clear();
      return Response.json({ ok: true });
    }
    return new Response("Not found", { status: 404 });
  },
});

console.log(`E2E mock worker ready on http://127.0.0.1:${server.port} (API: ${apiUrl})`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, async () => {
    await Promise.all(workers.map((worker) => worker.stop()));
    server.stop();
    process.exit(0);
  });
}

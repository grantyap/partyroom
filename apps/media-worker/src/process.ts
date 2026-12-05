import { basename, extname, join } from "node:path";
import {
  ApplicationError,
  type ActivityContext,
  type ArtifactId,
} from "@partyroom/activity-worker";
import { z } from "zod";
import { assertSafeSourceUrl } from "./network";

const maxDuration = Number(process.env.MAX_MEDIA_DURATION_SECONDS ?? 1_200);
const maxBytes = Number(process.env.MAX_MEDIA_BYTES ?? 2_147_483_648);

type OperationRequest =
  | { kind: "resolve"; input: { sourceUrl: string } }
  | { kind: "download"; input: { sourceUrl: string } }
  | { kind: "ingest"; input: { sourceUrl: string } }
  | { kind: "extractAudio"; input: { sourceUrl: string } }
  | {
      kind: "mux";
      input: { videoUrl: string; instrumentalUrl: string };
    };

type WorkerResult = Record<string, string | number | boolean | null>;

export type MediaActivityReporter = {
  /**
   * Publishes the current overall progress for a media activity.
   *
   * @param stage - Descriptive identifier for the operation currently running.
   *   The activity adapter currently uses this for call-site context only.
   * @param progress - Overall activity completion normalized to the inclusive
   *   range `0..1`, where `1` means 100%. Pass `undefined` to send a heartbeat
   *   without changing the stored progress value.
   * @param message - Optional user-facing description of the current operation.
   * @param force - Compatibility hint requesting an immediate report. The
   *   current activity adapter already publishes every call immediately.
   */
  progress(
    stage: string,
    progress: number | undefined,
    message?: string,
    force?: boolean,
  ): Promise<void>;
  runProcess: ActivityContext["runProcess"];
  uploadArtifact: ActivityContext["uploadArtifact"];
  signal?: AbortSignal;
};

type ProcessReporter = MediaActivityReporter;
type LineHandler = (line: string) => void | Promise<void>;

const ytDlpFormatsPrefix = "partyroom-formats:";
const jsonOutputSchema = z.string().transform((value, context): unknown => {
  try {
    return JSON.parse(value);
  } catch {
    context.addIssue({ code: "custom", message: "Invalid JSON" });
    return z.NEVER;
  }
});
const ytDlpMetadataSchema = z
  .object({
    id: z.string().min(1),
    extractor_key: z.string().min(1).nullish(),
    extractor: z.string().min(1).nullish(),
    title: z.string().nullish(),
    duration: z.number().finite().nonnegative().nullish(),
    track: z.string().min(1).nullish(),
    artist: z.string().min(1).nullish(),
    artists: z.array(z.string().min(1)).nullish(),
    album: z.string().min(1).nullish(),
  })
  .passthrough()
  .refine((metadata) => metadata.extractor_key || metadata.extractor, {
    message: "yt-dlp did not return a stable extractor identity",
    path: ["extractor"],
  });
const ytDlpSelectedFormatsSchema = z.array(
  z
    .object({
      format_id: z.string().min(1),
      filesize: z.number().finite().positive().nullish(),
      filesize_approx: z.number().finite().positive().nullish(),
    })
    .passthrough()
    .transform((format) => ({
      id: format.format_id,
      size: format.filesize ?? format.filesize_approx ?? undefined,
    })),
);
const byteCountSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().finite().nonnegative());
const totalByteCountSchema = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().finite().positive());
const ytDlpProgressFieldsSchema = z.union([
  z
    .tuple([z.string().min(1), byteCountSchema, totalByteCountSchema])
    .transform(([formatId, downloaded, total]) => ({ formatId, downloaded, total })),
  z
    .tuple([byteCountSchema, totalByteCountSchema])
    .transform(([downloaded, total]) => ({ formatId: undefined, downloaded, total })),
]);

export function parseYtDlpMetadata(output: string) {
  return jsonOutputSchema.pipe(ytDlpMetadataSchema).parse(output);
}

async function resolveSource(sourceUrl: string, reporter: ProcessReporter) {
  await assertSafeSourceUrl(sourceUrl);
  let metadataJson = "";
  await run(
    ["yt-dlp", "--no-playlist", "--dump-single-json", "--skip-download", sourceUrl],
    (line) => {
      metadataJson += line;
    },
    reporter,
  );
  const metadata = parseYtDlpMetadata(metadataJson);
  if (metadata.duration && metadata.duration > maxDuration) {
    throw new ApplicationError(
      "Media exceeds MAX_MEDIA_DURATION_SECONDS",
      "MediaTooLong",
      true,
    );
  }
  return metadata;
}

async function run(
  command: string[],
  onStdout?: LineHandler,
  reporter?: ProcessReporter,
  onStderr?: LineHandler,
) {
  return await reporter!.runProcess(command, {
    onStdoutLine: async (line) => {
      console.log(line);
      await onStdout?.(line);
    },
    onStderrLine: async (line) => {
      console.error(line);
      await onStderr?.(line);
    },
  });
}

export function ytDlpDownloadProgress(line: string) {
  const progress = parseYtDlpProgress(line);
  return progress && Math.min(1, progress.downloaded / progress.total);
}

function parseYtDlpProgress(line: string) {
  if (!line.startsWith("download:")) return undefined;
  const parsed = ytDlpProgressFieldsSchema.safeParse(line.slice("download:".length).split("|"));
  return parsed.success ? parsed.data : undefined;
}

/**
 * Combines yt-dlp's per-format progress into one byte-weighted activity value.
 *
 * `ytDlpDownloadCommand` requests two machine-readable record types:
 *
 * - `partyroom-formats:<json>` is emitted once by `before_dl` on stdout. It
 *   describes every selected format and its exact or estimated byte size.
 * - `download:<format-id>|<downloaded-bytes>|<total-bytes>` is normally emitted
 *   on stderr for each progress update. Separate video, audio, and additional
 *   tracks each start their own byte counter at zero.
 *
 * `configure` stores the selected formats before downloading begins. `update`
 * records the current fraction for one format and returns the sum of every
 * format's completed bytes divided by their combined size. If selected sizes
 * are unavailable, formats receive equal weight. Returned progress is
 * monotonic so retries or corrected estimates cannot move the UI backward.
 */
export class YtDlpProgressAggregator {
  private configured = false;
  private selectedFormats: Array<{ id: string; size?: number }> = [];
  private progressByFormat = new Map<string, number>();
  private lastProgress = 0;

  /** Parses the one-time selected-format record written to stdout. */
  configure(line: string) {
    if (!line.startsWith(ytDlpFormatsPrefix)) return false;
    this.configured = true;
    const parsed = jsonOutputSchema
      .pipe(ytDlpSelectedFormatsSchema)
      .safeParse(line.slice(ytDlpFormatsPrefix.length));
    this.selectedFormats = parsed.success ? parsed.data : [];
    return true;
  }

  /** Parses one per-format progress record and returns aggregate progress. */
  update(line: string) {
    if (!this.configured) return undefined;
    const progress = parseYtDlpProgress(line);
    if (!progress?.formatId) return undefined;
    const { formatId, downloaded, total } = progress;
    this.progressByFormat.set(formatId, Math.min(1, Math.max(0, downloaded / total)));

    const selected =
      this.selectedFormats.length > 0 ? this.selectedFormats : [{ id: formatId, size: total }];
    if (!selected.some((format) => format.id === formatId)) {
      this.lastProgress = Math.max(this.lastProgress, Math.min(1, Math.max(0, downloaded / total)));
      return this.lastProgress;
    }
    const allSizesKnown = selected.every((format) => format.size !== undefined);
    const weightedProgress = allSizesKnown
      ? selected.reduce(
          (sum, format) => sum + (format.size ?? 0) * (this.progressByFormat.get(format.id) ?? 0),
          0,
        ) / selected.reduce((sum, format) => sum + (format.size ?? 0), 0)
      : selected.reduce((sum, format) => sum + (this.progressByFormat.get(format.id) ?? 0), 0) /
        selected.length;
    this.lastProgress = Math.max(this.lastProgress, Math.min(1, weightedProgress));
    return this.lastProgress;
  }
}

export function ytDlpDownloadCommand(sourceUrl: string, dir: string) {
  return [
    "yt-dlp",
    "--no-playlist",
    "--concurrent-fragments",
    "8",
    "--format",
    "bv[height<=720][ext=mp4][vcodec^=avc1]+ba/b[height<=720][ext=mp4][vcodec^=avc1][acodec^=mp4a]",
    "--merge-output-format",
    "mp4",
    "--postprocessor-args",
    "Merger+ffmpeg_o:-c:v copy -c:a aac -b:a 256k",
    "--newline",
    "--progress",
    "--max-filesize",
    String(maxBytes),
    "--progress-template",
    "download:download:%(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes,progress.total_bytes_estimate)s",
    "--output",
    join(dir, "source.%(ext)s"),
    "--print",
    "before_dl:partyroom-formats:%(requested_formats.:.{format_id,filesize,filesize_approx}|[])j",
    "--print",
    "after_move:filepath",
    sourceUrl,
  ];
}

export function ytDlpIngestCommand(sourceUrl: string, dir: string) {
  return [
    "yt-dlp",
    "--no-playlist",
    "--concurrent-fragments",
    "8",
    "--format",
    "bv[height<=720][ext=mp4][vcodec^=avc1]+ba/b[height<=720][ext=mp4][vcodec^=avc1][acodec^=mp4a]",
    // Merge losslessly into MKV so audio is never re-encoded to AAC before separation.
    "--merge-output-format",
    "mkv",
    "--postprocessor-args",
    "Merger+ffmpeg_o:-c copy",
    "--newline",
    "--progress",
    "--max-filesize",
    String(maxBytes),
    "--progress-template",
    "download:download:%(info.format_id)s|%(progress.downloaded_bytes)s|%(progress.total_bytes,progress.total_bytes_estimate)s",
    "--output",
    join(dir, "raw.%(ext)s"),
    "--print",
    "before_dl:partyroom-formats:%(requested_formats.:.{format_id,filesize,filesize_approx}|[])j",
    "--print",
    "after_move:filepath",
    sourceUrl,
  ];
}

export function ingestSplitFfmpegCommand(input: string, videoOut: string, audioOut: string) {
  return [
    "ffmpeg",
    "-nostdin",
    "-nostats",
    "-y",
    "-i",
    input,
    "-map",
    "0:v:0",
    "-an",
    "-c:v",
    "copy",
    "-movflags",
    "+faststart",
    videoOut,
    "-map",
    "0:a:0",
    "-vn",
    "-c:a",
    "flac",
    "-compression_level",
    "1",
    "-ar",
    "44100",
    "-ac",
    "2",
    audioOut,
    "-stats_period",
    "1",
    "-progress",
    "pipe:1",
  ];
}

export async function reportFinalUpload(
  reporter: Pick<MediaActivityReporter, "progress">,
  message: string,
) {
  await reporter.progress("uploading", 1, message, true);
}

export function muxFfmpegCommand(video: string, instrumental: string, output: string) {
  return [
    "ffmpeg",
    "-nostdin",
    "-nostats",
    "-y",
    "-i",
    video,
    "-i",
    instrumental,
    "-map",
    "0:v:0",
    "-map",
    "1:a:0",
    "-c:v",
    "copy",
    "-c:a",
    "aac",
    "-b:a",
    "256k",
    "-shortest",
    "-movflags",
    "+faststart",
    "-stats_period",
    "1",
    "-progress",
    "pipe:1",
    output,
  ];
}

async function downloadFile(url: string, path: string, signal?: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) {
    throw new Error(`Unable to download input: HTTP ${response.status}`);
  }
  const declaredLength = Number(response.headers.get("content-length") ?? 0);
  if (declaredLength > maxBytes) throw new Error("Input exceeds MAX_MEDIA_BYTES");
  const reader = response.body.getReader();
  const writer = Bun.file(path).writer();
  let received = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      received += value.byteLength;
      if (received > maxBytes) throw new Error("Input exceeds MAX_MEDIA_BYTES");
      writer.write(value);
    }
  } finally {
    await writer.end();
  }
}

function contentTypeFor(path: string) {
  switch (extname(path).toLowerCase()) {
    case ".mp4":
      return "video/mp4";
    case ".webm":
      return "video/webm";
    case ".mkv":
      return "video/x-matroska";
    case ".flac":
      return "audio/flac";
    case ".wav":
      return "audio/wav";
    default:
      return "application/octet-stream";
  }
}

async function uploadOutput(reporter: ProcessReporter, slot: string, path: string) {
  if (Bun.file(path).size > maxBytes) throw new Error("Output exceeds MAX_MEDIA_BYTES");
  return await reporter.uploadArtifact(slot, Bun.file(path), contentTypeFor(path));
}

async function probeDuration(path: string, reporter: ProcessReporter) {
  let output = "";
  await run(
    [
      "ffprobe",
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=nw=1:nk=1",
      path,
    ],
    (line) => {
      output += line;
    },
    reporter,
  );
  const duration = Number(output);
  if (!Number.isFinite(duration) || duration <= 0)
    throw new Error("Unable to determine media duration");
  if (duration > maxDuration) throw new Error("Media exceeds MAX_MEDIA_DURATION_SECONDS");
  return duration;
}

async function runFfmpeg(
  command: string[],
  duration: number,
  reporter: ProcessReporter,
  stage: string,
) {
  let block: Record<string, string> = {};
  await run(
    command,
    async (line) => {
      const separator = line.indexOf("=");
      if (separator < 0) return;
      block[line.slice(0, separator)] = line.slice(separator + 1);
      if (line.startsWith("progress=")) {
        const progress = ffmpegProgress(block.out_time_us, duration);
        if (progress !== undefined) await reporter.progress(stage, progress);
        block = {};
      }
    },
    reporter,
  );
}

export function ffmpegProgress(outTimeUs: string | undefined, durationSeconds: number) {
  const parsedOutTimeUs = Number(outTimeUs);
  if (
    !outTimeUs ||
    !Number.isFinite(parsedOutTimeUs) ||
    !Number.isFinite(durationSeconds) ||
    durationSeconds <= 0
  ) {
    return undefined;
  }
  return Math.min(1, Math.max(0, parsedOutTimeUs / 1_000_000 / durationSeconds));
}

async function processDownload(
  request: Extract<OperationRequest, { kind: "download" }>,
  reporter: ProcessReporter,
  dir: string,
) {
  await assertSafeSourceUrl(request.input.sourceUrl);
  let outputPath = "";
  const downloadProgress = new YtDlpProgressAggregator();
  await reporter.progress("downloading", 0, "Downloading source", true);
  const reportDownloadProgress = async (line: string) => {
    if (!line.startsWith("download:")) return;
    await reporter.progress("downloading", downloadProgress.update(line));
  };
  await run(
    ytDlpDownloadCommand(request.input.sourceUrl, dir),
    async (line) => {
      // yt-dlp writes the before_dl format inventory and final filepath to
      // stdout. Progress can also appear here with some downloader/configs.
      if (downloadProgress.configure(line)) {
        return;
      } else if (line.startsWith("download:")) {
        await reportDownloadProgress(line);
      } else if (line.trim()) {
        outputPath = line.trim();
      }
    },
    reporter,
    // yt-dlp normally writes progress-template records to stderr.
    reportDownloadProgress,
  );
  if (!outputPath || !outputPath.startsWith(dir) || !(await Bun.file(outputPath).exists())) {
    throw new Error("yt-dlp did not produce the expected output file");
  }

  await reportFinalUpload(reporter, "Uploading source");
  const artifactId = await uploadOutput(reporter, "artifactId", outputPath);
  return {
    artifactId,
    duration: await probeDuration(outputPath, reporter),
    fileName: basename(outputPath),
    contentType: contentTypeFor(outputPath),
  } satisfies WorkerResult;
}

async function processResolve(
  request: Extract<OperationRequest, { kind: "resolve" }>,
  reporter: ProcessReporter,
) {
  await reporter.progress("resolving", 0, "Resolving media source", true);
  const metadata = await resolveSource(request.input.sourceUrl, reporter);
  const artist = metadata.artist ?? metadata.artists?.join(", ") ?? undefined;
  return {
    extractor: metadata.extractor_key ?? metadata.extractor ?? "unknown",
    sourceId: metadata.id!,
    title: metadata.title ?? "Untitled media",
    duration: metadata.duration ?? 0,
    ...(metadata.track ? { track: metadata.track } : {}),
    ...(artist ? { artist } : {}),
    ...(metadata.album ? { album: metadata.album } : {}),
  } satisfies WorkerResult;
}

async function processIngest(
  request: Extract<OperationRequest, { kind: "ingest" }>,
  reporter: ProcessReporter,
  dir: string,
) {
  await assertSafeSourceUrl(request.input.sourceUrl);
  let outputPath = "";
  const downloadProgress = new YtDlpProgressAggregator();
  const reportDownloadProgress = async (line: string) => {
    const progress = downloadProgress.update(line);
    if (progress === undefined) return;
    await reporter.progress("downloading", progress * 0.75, "Downloading media");
  };
  await reporter.progress("downloading", 0, "Downloading media", true);
  await run(
    ytDlpIngestCommand(request.input.sourceUrl, dir),
    async (line) => {
      if (downloadProgress.configure(line)) {
        return;
      } else if (line.startsWith("download:")) {
        await reportDownloadProgress(line);
      } else if (line.trim()) {
        outputPath = line.trim();
      }
    },
    reporter,
    reportDownloadProgress,
  );
  if (!outputPath || !outputPath.startsWith(dir) || !(await Bun.file(outputPath).exists())) {
    throw new Error("yt-dlp did not produce the expected output file");
  }

  const duration = await probeDuration(outputPath, reporter);
  const videoOut = join(dir, "video.mp4");
  const audioOut = join(dir, "audio.flac");
  await reporter.progress("extracting", 0.75, "Preparing video and audio streams", true);
  await runFfmpeg(
    ingestSplitFfmpegCommand(outputPath, videoOut, audioOut),
    duration,
    {
      ...reporter,
      progress: async (stage, progress, message, force) => {
        const scaled = progress === undefined ? undefined : 0.75 + progress * 0.15;
        await reporter.progress(stage, scaled, message, force);
      },
    },
    "extracting",
  );
  await reporter.progress("uploading", 0.9, "Uploading source streams", true);
  const [videoArtifactId, audioArtifactId] = await Promise.all([
    uploadOutput(reporter, "videoArtifactId", videoOut),
    uploadOutput(reporter, "audioArtifactId", audioOut),
  ]);
  await reportFinalUpload(reporter, "Uploaded source streams");
  return {
    videoArtifactId,
    audioArtifactId,
    duration,
    videoContentType: "video/mp4",
    audioContentType: "audio/flac",
  };
}

async function processExtractAudio(
  request: Extract<OperationRequest, { kind: "extractAudio" }>,
  reporter: ProcessReporter,
  dir: string,
) {
  const input = join(dir, "source");
  const output = join(dir, "audio.flac");
  await reporter.progress("extracting", 0, "Downloading source audio", true);
  await downloadFile(request.input.sourceUrl, input, reporter.signal);
  const duration = await probeDuration(input, reporter);
  await runFfmpeg(
    [
      "ffmpeg",
      "-nostdin",
      "-nostats",
      "-y",
      "-i",
      input,
      "-vn",
      "-map",
      "0:a:0",
      "-c:a",
      "flac",
      "-compression_level",
      "1",
      "-ar",
      "44100",
      "-ac",
      "2",
      "-stats_period",
      "1",
      "-progress",
      "pipe:1",
      output,
    ],
    duration,
    reporter,
    "extracting",
  );
  await reportFinalUpload(reporter, "Uploading extracted audio");
  return {
    artifactId: await uploadOutput(reporter, "artifactId", output),
    duration,
    contentType: "audio/flac",
  };
}

async function processMux(
  request: Extract<OperationRequest, { kind: "mux" }>,
  reporter: ProcessReporter,
  dir: string,
) {
  const video = join(dir, "video");
  const instrumental = join(dir, "instrumental");
  const output = join(dir, "karaoke.mp4");
  await reporter.progress("muxing", 0, "Downloading media streams", true);
  await Promise.all([
    downloadFile(request.input.videoUrl, video, reporter.signal),
    downloadFile(request.input.instrumentalUrl, instrumental, reporter.signal),
  ]);
  const inputDuration = await probeDuration(video, reporter);
  await runFfmpeg(muxFfmpegCommand(video, instrumental, output), inputDuration, reporter, "muxing");
  const duration = await probeDuration(output, reporter);
  await reportFinalUpload(reporter, "Uploading final media");
  return {
    artifactId: await uploadOutput(reporter, "artifactId", output),
    duration,
    contentType: "video/mp4",
  };
}

async function sourceUrl(attemptToken: string, signal?: AbortSignal) {
  const apiUrl = process.env.ACTIVITY_WORKER_API_URL;
  const token = process.env.ACTIVITY_WORKER_TOKEN;
  if (!apiUrl || !token) throw new Error("Activity worker API is not configured");
  const response = await fetch(new URL("media-source", apiUrl), {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ attemptToken }),
    signal,
  });
  if (!response.ok) throw new Error(`Media source request failed with HTTP ${response.status}`);
  const body = (await response.json()) as { sourceUrl?: string };
  if (!body.sourceUrl) throw new Error("Media source response did not include sourceUrl");
  return body.sourceUrl;
}

export async function resolveActivity(attemptToken: string, reporter: MediaActivityReporter) {
  return await processResolve(
    {
      kind: "resolve",
      input: { sourceUrl: await sourceUrl(attemptToken, reporter.signal) },
    } as Extract<OperationRequest, { kind: "resolve" }>,
    reporter,
  );
}

export async function downloadActivity(
  attemptToken: string,
  reporter: MediaActivityReporter,
  directory: string,
) {
  const result = await processDownload(
    {
      kind: "download",
      input: { sourceUrl: await sourceUrl(attemptToken, reporter.signal) },
    } as Extract<OperationRequest, { kind: "download" }>,
    reporter,
    directory,
  );
  return { ...result, artifactId: result.artifactId as ArtifactId };
}

export async function ingestActivity(
  attemptToken: string,
  reporter: MediaActivityReporter,
  directory: string,
) {
  const result = await processIngest(
    {
      kind: "ingest",
      input: { sourceUrl: await sourceUrl(attemptToken, reporter.signal) },
    } as Extract<OperationRequest, { kind: "ingest" }>,
    reporter,
    directory,
  );
  return {
    ...result,
    videoArtifactId: result.videoArtifactId as ArtifactId,
    audioArtifactId: result.audioArtifactId as ArtifactId,
  };
}

export async function extractAudioActivity(
  sourceUrl: string,
  reporter: MediaActivityReporter,
  directory: string,
) {
  const result = await processExtractAudio(
    { kind: "extractAudio", input: { sourceUrl } } as Extract<
      OperationRequest,
      { kind: "extractAudio" }
    >,
    reporter,
    directory,
  );
  return { ...result, artifactId: result.artifactId as ArtifactId };
}

export async function muxActivity(
  videoUrl: string,
  instrumentalUrl: string,
  reporter: MediaActivityReporter,
  directory: string,
) {
  const result = await processMux(
    { kind: "mux", input: { videoUrl, instrumentalUrl } } as Extract<
      OperationRequest,
      { kind: "mux" }
    >,
    reporter,
    directory,
  );
  return { ...result, artifactId: result.artifactId as ArtifactId };
}

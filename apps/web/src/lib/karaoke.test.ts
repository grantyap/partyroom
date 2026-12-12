import { describe, expect, test } from "bun:test";
import {
  findKaraokeCue,
  karaokeWordProgress,
  lyricsIntoCues,
  parseJamsDocument,
  parseKaraokeJams,
  parseLyricObservations,
  resolveKaraokeOverlay,
} from "./karaoke";

const jamsDocument = (annotations: unknown[]) => ({
  file_metadata: {
    identifiers: { sourceId: "fixture" },
    artist: "Artist",
    title: "Song",
    release: "",
    duration: 180,
    jams_version: "0.3.5",
  },
  annotations,
  sandbox: { partyroom: { profile: "partyroom-karaoke" } },
});

describe("karaoke timing", () => {
  test("parses structured timed lyrics and ignores invalid observations", () => {
    expect(
      parseLyricObservations({
        observations: [
          { time: 1, duration: 0.4, value: " Hello ", confidence: 0.9 },
          { time: -1, duration: 1, value: "invalid" },
          { time: 2, duration: 0, value: "invalid" },
        ],
      }),
    ).toEqual([{ time: 1, duration: 0.4, value: "Hello", confidence: 0.9 }]);
  });

  test("parses the lyrics namespace from JAMS annotations", () => {
    expect(
      parseLyricObservations(
        jamsDocument([
          { namespace: "note_midi", data: [] },
          {
            namespace: "lyrics",
            data: [{ time: 2, duration: 0.5, value: "Mosquito" }],
          },
        ]),
      ),
    ).toEqual([{ time: 2, duration: 0.5, value: "Mosquito" }]);
  });

  test("rejects malformed JAMS documents and skips namespace-invalid values", () => {
    expect(parseLyricObservations({ annotations: "invalid" })).toEqual([]);
    expect(
      parseLyricObservations(
        jamsDocument([
          {
            namespace: "lyrics",
            data: [
              { time: 2, duration: 1, value: 42 },
              { time: 3, duration: 0.5, value: " Valid " },
            ],
          },
        ]),
      ),
    ).toEqual([{ time: 3, duration: 0.5, value: "Valid" }]);
  });

  test("parses core JAMS metadata and karaoke-relevant namespaces", () => {
    const document = jamsDocument([
      {
        namespace: "lyrics",
        time: 0,
        duration: 180,
        annotation_metadata: {
          data_source: "program",
          annotator: { name: "fixture-aligner" },
        },
        sandbox: { provenance: { model: "fixture" } },
        data: [
          { time: 2, duration: 0, value: "event", confidence: null },
          { time: 2.1, duration: 0.4, value: "Sing", confidence: 0.9 },
        ],
      },
      {
        namespace: "note_midi",
        data: [{ time: 2, duration: 0.5, value: 64.25, confidence: 0.8 }],
      },
      {
        namespace: "pitch_contour",
        data: {
          time: [2],
          duration: [0],
          value: [{ index: 0, frequency: 329.6, voiced: true }],
          confidence: [0.95],
        },
      },
      {
        namespace: "beat_position",
        data: [
          {
            time: 2,
            duration: 0,
            value: { position: 1, measure: 2, num_beats: 4, beat_units: 4 },
          },
        ],
      },
      {
        namespace: "segment_open",
        data: [{ time: 0, duration: 20, value: "intro" }],
      },
      {
        namespace: "tempo",
        data: [{ time: 0, duration: 180, value: 120, confidence: 0.8 }],
      },
      {
        namespace: "key_mode",
        data: [{ time: 0, duration: 180, value: "C:major" }],
      },
      {
        namespace: "chord",
        data: [{ time: 0, duration: 2, value: "C:maj" }],
      },
    ]);

    expect(parseJamsDocument(document)?.file_metadata.title).toBe("Song");
    const karaoke = parseKaraokeJams(document)!;
    expect(karaoke.lyrics[0].annotation_metadata?.data_source).toBe("program");
    expect(karaoke.lyrics[0].data).toHaveLength(2);
    expect(karaoke.midiNotes[0].data[0].value).toBe(64.25);
    expect(karaoke.pitchContours[0].data[0].value.voiced).toBe(true);
    expect(karaoke.beatPositions[0].data[0].value.measure).toBe(2);
    expect(karaoke.segments[0].data[0].value).toBe("intro");
    expect(karaoke.tempos[0].data[0].value).toBe(120);
    expect(karaoke.keys[0].data[0].value).toBe("C:major");
    expect(karaoke.chords[0].data[0].value).toBe("C:maj");
    expect(parseLyricObservations(document)).toEqual([
      { time: 2.1, duration: 0.4, value: "Sing", confidence: 0.9 },
    ]);
  });

  test("rejects malformed dense JAMS annotation columns", () => {
    expect(
      parseJamsDocument(
        jamsDocument([
          {
            namespace: "pitch_contour",
            data: {
              time: [1, 2],
              duration: [0],
              value: [],
              confidence: [],
            },
          },
        ]),
      ),
    ).toBeNull();
  });

  test("groups words at sentence and timing boundaries", () => {
    const cues = lyricsIntoCues(
      [
        { time: 0, duration: 0.3, value: "One" },
        { time: 0.4, duration: 0.3, value: "two" },
        { time: 0.8, duration: 0.3, value: "three." },
        { time: 1.2, duration: 0.3, value: "Next" },
        { time: 3.5, duration: 0.3, value: "Later" },
      ],
      "word",
    );

    expect(cues.map((cue) => cue.words.map((word) => word.text))).toEqual([
      ["One", "two", "three."],
      ["Next"],
      ["Later"],
    ]);
  });

  test("normalizes line-synced lyrics into the shared cue shape", () => {
    expect(
      lyricsIntoCues(
        [
          { time: 4, duration: 2, value: " First line " },
          { time: 7, duration: 3, value: "Second line" },
        ],
        "line",
      ),
    ).toEqual([
      {
        start: 4,
        end: 6,
        words: [{ time: 4, duration: 2, text: "First line" }],
      },
      {
        start: 7,
        end: 10,
        words: [{ time: 7, duration: 3, text: "Second line" }],
      },
    ]);
  });

  test("selects cues strictly within their offset-adjusted interval", () => {
    const cues = lyricsIntoCues(
      [
        { time: 5, duration: 1, value: "First" },
        { time: 8, duration: 1, value: "Second" },
      ],
      "line",
    );

    expect(findKaraokeCue(cues, 0)).toBe(-1);
    expect(findKaraokeCue(cues, 4.999)).toBe(-1);
    expect(findKaraokeCue(cues, 5)).toBe(0);
    expect(findKaraokeCue(cues, 6)).toBe(-1);
    expect(findKaraokeCue(cues, 7)).toBe(-1);
    expect(findKaraokeCue(cues, 8)).toBe(1);
    expect(findKaraokeCue(cues, 9)).toBe(-1);
    expect(findKaraokeCue(cues, 11)).toBe(-1);
  });

  test("clamps progressive word highlighting", () => {
    const word = { time: 4, duration: 2, text: "Sing" };
    expect(karaokeWordProgress(word, 3)).toBe(0);
    expect(karaokeWordProgress(word, 5)).toBe(0.5);
    expect(karaokeWordProgress(word, 7)).toBe(1);
  });

  test("keeps upcoming lyrics onscreen across short gaps and short intros", () => {
    const cues = lyricsIntoCues(
      [
        { time: 2, duration: 2, value: "Line one" },
        { time: 6, duration: 2, value: "Line two" },
        { time: 11, duration: 2, value: "Line three" },
      ],
      "line",
    );

    // Short intro (2s <= 6s): show line one immediately without countdown.
    expect(resolveKaraokeOverlay(cues, 0)).toEqual({
      status: "upcoming",
      primaryCue: cues[0],
      secondaryCue: cues[1],
      countdown: null,
    });

    // Active line one shows line two underneath (gap 2s <= 6s).
    expect(resolveKaraokeOverlay(cues, 2.5)).toEqual({
      status: "active",
      primaryCue: cues[0],
      secondaryCue: cues[1],
      countdown: null,
    });

    // Short gap (2s <= 6s) promotes line two to primary and previews line three.
    expect(resolveKaraokeOverlay(cues, 4.5)).toEqual({
      status: "upcoming",
      primaryCue: cues[1],
      secondaryCue: cues[2],
      countdown: null,
    });

    // Exact 6s boundary is still treated as a short gap.
    const boundaryCues = lyricsIntoCues(
      [
        { time: 0, duration: 2, value: "Start" },
        { time: 8, duration: 2, value: "Exact boundary" },
      ],
      "line",
    );
    expect(resolveKaraokeOverlay(boundaryCues, 5)).toEqual({
      status: "upcoming",
      primaryCue: boundaryCues[1],
      secondaryCue: undefined,
      countdown: null,
    });
  });

  test("hides lyrics during long breaks and shows a 4-step countdown before the next line", () => {
    const cues = lyricsIntoCues(
      [
        { time: 12, duration: 3, value: "Verse one" },
        { time: 30, duration: 3, value: "Chorus line one" },
        { time: 34, duration: 3, value: "Chorus line two" },
      ],
      "line",
    );

    // Long intro (12s > 6s): hidden until 4s before first line.
    expect(resolveKaraokeOverlay(cues, 0)).toEqual({ status: "hidden", countdown: null });
    expect(resolveKaraokeOverlay(cues, 7.9)).toEqual({ status: "hidden", countdown: null });

    // Intro countdown steps 4 -> 3 -> 2 -> 1; hides secondary cue because an 15s break follows cue 0.
    expect(resolveKaraokeOverlay(cues, 8)).toEqual({
      status: "countdown",
      primaryCue: cues[0],
      secondaryCue: undefined,
      countdown: { remainingSeconds: 4, totalSeconds: 4, steps: 4, activeSteps: 4 },
    });
    expect(resolveKaraokeOverlay(cues, 9.5).countdown?.activeSteps).toBe(3);
    expect(resolveKaraokeOverlay(cues, 10.5).countdown?.activeSteps).toBe(2);
    expect(resolveKaraokeOverlay(cues, 11.5).countdown?.activeSteps).toBe(1);

    // Active line right before a long break omits the far-away next line.
    expect(resolveKaraokeOverlay(cues, 13)).toEqual({
      status: "active",
      primaryCue: cues[0],
      secondaryCue: undefined,
      countdown: null,
    });

    // Brief 0.5s linger after line ends before fading out for the instrumental break.
    expect(resolveKaraokeOverlay(cues, 15.25)).toEqual({
      status: "active",
      primaryCue: cues[0],
      secondaryCue: undefined,
      countdown: null,
    });
    expect(resolveKaraokeOverlay(cues, 15.5)).toEqual({ status: "hidden", countdown: null });
    expect(resolveKaraokeOverlay(cues, 25.9)).toEqual({ status: "hidden", countdown: null });

    // Lead-in before chorus shows countdown + primary + secondary (chorus lines are 1s apart).
    expect(resolveKaraokeOverlay(cues, 26)).toEqual({
      status: "countdown",
      primaryCue: cues[1],
      secondaryCue: cues[2],
      countdown: { remainingSeconds: 4, totalSeconds: 4, steps: 4, activeSteps: 4 },
    });
    expect(resolveKaraokeOverlay(cues, 29.1)).toEqual({
      status: "countdown",
      primaryCue: cues[1],
      secondaryCue: cues[2],
      countdown: {
        remainingSeconds: expect.closeTo(0.9, 5),
        totalSeconds: 4,
        steps: 4,
        activeSteps: 1,
      },
    });

    // Transitions cleanly into active chorus line one at t = 30.
    expect(resolveKaraokeOverlay(cues, 30)).toEqual({
      status: "active",
      primaryCue: cues[1],
      secondaryCue: cues[2],
      countdown: null,
    });

    // Outro lingers 0.5s then hides.
    expect(resolveKaraokeOverlay(cues, 37.3)).toEqual({
      status: "active",
      primaryCue: cues[2],
      secondaryCue: undefined,
      countdown: null,
    });
    expect(resolveKaraokeOverlay(cues, 37.5)).toEqual({ status: "hidden", countdown: null });
  });

  test("handles empty cues, non-finite times, negative offset-adjusted intro, and overlapping cues", () => {
    expect(resolveKaraokeOverlay([], 5)).toEqual({ status: "hidden", countdown: null });
    const cues = lyricsIntoCues(
      [
        { time: 2, duration: 2, value: "First" },
        { time: 15, duration: 2, value: "Second" },
      ],
      "line",
    );
    expect(resolveKaraokeOverlay(cues, Number.NaN)).toEqual({ status: "hidden", countdown: null });

    // Positive +8s offset shifts timelineStart to -8 (cue 0 at 2s plays at 10s -> long intro).
    expect(resolveKaraokeOverlay(cues, -6, { timelineStart: -8 })).toEqual({
      status: "hidden",
      countdown: null,
    });
    expect(resolveKaraokeOverlay(cues, -1, { timelineStart: -8 })).toMatchObject({
      status: "countdown",
      primaryCue: cues[0],
      countdown: { activeSteps: 3 },
    });

    // Negative -10s offset shifts timelineStart to +10 (cue at 12s plays at 2s -> short intro).
    const shiftedCues = lyricsIntoCues([{ time: 12, duration: 2, value: "Early" }], "line");
    expect(resolveKaraokeOverlay(shiftedCues, 10, { timelineStart: 10 })).toEqual({
      status: "upcoming",
      primaryCue: shiftedCues[0],
      secondaryCue: undefined,
      countdown: null,
    });

    // Overlapping earlier cue that ends later than a nested cue determines the break start.
    const overlapping = [
      { start: 0, end: 10, words: [{ time: 0, duration: 10, text: "Outer" }] },
      { start: 2, end: 5, words: [{ time: 2, duration: 3, text: "Inner" }] },
      { start: 20, end: 22, words: [{ time: 20, duration: 2, text: "Later" }] },
    ];
    expect(resolveKaraokeOverlay(overlapping, 10.2)).toEqual({
      status: "active",
      primaryCue: overlapping[0],
      secondaryCue: undefined,
      countdown: null,
    });
    expect(resolveKaraokeOverlay(overlapping, 11)).toEqual({ status: "hidden", countdown: null });
  });
});

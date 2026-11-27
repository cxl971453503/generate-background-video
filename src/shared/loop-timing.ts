import { z } from "zod";
import type { AudioMap, VisualSpec } from "./visual-spec";
import { tempoBpmSchema } from "./song-rhythm";

export const fingerprintSchema = z.string().regex(/^[a-f0-9]{64}$/);

const audioTimingSchema = z
  .object({
    mode: z.enum([
      "source_sync",
      "song_overview",
      "score_reference",
      "synthetic",
    ]),
    startSeconds: z.number().nonnegative(),
    sourceSeconds: z.number().positive(),
    rate: z.number().positive(),
    seamFrames: z.number().int().positive(),
    beatSource: z.enum(["map", "bpm", "none"]),
    bpm: tempoBpmSchema.nullable(),
    beatOffsetSeconds: z.number().nonnegative(),
  })
  .strict()
  .refine(({ beatSource, bpm }) => beatSource !== "bpm" || bpm !== null);

const videoTimingSchema = z
  .object({
    periodFrames: z.number().int().positive(),
    sourceStartFrame: z.number().int().nonnegative(),
    sourceFrames: z.number().int().positive(),
    overlapSourceFrames: z.number().int().nonnegative(),
  })
  .strict();

export const renderTimingSchema = z
  .object({
    version: z.union([z.literal(1), z.literal(2)]),
    fps: z.number().int().positive(),
    totalFrames: z.number().int().positive(),
    loopFrames: z.number().int().positive(),
    audio: audioTimingSchema,
    audioMapFingerprint: fingerprintSchema.optional(),
    audioFileFingerprint: fingerprintSchema.optional(),
    assets: z.record(
      z.string(),
      z.discriminatedUnion("kind", [
        z
          .object({
            kind: z.literal("image"),
            resourceId: z.string(),
            fingerprint: fingerprintSchema,
          })
          .strict(),
        z
          .object({
            kind: z.literal("video"),
            resourceId: z.string(),
            fingerprint: fingerprintSchema,
            timing: videoTimingSchema,
          })
          .strict(),
      ]),
    ),
  })
  .strict()
  .refine(({ version, audio }) =>
    version === 1
      ? audio.beatSource !== "none" && audio.bpm !== null
      : audio.beatSource !== "bpm",
  );

export const frozenRenderSchema = z
  .object({
    timing: renderTimingSchema,
    compiledFingerprint: fingerprintSchema,
  })
  .strict();

export type AudioTiming = z.infer<typeof audioTimingSchema>;
export type VideoTiming = z.infer<typeof videoTimingSchema>;
export type RenderTiming = z.infer<typeof renderTimingSchema>;
export type FrozenRender = z.infer<typeof frozenRenderSchema>;

export function resolveAudioTiming(
  spec: VisualSpec,
  map?: AudioMap,
  sectionIds: readonly string[] = [],
): AudioTiming {
  const loopSeconds = spec.loop.loop_frames / spec.fps;
  const mode = !map
    ? "synthetic"
    : map.source === "score-reference"
      ? "score_reference"
      : map.duration_seconds >= loopSeconds
        ? "source_sync"
        : "song_overview";
  const section = map?.sections.find(
    ({ id, start_seconds }) =>
      sectionIds.includes(id) &&
      start_seconds + loopSeconds <= map.duration_seconds,
  );
  const startSeconds =
    mode === "source_sync" ? (section?.start_seconds ?? 0) : 0;
  const sourceSeconds =
    mode === "song_overview" ? map!.duration_seconds : loopSeconds;
  const beatSource =
    map?.beat_status &&
    map.beats.some(
      (beat) => beat >= startSeconds && beat < startSeconds + sourceSeconds,
    )
      ? "map"
      : "none";
  return {
    mode,
    startSeconds,
    sourceSeconds,
    rate: sourceSeconds / loopSeconds,
    seamFrames: Math.max(
      1,
      Math.min(
        Math.round(spec.fps * 0.25),
        Math.floor(spec.loop.loop_frames / 4),
      ),
    ),
    beatSource,
    bpm: beatSource === "map" ? (map?.bpm ?? null) : null,
    beatOffsetSeconds: beatSource === "map" ? (map?.beats[0] ?? 0) : 0,
  };
}

export function smoothstep(value: number) {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

export function makeAudioClock(
  timing: AudioTiming,
  fps: number,
  loopFrames: number,
  map?: AudioMap,
  legacy = false,
) {
  const period = loopFrames / fps;
  const end = timing.startSeconds + timing.sourceSeconds;
  const outputSeconds = (seconds: number) =>
    (seconds - timing.startSeconds) / timing.rate;
  const toOutput = (events: readonly number[]) => [
    ...new Set(
      events
        .filter((event) => event >= timing.startSeconds && event < end)
        .map(outputSeconds),
    ),
  ];
  const beats: number[] =
    timing.beatSource === "map" ? toOutput(map?.beats ?? []) : [];
  if (
    !beats.length &&
    (timing.beatSource === "bpm" || legacy) &&
    timing.bpm !== null
  ) {
    const beatInterval = 60 / timing.bpm;
    const firstBeat = Math.ceil(
      (timing.startSeconds - timing.beatOffsetSeconds) / beatInterval,
    );
    for (
      let index = firstBeat;
      timing.beatOffsetSeconds + index * beatInterval < end;
      index++
    ) {
      const beat = outputSeconds(
        timing.beatOffsetSeconds + index * beatInterval,
      );
      if (beat >= 0) beats.push(beat);
    }
    if (!beats.length) beats.push(0);
  }
  const onsets = toOutput(map?.onsets ?? []);
  return { timing, period, end, beats, onsets, map };
}

export type AudioClock = ReturnType<typeof makeAudioClock>;

function eventBounds(
  events: readonly number[],
  seconds: number,
  period: number,
) {
  let low = 0;
  let high = events.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (events[middle]! <= seconds) low = middle + 1;
    else high = middle;
  }
  return [
    events[low - 1] ?? events[events.length - 1]! - period,
    events[low] ?? events[0]! + period,
  ] as const;
}

export function getAudioFrame(
  clock: AudioClock,
  localFrame: number,
  fps: number,
  loopFrames: number,
) {
  const seconds = localFrame / fps;
  let beatPhase: number | null = null;
  if (clock.beats.length) {
    const [previousBeat, nextBeat] = eventBounds(
      clock.beats,
      seconds,
      clock.period,
    );
    beatPhase = (seconds - previousBeat) / (nextBeat - previousBeat);
  }
  const onsetDistance = clock.onsets.length
    ? Math.min(
        ...eventBounds(clock.onsets, seconds, clock.period).map((event) =>
          Math.abs(event - seconds),
        ),
      )
    : Infinity;
  return {
    sourceSeconds: clock.timing.startSeconds + seconds * clock.timing.rate,
    beatPhase,
    onsetPulse: 1 - smoothstep(onsetDistance / 0.14),
    seamBlend: smoothstep(
      Math.min(localFrame, loopFrames - localFrame) / clock.timing.seamFrames,
    ),
  };
}

export function resolveVideoTiming(
  loopFrames: number,
  fps: number,
  durationSeconds: number,
): VideoTiming {
  const availableFrames = Math.max(1, Math.floor(durationSeconds * fps));
  if (availableFrames < 4 || loopFrames < 4) {
    return {
      periodFrames: loopFrames,
      sourceStartFrame: 0,
      sourceFrames: 1,
      overlapSourceFrames: 0,
    };
  }
  const preferredOverlap = Math.max(2, Math.round(fps * 0.75));
  const target =
    availableFrames -
    Math.min(preferredOverlap, Math.floor(availableFrames / 3));
  let periodFrames = loopFrames;
  for (
    let candidate = Math.max(4, Math.floor(fps / 2));
    candidate < loopFrames;
    candidate++
  ) {
    if (
      loopFrames % candidate === 0 &&
      Math.abs(candidate - target) < Math.abs(periodFrames - target)
    ) {
      periodFrames = candidate;
    }
  }
  const sourceFrames = Math.min(
    availableFrames,
    periodFrames + Math.min(preferredOverlap, Math.floor(periodFrames / 2)),
  );
  return {
    periodFrames,
    sourceStartFrame: 0,
    sourceFrames,
    overlapSourceFrames: Math.min(
      preferredOverlap,
      Math.floor(sourceFrames / 3),
    ),
  };
}

export function getVideoPlayback(timing: VideoTiming) {
  const mainSourceFrames = timing.sourceFrames - timing.overlapSourceFrames;
  const rate = mainSourceFrames / timing.periodFrames;
  return {
    mainSourceFrames,
    rate,
    overlapOutputFrames: Math.ceil(timing.overlapSourceFrames / rate),
  };
}

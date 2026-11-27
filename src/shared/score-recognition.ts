import { z } from "zod";
import type { SongField, SongProfile } from "./domain";
import {
  tempoBpmSchema,
  tempoUnitSchema,
  timeSignatureSchema,
} from "./song-rhythm";
import { scoreRhythmSchema } from "./score-rhythm";
import type { ScoreRhythm } from "./score-rhythm";

const text = (max: number) => z.string().trim().max(max);

const songProfileValueSchemas = {
  songTitle: text(200),
  lyrics: text(50_000),
  tempoBpm: tempoBpmSchema,
  tempoUnit: tempoUnitSchema,
  timeSignature: timeSignatureSchema,
  keySignature: text(64),
  mood: text(500),
  notesSummary: text(5000),
};

const confidenceSchema = z.enum(["high", "medium", "low", "unknown"]);
const profileField = <T extends z.ZodType>(valueSchema: T) =>
  z.object({
    value: valueSchema.nullable(),
    source: z.enum(["user", "score-image", "model", "unknown"]),
    confidence: confidenceSchema,
    confirmed: z.boolean(),
    editedByUser: z.boolean(),
    recognitionIssue: z.string().max(200).optional(),
    reviewedByUser: z.literal(true).optional(),
  });

export const songProfileSchema = z.object({
  songTitle: profileField(songProfileValueSchemas.songTitle),
  lyrics: profileField(songProfileValueSchemas.lyrics),
  tempoBpm: profileField(tempoBpmSchema),
  tempoUnit: profileField(tempoUnitSchema).optional(),
  timeSignature: profileField(songProfileValueSchemas.timeSignature),
  keySignature: profileField(songProfileValueSchemas.keySignature),
  mood: profileField(songProfileValueSchemas.mood),
  notesSummary: profileField(songProfileValueSchemas.notesSummary),
});

const recognizedTempo = z.preprocess((input) => {
  if (typeof input === "string" && /^\d+(?:\.\d+)?$/.test(input.trim()))
    return Number(input.trim());
  return input;
}, tempoBpmSchema.nullable());

function readField<T extends string | number>(
  input: unknown,
  valueSchema: z.ZodType<T | null>,
  message: string,
): SongField<T> {
  const field = z
    .object({ value: valueSchema, confidence: confidenceSchema })
    .safeParse(input);
  const parsedValue = field.success ? field.data.value : null;
  const value = parsedValue === "" ? null : parsedValue;
  return {
    value,
    source: value === null ? "unknown" : "score-image",
    confidence:
      field.success && value !== null ? field.data.confidence : "unknown",
    confirmed: false,
    editedByUser: false,
    ...(field.success ? {} : { recognitionIssue: message }),
  };
}

export function parseScoreRecognition(input: unknown): SongProfile {
  const data = z.record(z.string(), z.unknown()).parse(input);
  function readText(
    key: "songTitle" | "lyrics" | "keySignature" | "mood" | "notesSummary",
  ) {
    return readField(
      data[key],
      songProfileValueSchemas[key].nullable(),
      "模型返回的文本字段缺失、超长或格式错误",
    );
  }
  return {
    songTitle: readText("songTitle"),
    lyrics: readText("lyrics"),
    tempoBpm: readField(
      data.tempoBpm,
      recognizedTempo,
      "速度应为 1–400 BPM 的数值",
    ),
    tempoUnit: readField(
      data.tempoUnit,
      tempoUnitSchema.nullable(),
      "速度单位应为八分、四分、附点四分或二分音符",
    ),
    timeSignature: readField(
      data.timeSignature,
      timeSignatureSchema.nullable(),
      "拍号应为 3/4、6/8 等分数字符串",
    ),
    keySignature: readText("keySignature"),
    mood: readText("mood"),
    notesSummary: readText("notesSummary"),
  };
}

/** 将识谱模型的小节候选规范化为待人工复核的数据。 */
export function parseScoreRhythmRecognition(
  input: unknown,
  scoreAssetIds: string[],
): ScoreRhythm | undefined {
  const sourceSchema = z.object({
    page: z.number().int().positive(),
    region: z.tuple([
      z.number().min(0).max(1),
      z.number().min(0).max(1),
      z.number().min(0).max(1),
      z.number().min(0).max(1),
    ]),
  });
  const eventSchema = z.object({
    id: z.string().min(1).max(80),
    kind: z.enum(["note", "rest"]),
    start: z.string(),
    duration: z.string(),
    dotted: z.number().int().min(0).max(2).default(0),
    tieFrom: z.string().nullable().default(null),
    tieTo: z.string().nullable().default(null),
    degree: z.number().int().min(-7).max(15).nullable().default(null),
    source: sourceSchema.optional(),
  });
  const candidateSchema = z.object({
    measures: z.array(z.object({
      label: z.string().max(120).default(""),
      timeSignature: timeSignatureSchema.nullable(),
      tempoBpm: tempoBpmSchema.nullable(),
      tempoUnit: tempoUnitSchema.nullable(),
      pickup: z.boolean().default(false),
      repeatStart: z.boolean().default(false),
      repeatEnd: z.boolean().default(false),
      ending: z.number().int().positive().nullable().default(null),
      events: z.array(eventSchema).max(128),
      source: sourceSchema,
    }).strict()).max(2000),
  }).strict();
  const parsed = candidateSchema.safeParse(input);
  if (!parsed.success) return undefined;
  const measures = parsed.data.measures.map((measure, measureIndex) => {
    const assetId = scoreAssetIds[measure.source.page - 1];
    if (!assetId) return null;
    const source = { ...measure.source, assetId };
    return {
      ...measure,
      id: `measure-${measureIndex + 1}`,
      source,
      confirmed: false,
      events: measure.events.map((event) => {
        const eventSource = event.source ?? measure.source;
        const eventAssetId = scoreAssetIds[eventSource.page - 1];
        return eventAssetId ? {
          ...event,
          id: event.id,
          source: { ...eventSource, assetId: eventAssetId },
        } : null;
      }),
    };
  });
  if (measures.some((measure) => !measure || measure.events.some((event) => !event)))
    return undefined;
  const result = scoreRhythmSchema.safeParse({ version: 1, measures });
  return result.success ? result.data : undefined;
}

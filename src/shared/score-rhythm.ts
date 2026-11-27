import { z } from "zod";
import { parseTimeSignature, tempoBpmSchema, tempoUnitSchema, tempoUnitWholeNotes } from "./song-rhythm";

export const scoreSourceReferenceSchema = z.object({
  assetId: z.string().min(1),
  page: z.number().int().positive(),
  region: z.tuple([z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1), z.number().min(0).max(1)]),
}).strict().refine(({ region: [left, top, right, bottom] }) => right > left && bottom > top);

const rhythmEventSchema = z.object({
  id: z.string().min(1).max(80),
  kind: z.enum(["note", "rest"]),
  start: z.string().regex(/^\d{1,9}\/\d{1,9}$/),
  duration: z.string().regex(/^\d{1,9}\/\d{1,9}$/),
  dotted: z.number().int().min(0).max(2).default(0),
  tieFrom: z.string().max(80).nullable(),
  tieTo: z.string().max(80).nullable(),
  degree: z.number().int().min(-7).max(15).nullable(),
  source: scoreSourceReferenceSchema,
}).strict().superRefine((event, context) => {
  for (const [key, value] of [["start", event.start], ["duration", event.duration]] as const) {
    const [numerator, denominator] = value.split("/").map(Number);
    if (!denominator || numerator < 0 || (key === "duration" && numerator === 0))
      context.addIssue({ code: "custom", path: [key], message: "节奏时值必须为正的有理数" });
  }
});

export const scoreMeasureSchema = z.object({
  id: z.string().min(1).max(80),
  label: z.string().max(120),
  timeSignature: z.string().max(32).nullable(),
  tempoBpm: tempoBpmSchema.nullable(),
  tempoUnit: tempoUnitSchema.nullable(),
  pickup: z.boolean(),
  repeatStart: z.boolean(),
  repeatEnd: z.boolean(),
  ending: z.union([z.literal(1), z.literal(2)]).nullable(),
  events: z.array(rhythmEventSchema).max(128),
  source: scoreSourceReferenceSchema,
  confirmed: z.boolean(),
}).strict().superRefine((measure, context) => {
  const meter = parseTimeSignature(measure.timeSignature);
  if (!meter && measure.confirmed) {
    context.addIssue({ code: "custom", path: ["timeSignature"], message: "需要确认此小节拍号" });
  }
  if (measure.confirmed && measure.tempoBpm === null)
    context.addIssue({ code: "custom", path: ["tempoBpm"], message: "需要确认此小节速度" });
  if (measure.confirmed && measure.tempoUnit === null)
    context.addIssue({ code: "custom", path: ["tempoUnit"], message: "需要确认此小节速度单位" });
  if (!meter) return;
  const capacity = meter.numerator / meter.denominator;
  const intervals = measure.events.map((event) => {
    const [startNumerator, startDenominator] = event.start.split("/").map(Number);
    const [durationNumerator, durationDenominator] = event.duration.split("/").map(Number);
    return {
      start: startNumerator! / startDenominator!,
      duration: (durationNumerator! / durationDenominator!) * (event.dotted === 0 ? 1 : event.dotted === 1 ? 1.5 : 1.75),
    };
  }).sort((left, right) => left.start - right.start);
  const last = intervals.at(-1);
  if (measure.confirmed && intervals.length === 0)
    context.addIssue({ code: "custom", path: ["events"], message: "已确认小节必须包含音符或休止事件" });
  if (last && last.start + last.duration > capacity + 1e-8)
    context.addIssue({ code: "custom", path: ["events"], message: "音符时值超出小节容量" });
  for (let index = 1; index < intervals.length; index += 1) {
    const previousEnd = intervals[index - 1]!.start + intervals[index - 1]!.duration;
    if (intervals[index]!.start < previousEnd - 1e-8)
      context.addIssue({ code: "custom", path: ["events", index], message: "小节内音符时值重叠" });
    if (measure.confirmed && intervals[index]!.start > previousEnd + 1e-8)
      context.addIssue({ code: "custom", path: ["events", index], message: "小节内存在未标注的时值空隙，请补充休止事件" });
  }
  if (measure.confirmed && last && !measure.pickup &&
      Math.abs(last.start + last.duration - capacity) > 1e-8)
    context.addIssue({ code: "custom", path: ["events"], message: "音符和休止的总时值未填满小节" });
  if (measure.confirmed && intervals[0] && intervals[0].start !== 0)
    context.addIssue({ code: "custom", path: ["events"], message: "小节开头的空隙需要标注休止" });
});

export const scoreRhythmSchema = z.object({
  version: z.literal(1),
  measures: z.array(scoreMeasureSchema).max(2000),
}).strict().superRefine(({ measures }, context) => {
  const measureIds = new Set<string>();
  const eventsById = new Map<string, ScoreRhythm["measures"][number]["events"][number]>();
  let repeatOpen = false;
  let secondEndingAllowed = false;
  for (let index = 0; index < measures.length; index += 1) {
    const measure = measures[index]!;
    if (measureIds.has(measure.id))
      context.addIssue({ code: "custom", path: ["measures", index, "id"], message: "小节 ID 必须唯一" });
    measureIds.add(measure.id);
    for (const event of measure.events) {
      if (eventsById.has(event.id))
        context.addIssue({ code: "custom", path: ["measures", index, "events"], message: "音符事件 ID 必须唯一" });
      eventsById.set(event.id, event);
    }
    if (measure.repeatStart) {
      if (repeatOpen)
        context.addIssue({ code: "custom", path: ["measures", index, "repeatStart"], message: "当前节奏合同支持非嵌套反复" });
      repeatOpen = true;
      secondEndingAllowed = false;
    }
    if ((measure.ending === 1 && !repeatOpen) ||
        (measure.ending === 2 && !secondEndingAllowed))
      context.addIssue({ code: "custom", path: ["measures", index, "ending"], message: "房子标记与反复区间不一致" });
    if (measure.repeatEnd) {
      if (!repeatOpen)
        context.addIssue({ code: "custom", path: ["measures", index, "repeatEnd"], message: "反复结束缺少开始标记" });
      repeatOpen = false;
      secondEndingAllowed = measure.ending === 1;
    } else if (measure.ending !== 2) {
      secondEndingAllowed = false;
    }
  }
  if (repeatOpen)
    context.addIssue({ code: "custom", path: ["measures"], message: "反复开始缺少对应的结束标记" });
  for (let index = 0; index < measures.length; index += 1) {
    for (const event of measures[index]!.events) {
      for (const [field, reverse] of [["tieFrom", "tieTo"], ["tieTo", "tieFrom"]] as const) {
        const targetId = event[field];
        if (!targetId) continue;
        const target = eventsById.get(targetId);
        if (targetId === event.id || event.kind !== "note" || event.degree === null ||
            target?.kind !== "note" || target.degree !== event.degree || target[reverse] !== event.id)
          context.addIssue({ code: "custom", path: ["measures", index, "events", field], message: "延音必须双向引用同音高的音符" });
      }
    }
  }
});

export type ScoreRhythm = z.infer<typeof scoreRhythmSchema>;

function rational(value: string) {
  const [numerator, denominator] = value.split("/").map(Number);
  return numerator! / denominator!;
}

/** Expand repeated sections. Absolute times are available only when every measure is confirmed. */
export function expandScoreRhythm(rhythm: ScoreRhythm) {
  const beats: number[] = [];
  const downbeats: number[] = [];
  const onsets: number[] = [];
  const playedMeasures: Array<{
    id: string;
    startSeconds: number;
    endSeconds: number;
    timeSignature: string;
    tempoBpm: number;
    tempoUnit: NonNullable<ScoreRhythm["measures"][number]["tempoUnit"]>;
    source: ScoreRhythm["measures"][number]["source"];
  }> = [];
  const unknown = { confirmed: false, beats: [], downbeats: [], onsets: [], measures: [] };
  if (!rhythm.measures.length || rhythm.measures.some((measure) => !measure.confirmed))
    return unknown;
  const playback: number[] = [];
  let repeatStart: number | null = null;
  for (let index = 0; index < rhythm.measures.length; index += 1) {
    const measure = rhythm.measures[index]!;
    if (measure.repeatStart) repeatStart = index;
    playback.push(index);
    if (measure.repeatEnd && repeatStart !== null) {
      for (let replay = repeatStart; replay <= index; replay += 1) {
        if (rhythm.measures[replay]!.ending !== 1) playback.push(replay);
      }
      repeatStart = null;
    }
  }
  let seconds = 0;
  let previousEvent: { id: string; endSeconds: number } | undefined;
  const rounded = (value: number) => Number(value.toFixed(6));
  for (const index of playback) {
    const measure = rhythm.measures[index]!;
    const tempo = measure.tempoBpm;
    const unit = measure.tempoUnit;
    const meter = parseTimeSignature(measure.timeSignature);
    if (!tempo || !unit || !meter || !measure.timeSignature) return unknown;
    const nominalWholeNotes = meter.numerator / meter.denominator;
    const lastEvent = measure.events.reduce((end, event) => {
      const eventEnd = rational(event.start) + rational(event.duration) *
        (event.dotted === 0 ? 1 : event.dotted === 1 ? 1.5 : 1.75);
      return Math.max(end, eventEnd);
    }, 0);
    const measureWholeNotes = measure.pickup && lastEvent > 0 ? lastEvent : nominalWholeNotes;
    const barSeconds = 60 / tempo * measureWholeNotes / tempoUnitWholeNotes[unit];
    const start = seconds;
    if (!measure.pickup) downbeats.push(rounded(start));
    const pulse = tempoUnitWholeNotes[unit];
    const phase = measure.pickup ? measureWholeNotes % pulse : 0;
    const secondsPerWhole = 60 / tempo / pulse;
    for (let position = phase; position < measureWholeNotes - 1e-8; position += pulse) {
      beats.push(rounded(start + position * secondsPerWhole));
    }
    for (const event of [...measure.events].sort((a, b) => rational(a.start) - rational(b.start))) {
      const eventStart = start + rational(event.start) * secondsPerWhole;
      if (event.kind === "note" &&
          (!previousEvent || previousEvent.id !== event.tieFrom ||
            Math.abs(previousEvent.endSeconds - eventStart) > 1e-6))
        onsets.push(rounded(eventStart));
      previousEvent = {
        id: event.id,
        endSeconds: eventStart + rational(event.duration) *
          (event.dotted === 0 ? 1 : event.dotted === 1 ? 1.5 : 1.75) * secondsPerWhole,
      };
    }
    seconds += barSeconds;
    if (rounded(seconds) <= rounded(start) ||
        seconds > 86_400 || beats.length > 200_000 || onsets.length > 200_000)
      return unknown;
    playedMeasures.push({
      id: measure.id, startSeconds: rounded(start), endSeconds: rounded(seconds),
      timeSignature: measure.timeSignature, tempoBpm: tempo, tempoUnit: unit, source: measure.source,
    });
  }
  return { confirmed: true, beats, downbeats, onsets, measures: playedMeasures };
}

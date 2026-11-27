import { z } from "zod";
import type { SongField, SongProfile } from "./domain";
import { expandScoreRhythm, scoreSourceReferenceSchema } from "./score-rhythm";
import type { ScoreRhythm } from "./score-rhythm";
import { parseTimeSignature, tempoBpmSchema, tempoUnitSchema, tempoUnitWholeNotes } from "./song-rhythm";
import {
  capabilityCatalog,
  elementTypeValues,
  motionPatternValues,
  validateElementParams,
} from "../video/lib/registry";

/** 调色板的情绪类型。 */
export const paletteMoodSchema = z.enum([
  "cool_muted",
  "warm_soft",
  "dark_high_contrast",
  "bright_clean",
  "monochrome",
]);
export type PaletteMood = z.infer<typeof paletteMoodSchema>;

/** 模板库支持的循环运动类型。 */
export const motionPatternSchema = z.enum(motionPatternValues);
export type MotionPattern = z.infer<typeof motionPatternSchema>;

/** 模板库支持的视觉元素类型。 */
export const elementTypeSchema = z.enum(elementTypeValues);
export type ElementType = z.infer<typeof elementTypeSchema>;

export const globalPaletteSchema = z
  .object({
    background: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
    primary: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
    accent: z.string().regex(/^#[0-9A-Fa-f]{6}$/),
    mood: paletteMoodSchema,
  })
  .strict();

export const visualElementSchema = z
  .object({
    type: elementTypeSchema,
    source_element_ids: z
      .array(z.string().trim().min(1).max(120))
      .min(1)
      .max(8)
      .optional(),
    opacity: z.number().min(0).max(1),
    motion_pattern: motionPatternSchema,
    params: z.record(z.string(), z.unknown()),
  })
  .strict()
  .superRefine((element, context) => {
    const params = validateElementParams(element.type, element.params);
    if (!params.success) {
      for (const issue of params.error.issues)
        context.addIssue({
          code: "custom",
          path: ["params", ...issue.path],
          message: issue.message,
        });
    }
    const registered = capabilityCatalog.elements.find(
      (item) => item.type === element.type,
    );
    if (
      registered &&
      !registered.motion_patterns.includes(element.motion_pattern)
    )
      context.addIssue({
        code: "custom",
        path: ["motion_pattern"],
        message: "该元素不支持此运动模式",
      });
  });

/** 模型为具体画面声明的本地素材计划；图片素材可在渲染前自动生成。 */
export const plannedAssetSchema = z
  .object({
    asset_key: z.string().regex(/^[a-zA-Z0-9_-]{2,80}$/),
    kind: z.enum(["image", "video"]),
    prompt: z.string().trim().min(8).max(600),
    description: z.string().trim().min(2).max(200),
    search_terms: z.array(z.string().trim().min(2).max(40)).min(1).max(8),
    required: z.boolean().default(true),
  })
  .strict();

export const sectionOverrideSchema = z
  .object({
    section_id: z.string().min(1),
    motion_intensity: z.number().min(0).max(1).optional(),
    palette_shift: globalPaletteSchema.partial().optional(),
    opacity_multiplier: z.number().min(0).max(2).optional(),
  })
  .strict();

export const visualSpecSchema = z
  .object({
    composition_id: z.string().min(1).max(80),
    duration_seconds: z.number().min(5).max(60),
    fps: z.union([z.literal(24), z.literal(25), z.literal(30), z.literal(60)]),
    resolution: z
      .object({
        width: z.number().int().min(256).max(3840),
        height: z.number().int().min(256).max(3840),
      })
      .strict(),
    loop: z
      .object({
        loop_frames: z.number().int().positive(),
        seamless_required: z.boolean(),
        strategy: z.enum(["frame_modulo", "remotion_loop"]),
      })
      .strict(),
    global_palette: globalPaletteSchema,
    elements: z.array(visualElementSchema).min(1).max(8),
    planned_assets: z.array(plannedAssetSchema).max(6).optional(),
    section_overrides: z.array(sectionOverrideSchema).optional(),
    confidence: z.number().min(0).max(1),
    abstain_reason: z.string().max(200).optional(),
  })
  .strict();

export type GlobalPalette = z.infer<typeof globalPaletteSchema>;
export type VisualElement = z.infer<typeof visualElementSchema>;
export type SectionOverride = z.infer<typeof sectionOverrideSchema>;
export type VisualSpec = z.infer<typeof visualSpecSchema>;

/** 情绪画像中允许模型使用的情绪枚举。 */
export const dominantEmotionSchema = z.enum([
  "melancholic",
  "hopeful",
  "energetic",
  "calm",
  "dark",
  "bright",
  "nostalgic",
  "tense",
  "dreamy",
  "aggressive",
  "introspective",
  "playful",
]);
export const energyArcSchema = z.enum([
  "steady_low",
  "steady_mid",
  "steady_high",
  "low_build_high_release_low",
  "high_drop_low",
  "wave_like",
  "unknown",
]);

export const emotionProfileSchema = z
  .object({
    song_summary: z.string().max(300),
    valence: z.number().min(-1).max(1),
    arousal: z.number().min(-1).max(1),
    dominant_emotions: z.array(dominantEmotionSchema).min(1).max(3),
    secondary_emotions: z.array(z.string().min(1).max(80)).max(3),
    energy_arc: energyArcSchema,
    sections: z.array(
      z
        .object({
          section_id: z.string().min(1),
          label: z.string().min(1).max(80),
          valence_local: z.number().min(-1).max(1),
          arousal_local: z.number().min(-1).max(1),
          visual_intent: z.string().max(120),
        })
        .strict(),
    ),
    lyrical_themes: z.array(z.string().min(1).max(80)).max(5),
    confidence: z.number().min(0).max(1),
    abstain_reason: z.string().max(200).optional(),
  })
  .strict();
export type EmotionProfile = z.infer<typeof emotionProfileSchema>;

export interface AudioMapSection {
  id: string;
  label: string;
  start_seconds: number;
  end_seconds: number;
  start_bar: number | null;
  end_bar: number | null;
  energy_mean: number;
  energy_peak: number;
  spectral_flux_mean: number;
}

export interface AudioMap {
  source: "audio" | "score-reference";
  duration_seconds: number;
  /** Absence identifies an analysis saved by the previous grid generator. */
  beat_status?: "unknown" | "tracked" | "regular";
  bpm: number | null;
  bpm_confidence: number | null;
  beats: number[];
  downbeats: number[];
  score_measures?: ReturnType<typeof expandScoreRhythm>["measures"];
  sections: AudioMapSection[];
  energy_curve: Array<{ time: number; energy: number }>;
  spectrum_curve?: Array<{ time: number; bands: number[] }>;
  onsets: number[];
  summary_for_llm: {
    bpm: number | null;
    duration_seconds: number;
    section_labels: string[];
    energy_arc: string;
    recommended_loop_seconds: number;
  };
}

/** 校验所有阶段共用的确定性音乐骨架结构。 */
export const audioMapSchema = z
  .object({
    source: z.enum(["audio", "score-reference"]),
    duration_seconds: z
      .number()
      .positive()
      .max(24 * 60 * 60),
    beat_status: z.enum(["unknown", "tracked", "regular"]).optional(),
    bpm: tempoBpmSchema.nullable(),
    bpm_confidence: z.number().min(0).max(1).nullable(),
    beats: z.array(z.number().nonnegative()).max(200_000),
    downbeats: z.array(z.number().nonnegative()).max(60_000),
    score_measures: z.array(z.object({
      id: z.string(),
      startSeconds: z.number().nonnegative(),
      endSeconds: z.number().positive(),
      timeSignature: z.string(),
      tempoBpm: tempoBpmSchema,
      tempoUnit: tempoUnitSchema,
      source: scoreSourceReferenceSchema,
    }).strict()).max(4000).optional(),
    sections: z
      .array(
        z
          .object({
            id: z.string(),
            label: z.string(),
            start_seconds: z.number().nonnegative(),
            end_seconds: z.number().positive(),
            start_bar: z.number().int().positive().nullable(),
            end_bar: z.number().int().positive().nullable(),
            energy_mean: z.number().min(0).max(1),
            energy_peak: z.number().min(0).max(1),
            spectral_flux_mean: z.number().min(0).max(1),
          })
          .strict(),
      )
      .max(100),
    energy_curve: z
      .array(
        z
          .object({
            time: z.number().nonnegative(),
            energy: z.number().min(0).max(1),
          })
          .strict(),
      )
      .max(10_000),
    spectrum_curve: z
      .array(
        z
          .object({
            time: z.number().nonnegative(),
            bands: z.array(z.number().min(0).max(1)).min(8).max(32),
          })
          .strict(),
      )
      .max(10_000)
      .optional(),
    onsets: z.array(z.number().nonnegative()).max(200_000),
    summary_for_llm: z
      .object({
        bpm: tempoBpmSchema.nullable(),
        duration_seconds: z.number().positive(),
        section_labels: z.array(z.string()),
        energy_arc: z.string(),
        recommended_loop_seconds: z.number().positive(),
      })
      .strict(),
  })
  .strict()
  .superRefine((audiomap, context) => {
    const status = audiomap.beat_status;
    if (
      status &&
      (audiomap.summary_for_llm.bpm !== audiomap.bpm ||
        (status === "regular") !== (audiomap.bpm !== null) ||
        (status === "unknown") !== !audiomap.beats.length ||
        (status !== "regular" && audiomap.bpm_confidence !== null))
    )
      context.addIssue({
        code: "custom",
        path: ["beat_status"],
        message: "节拍状态与速度或拍点不一致",
      });
    const beatSet = new Set(audiomap.beats);
    if (
      status &&
      audiomap.source === "audio" &&
      audiomap.downbeats.some((time) => !beatSet.has(time))
    )
      context.addIssue({
        code: "custom",
        path: ["downbeats"],
        message: "小节强拍必须对应节拍点",
      });
    const checkOrdered = (values: number[], path: string) => {
      for (let index = 0; index < values.length; index += 1) {
        if (values[index]! > audiomap.duration_seconds)
          context.addIssue({
            code: "custom",
            path: [path, index],
            message: "时间点超出音频时长",
          });
        if (index > 0 && values[index]! < values[index - 1]!)
          context.addIssue({
            code: "custom",
            path: [path, index],
            message: "时间点必须递增",
          });
      }
    };
    checkOrdered(audiomap.beats, "beats");
    checkOrdered(audiomap.downbeats, "downbeats");
    checkOrdered(audiomap.onsets, "onsets");
    if (audiomap.score_measures) {
      if (audiomap.source !== "score-reference" || !audiomap.score_measures.length)
        context.addIssue({
          code: "custom",
          path: ["score_measures"],
          message: "小节时间线必须来自简谱",
        });
      for (const [index, measure] of audiomap.score_measures.entries()) {
        if (measure.startSeconds !== (audiomap.score_measures[index - 1]?.endSeconds ?? 0) ||
            measure.endSeconds <= measure.startSeconds ||
            measure.endSeconds > audiomap.duration_seconds ||
            !parseTimeSignature(measure.timeSignature))
          context.addIssue({
            code: "custom",
            path: ["score_measures", index],
            message: "小节拍号或连续时间范围无效",
          });
      }
    }
    for (let index = 0; index < audiomap.sections.length; index += 1) {
      const section = audiomap.sections[index]!;
      if (
        section.end_seconds <= section.start_seconds ||
        section.end_seconds > audiomap.duration_seconds + 0.01
      )
        context.addIssue({
          code: "custom",
          path: ["sections", index],
          message: "段落边界超出音频范围",
        });
    }
    for (let index = 0; index < audiomap.energy_curve.length; index += 1) {
      if (audiomap.energy_curve[index]!.time > audiomap.duration_seconds)
        context.addIssue({
          code: "custom",
          path: ["energy_curve", index, "time"],
          message: "能量采样点超出音频时长",
        });
    }
    for (
      let index = 0;
      index < (audiomap.spectrum_curve?.length ?? 0);
      index += 1
    ) {
      if (audiomap.spectrum_curve![index]!.time > audiomap.duration_seconds)
        context.addIssue({
          code: "custom",
          path: ["spectrum_curve", index, "time"],
          message: "频谱采样点超出音频时长",
        });
    }
    if (
      Math.abs(
        audiomap.summary_for_llm.duration_seconds - audiomap.duration_seconds,
      ) > 0.01
    )
      context.addIssue({
        code: "custom",
        path: ["summary_for_llm", "duration_seconds"],
        message: "摘要时长必须与音乐骨架一致",
      });
  });

/** 仅有简谱时构造一个可追踪来源的参考音乐骨架。 */
export function buildReferenceAudiomap(
  profile: Pick<SongProfile, "tempoBpm" | "timeSignature" | "tempoUnit">,
  scoreRhythm?: ScoreRhythm,
): AudioMap {
  const reviewed = (field?: SongField<string | number>) =>
    field?.confirmed && (field.source === "user" || field.reviewedByUser);
  const tempo = tempoBpmSchema.safeParse(profile.tempoBpm.value);
  const bpm = reviewed(profile.tempoBpm) && tempo.success ? tempo.data : null;
  const meter = reviewed(profile.timeSignature)
    ? parseTimeSignature(profile.timeSignature.value)
    : null;
  const tempoUnit = reviewed(profile.tempoUnit)
    ? profile.tempoUnit?.value
    : null;
  const pulseSeconds = bpm === null ? null : 60 / bpm;
  const pulsesPerBar =
    meter && tempoUnit
      ? meter.numerator / meter.denominator / tempoUnitWholeNotes[tempoUnit]
      : null;
  const barSeconds =
    pulseSeconds && pulsesPerBar ? pulseSeconds * pulsesPerBar : null;
  const loopSeconds = Math.max(
    4,
    Math.min(
      16,
      Math.round(
        (barSeconds ? 4 * barSeconds : pulseSeconds ? 16 * pulseSeconds : 8) *
          100,
      ) / 100,
    ),
  );
  // Keep a fixed preview horizon. A tempo marking alone gives no song duration.
  const sectionEnd = 60;
  const events = (interval: number | null) =>
    interval === null
      ? []
      : Array.from({ length: Math.ceil(sectionEnd / interval) }, (_, index) =>
          Number((index * interval).toFixed(6)),
        ).filter((time) => time < sectionEnd);
  const downbeats = events(barSeconds);
  const beats = events(pulseSeconds);
  const section: AudioMapSection = {
    id: "sec_1",
    label: "score_reference",
    start_seconds: 0,
    end_seconds: sectionEnd,
    start_bar: barSeconds === null ? null : 1,
    end_bar: barSeconds === null ? null : downbeats.length,
    energy_mean: 0,
    energy_peak: 0,
    spectral_flux_mean: 0,
  };
  const audiomap: AudioMap = {
    source: "score-reference",
    duration_seconds: sectionEnd,
    beat_status: bpm === null ? "unknown" : "regular",
    bpm,
    bpm_confidence: null,
    beats,
    downbeats,
    sections: [section],
    energy_curve: [
      { time: 0, energy: 0 },
      { time: sectionEnd, energy: 0 },
    ],
    onsets: [],
    summary_for_llm: {
      bpm,
      duration_seconds: sectionEnd,
      section_labels: ["score_reference"],
      energy_arc: "unknown",
      recommended_loop_seconds: loopSeconds,
    },
  };
  if (!scoreRhythm?.measures.length) return audiomap;

  const expanded = expandScoreRhythm(scoreRhythm);
  const duration = expanded.measures.at(-1)?.endSeconds ?? sectionEnd;
  const sectionSize = Math.max(1, Math.ceil(expanded.measures.length / 100));
  const sections = expanded.confirmed
    ? expanded.measures.flatMap((measure, index) => {
        if (index % sectionSize !== 0) return [];
        const end = Math.min(index + sectionSize, expanded.measures.length);
        return [{
          ...section,
          id: `score_measure_${index + 1}`,
          label: end === index + 1 ? `measure_${end}` : `measures_${index + 1}_${end}`,
          start_seconds: measure.startSeconds,
          end_seconds: expanded.measures[end - 1]!.endSeconds,
          start_bar: index + 1,
          end_bar: end,
        }];
      })
    : [{ ...section, start_bar: null, end_bar: null }];
  return audioMapSchema.parse({
    ...audiomap,
    bpm: null,
    beat_status: expanded.beats.length ? "tracked" : "unknown",
    duration_seconds: duration,
    beats: expanded.beats,
    downbeats: expanded.downbeats,
    onsets: expanded.onsets,
    sections,
    ...(expanded.confirmed ? { score_measures: expanded.measures } : {}),
    energy_curve: [],
    summary_for_llm: {
      ...audiomap.summary_for_llm,
      bpm: null,
      duration_seconds: duration,
      section_labels: sections.map(({ label }) => label),
      recommended_loop_seconds: expanded.confirmed ? Math.max(4, Math.min(16, duration)) : 8,
    },
  });
}

/** 返回一个经过规范校验、可以直接交给模板库的默认视觉方案。 */
export function createDefaultVisualSpec(
  durationSeconds = 12,
  fps = 30,
  resolution = { width: 1920, height: 1080 },
): VisualSpec {
  const loopFrames = Math.max(1, Math.round(durationSeconds * fps));
  return visualSpecSchema.parse({
    composition_id: "LoopBackground",
    duration_seconds: durationSeconds,
    fps,
    resolution,
    loop: {
      loop_frames: loopFrames,
      seamless_required: true,
      strategy: "frame_modulo",
    },
    global_palette: {
      background: "#0B0E14",
      primary: "#5B8DEF",
      accent: "#C8A96E",
      mood: "cool_muted",
    },
    elements: [
      {
        type: "gradient_background",
        opacity: 1,
        motion_pattern: "sine",
        params: {
          angle_deg: 135,
          drift_amount: 0.2,
          color_slots: ["background", "primary"],
        },
      },
      {
        type: "particle_field",
        opacity: 0.6,
        motion_pattern: "linear_loop",
        params: {
          count: 120,
          size_range: [1, 3],
          speed: 0.3,
          color_slot: "accent",
        },
      },
      {
        type: "noise_overlay",
        opacity: 0.08,
        motion_pattern: "static",
        params: { scale: 1.2, intensity: 0.5 },
      },
    ],
    confidence: 1,
  });
}

/** 选择最接近音乐建议时长且能整除整段输出的循环帧数。 */
export function alignLoopFrames(
  durationSeconds: number,
  fps: number,
  recommendedLoopSeconds: number,
): number {
  const totalFrames = Math.max(1, Math.round(durationSeconds * fps));
  const targetFrames = Math.max(1, Math.round(recommendedLoopSeconds * fps));
  let bestFrames = totalFrames;
  let bestDifference = Math.abs(totalFrames - targetFrames);
  const maxRepeats = Math.max(1, Math.floor(totalFrames / fps));
  for (let repeats = 1; repeats <= maxRepeats; repeats += 1) {
    if (totalFrames % repeats !== 0) continue;
    const candidateFrames = totalFrames / repeats;
    if (candidateFrames % fps !== 0) continue;
    const difference = Math.abs(candidateFrames - targetFrames);
    if (difference < bestDifference) {
      bestFrames = candidateFrames;
      bestDifference = difference;
    }
  }
  return bestFrames;
}

/** 返回一份默认情绪画像，保证模型异常时流程仍可继续。 */
export function createDefaultEmotionProfile(
  audiomap: AudioMap,
): EmotionProfile {
  return {
    song_summary: "根据有限歌曲资料生成的中性视觉画像",
    valence: 0,
    arousal: 0,
    dominant_emotions: ["calm"],
    secondary_emotions: [],
    energy_arc: "unknown",
    sections: audiomap.sections.map((section) => ({
      section_id: section.id,
      label: section.label,
      valence_local: 0,
      arousal_local: 0,
      visual_intent: "保持中性、无文字的氛围变化",
    })),
    lyrical_themes: [],
    confidence: 0.2,
    abstain_reason: "可用歌曲资料不足，已使用默认画像",
  };
}

/** 检查情绪画像中的歌曲段落引用是否存在于确定性音乐骨架。 */
export function validateEmotionProfileReferences(
  profile: EmotionProfile,
  audiomap: AudioMap,
): string[] {
  const sectionIds = new Set(audiomap.sections.map((section) => section.id));
  return profile.sections.flatMap((section, index) =>
    sectionIds.has(section.section_id)
      ? []
      : [`sections[${index}].section_id 引用了不存在的 ${section.section_id}`],
  );
}

export interface ValidationIssue {
  path: string;
  expected: string;
  received: unknown;
  message: string;
}

/** 对视觉规格执行模板注册表、循环和性能约束校验。 */
export function validateVisualSpec(
  input: unknown,
  audiomap?: AudioMap,
): { spec: VisualSpec; issues: ValidationIssue[] } {
  const parsed = visualSpecSchema.safeParse(input);
  if (!parsed.success)
    return {
      spec: createDefaultVisualSpec(),
      issues: parsed.error.issues.map((issue) => ({
        path: issue.path.join("."),
        expected: issue.message,
        received: undefined,
        message: issue.message,
      })),
    };
  let spec = parsed.data;
  const issues: ValidationIssue[] = [];
  const supported = Object.fromEntries(
    capabilityCatalog.elements.map((item) => [item.type, item.motion_patterns]),
  ) as unknown as Record<ElementType, readonly MotionPattern[]>;
  const safePatterns =
    capabilityCatalog.loop_safe_patterns as readonly MotionPattern[];
  if (spec.composition_id !== "LoopBackground")
    issues.push({
      path: "composition_id",
      expected: "LoopBackground",
      received: spec.composition_id,
      message: "模板库组合 ID 必须为 LoopBackground",
    });
  if (
    spec.loop.seamless_required &&
    spec.elements.some(
      (element) => !safePatterns.includes(element.motion_pattern),
    )
  )
    issues.push({
      path: "elements",
      expected: "loop-safe motion pattern",
      received: spec.elements.map((element) => element.motion_pattern),
      message: "存在未经循环验证的运动模式",
    });
  const opacitySum = spec.elements.reduce(
    (sum, element) => sum + element.opacity,
    0,
  );
  if (opacitySum > capabilityCatalog.limits.max_opacity_sum)
    issues.push({
      path: "elements.opacity",
      expected: `sum <= ${capabilityCatalog.limits.max_opacity_sum}`,
      received: opacitySum,
      message: "元素透明度总和超出性能上限",
    });
  const mediaCount = spec.elements.filter(
    (element) =>
      element.type === "image_asset" || element.type === "video_asset",
  ).length;
  if (mediaCount > capabilityCatalog.limits.max_media_elements)
    issues.push({
      path: "elements",
      expected: `media elements <= ${capabilityCatalog.limits.max_media_elements}`,
      received: mediaCount,
      message: "媒体元素数量超出安全上限",
    });
  const normalizedElements = spec.elements.map((element, index) => {
    if (!supported[element.type].includes(element.motion_pattern))
      issues.push({
        path: `elements[${index}].motion_pattern`,
        expected: supported[element.type].join("|"),
        received: element.motion_pattern,
        message: "该元素不支持此运动模式",
      });
    const params = validateElementParams(element.type, element.params);
    if (!params.success) {
      for (const issue of params.error.issues)
        issues.push({
          path: `elements[${index}].params.${issue.path.join(".")}`,
          expected: issue.message,
          received: undefined,
          message: `模板参数无效：${issue.message}`,
        });
      return element;
    }
    if (
      element.type === "particle_field" &&
      "count" in params.data &&
      params.data.count > capabilityCatalog.limits.max_particles
    )
      issues.push({
        path: `elements[${index}].params.count`,
        expected: `<= ${capabilityCatalog.limits.max_particles}`,
        received: params.data.count,
        message: "粒子数量超出安全上限",
      });
    return { ...element, params: params.data };
  });
  spec = { ...spec, elements: normalizedElements };
  const plannedAssets = spec.planned_assets ?? [];
  const plannedByKey = new Map(
    plannedAssets.map((asset) => [asset.asset_key, asset]),
  );
  for (const [index, element] of spec.elements.entries()) {
    if (element.type !== "image_asset" && element.type !== "video_asset")
      continue;
    const assetKey =
      typeof element.params.asset_key === "string"
        ? element.params.asset_key
        : "";
    const planned = plannedByKey.get(assetKey);
    if (!planned) {
      issues.push({
        path: `elements[${index}].params.asset_key`,
        expected: "planned_assets 中存在对应素材计划",
        received: assetKey,
        message: "媒体元素没有对应的素材计划",
      });
    } else if (
      (element.type === "image_asset" ? "image" : "video") !== planned.kind
    ) {
      issues.push({
        path: `elements[${index}].params.asset_key`,
        expected: planned.kind,
        received: element.type,
        message: "媒体元素类型与素材计划不一致",
      });
    }
  }
  if (
    audiomap &&
    spec.section_overrides?.some(
      (override) =>
        !audiomap.sections.some(
          (section) => section.id === override.section_id,
        ),
    )
  )
    issues.push({
      path: "section_overrides",
      expected: "引用 audiomap section id",
      received: spec.section_overrides,
      message: "段落覆盖引用了不存在的 section",
    });
  return { spec, issues };
}

/** 将校验后的方案补齐到渲染时所需的最小安全规格。 */
export function normalizeVisualSpec(
  input: unknown,
  audiomap?: AudioMap,
): { spec: VisualSpec; issues: ValidationIssue[]; fallback: boolean } {
  const result = validateVisualSpec(input, audiomap);
  if (result.issues.length === 0) {
    const recommendedLoopSeconds =
      audiomap?.summary_for_llm.recommended_loop_seconds ??
      result.spec.duration_seconds;
    const aligned = {
      ...result.spec,
      loop: {
        ...result.spec.loop,
        loop_frames: alignLoopFrames(
          result.spec.duration_seconds,
          result.spec.fps,
          recommendedLoopSeconds,
        ),
      },
    };
    return { spec: aligned, issues: [], fallback: false };
  }
  const candidate = result.spec;
  const defaults = createDefaultVisualSpec(
    candidate.duration_seconds,
    candidate.fps,
    candidate.resolution,
  );
  const safe = {
    ...defaults,
    loop: {
      ...defaults.loop,
      loop_frames: alignLoopFrames(
        defaults.duration_seconds,
        defaults.fps,
        audiomap?.summary_for_llm.recommended_loop_seconds ??
          defaults.duration_seconds,
      ),
    },
  };
  return { spec: safe, issues: result.issues, fallback: true };
}

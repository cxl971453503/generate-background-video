import { z } from "zod";

export type RegisteredElementType =
  | "gradient_background"
  | "particle_field"
  | "geometry_layer"
  | "path_layer"
  | "image_asset"
  | "video_asset"
  | "grid_drift"
  | "noise_overlay"
  | "light_streak"
  | "ripple_layer"
  | "paint_splash"
  | "audio_visualizer";
export const elementTypeValues = [
  "gradient_background",
  "particle_field",
  "geometry_layer",
  "path_layer",
  "image_asset",
  "video_asset",
  "grid_drift",
  "noise_overlay",
  "light_streak",
  "ripple_layer",
  "paint_splash",
  "audio_visualizer",
] as const;
export const motionPatternValues = [
  "sine",
  "linear_loop",
  "vortex_loop",
  "pulse",
  "static",
  "drift_loop",
  "ripple_loop",
  "splash_loop",
  "audio_reactive",
] as const;
type RegisteredMotionPattern = (typeof motionPatternValues)[number];
const motionPatternsByType: Record<
  RegisteredElementType,
  readonly RegisteredMotionPattern[]
> = {
  gradient_background: ["static", "sine", "drift_loop"],
  particle_field: ["linear_loop", "sine", "vortex_loop", "drift_loop"],
  geometry_layer: ["sine", "pulse", "static", "drift_loop"],
  path_layer: ["sine", "pulse", "static", "drift_loop"],
  image_asset: ["sine", "static", "drift_loop"],
  video_asset: ["static"],
  grid_drift: ["linear_loop", "drift_loop", "static"],
  noise_overlay: ["static", "drift_loop"],
  light_streak: ["linear_loop", "sine", "drift_loop"],
  ripple_layer: ["ripple_loop", "pulse"],
  paint_splash: ["splash_loop", "drift_loop", "pulse"],
  audio_visualizer: ["audio_reactive", "pulse", "linear_loop"],
};

/** 模板库颜色槽位。 */
export const paletteSlotSchema = z.enum(["background", "primary", "accent"]);
export type PaletteSlot = z.infer<typeof paletteSlotSchema>;
const sizeRange = z
  .tuple([z.number().min(0.5).max(1200), z.number().min(0.5).max(1200)])
  .refine(([min, max]) => min <= max, "最小尺寸不能大于最大尺寸");
const hexColor = z.string().regex(/^#[0-9A-Fa-f]{6}$/);

/** 为每个原语声明可由模型调整的有限参数。 */
export const elementParamSchemas = {
  gradient_background: z
    .object({
      angle_deg: z.number().min(0).max(360),
      drift_amount: z.number().min(0).max(1),
      color_slots: z.array(paletteSlotSchema).min(1).max(3),
    })
    .strict(),
  particle_field: z
    .object({
      count: z.number().int().min(20).max(500),
      size_range: z
        .tuple([z.number().min(0.5).max(40), z.number().min(0.5).max(40)])
        .refine(([min, max]) => min <= max),
      speed: z.number().min(0).max(1),
      color_slot: paletteSlotSchema.default("primary"),
      center_x_percent: z.number().min(0).max(100).optional(),
      center_y_percent: z.number().min(0).max(100).optional(),
      spread_x_percent: z.number().min(1).max(100).optional(),
      spread_y_percent: z.number().min(1).max(100).optional(),
    })
    .strict(),
  geometry_layer: z
    .object({
      shape: z.enum([
        "circle",
        "rect",
        "ring",
        "ellipse_ring",
        "line",
        "triangle",
        "diamond",
        "pentagon",
        "hexagon",
        "star",
        "arch",
        "cross",
      ]),
      count: z.number().int().min(1).max(24),
      size_range: sizeRange,
      stroke_width: z.number().min(1).max(40).default(3),
      fill: z.boolean().default(false),
      color_slot: paletteSlotSchema,
      center_x_percent: z.number().min(0).max(100).optional(),
      center_y_percent: z.number().min(0).max(100).optional(),
      ellipse_ratio: z.number().min(0.2).max(1).optional(),
      breath_amount: z.number().min(0).max(0.35).optional(),
    })
    .strict(),
  path_layer: z
    .object({
      path_data: z
        .string()
        .min(1)
        .max(1800)
        .regex(/^[MmLlHhVvCcSsQqTtAaZz0-9 ., +\\-]+$/),
      count: z.number().int().min(1).max(12),
      size_range: z
        .tuple([z.number().min(20).max(1200), z.number().min(20).max(1200)])
        .refine(([min, max]) => min <= max),
      stroke_width: z.number().min(1).max(40).default(4),
      fill: z.boolean().default(false),
      color_slot: paletteSlotSchema,
    })
    .strict(),
  image_asset: z
    .object({
      asset_key: z.string().regex(/^[a-zA-Z0-9_-]{2,80}$/),
      x_percent: z.number().min(0).max(100),
      y_percent: z.number().min(0).max(100),
      width_percent: z.number().min(5).max(100),
      height_percent: z.number().min(5).max(100),
      fit: z.enum(["cover", "contain"]),
      corner_radius: z.number().min(0).max(100),
      zoom_amount: z.number().min(0).max(0.2),
    })
    .strict(),
  video_asset: z
    .object({
      asset_key: z.string().regex(/^[a-zA-Z0-9_-]{2,80}$/),
      x_percent: z.number().min(0).max(100),
      y_percent: z.number().min(0).max(100),
      width_percent: z.number().min(5).max(100),
      height_percent: z.number().min(5).max(100),
      fit: z.enum(["cover", "contain"]),
      corner_radius: z.number().min(0).max(100),
    })
    .strict(),
  grid_drift: z
    .object({
      cell_size: z.number().min(10).max(200),
      direction: z.enum(["up", "down", "left", "right"]),
      speed: z.number().min(0).max(1),
      line_width: z.number().min(1).max(8).default(2),
      color_slot: paletteSlotSchema,
    })
    .strict(),
  noise_overlay: z
    .object({
      scale: z.number().min(0.5).max(3),
      intensity: z.number().min(0).max(1),
      color_slot: paletteSlotSchema.default("accent"),
    })
    .strict(),
  light_streak: z
    .object({
      count: z.number().int().min(1).max(12),
      width_range: z
        .tuple([z.number().min(1).max(80), z.number().min(1).max(300)])
        .refine(([min, max]) => min <= max),
      length_range: z
        .tuple([z.number().min(20).max(1600), z.number().min(20).max(2400)])
        .refine(([min, max]) => min <= max),
      angle_deg: z.number().min(0).max(360),
      speed: z.number().min(0).max(1),
      color_slot: paletteSlotSchema,
    })
    .strict(),
  ripple_layer: z
    .object({
      count: z.number().int().min(1).max(8),
      max_radius: z.number().min(20).max(1600),
      speed: z.number().min(0).max(1),
      stroke_width: z.number().min(1).max(30),
      color_slot: paletteSlotSchema,
    })
    .strict(),
  paint_splash: z
    .object({
      colors: z.array(hexColor).min(4).max(12),
      stroke_count: z.number().int().min(4).max(24),
      droplets_per_stroke: z.number().int().min(6).max(48),
      min_radius: z.number().min(12).max(240),
      max_radius: z.number().min(40).max(900),
      velocity: z.number().min(0.1).max(1),
      spread: z.number().min(0.1).max(1),
      texture: z.number().min(0).max(1),
    })
    .strict()
    .refine(
      (value) => value.min_radius <= value.max_radius,
      "颜料最小半径不能大于最大半径",
    ),
  audio_visualizer: z
    .object({
      mode: z.enum(["bars", "waveform", "radial"]),
      visual_style: z
        .enum(["satin", "glass", "capsule", "line", "dots"])
        .default("satin"),
      layout: z.enum(["center", "bottom", "mirror"]).default("mirror"),
      bar_count: z.number().int().min(8).max(64),
      amplitude: z.number().min(0.1).max(1),
      smoothing: z.number().min(0).max(1),
      glow: z.number().min(0).max(1).default(0.3),
      color_slot: paletteSlotSchema,
      secondary_color_slot: paletteSlotSchema,
    })
    .strict(),
} as const;

/** 由参数 Schema 自动生成并注入模型提示词的模板能力清单。 */
export const capabilityCatalog = {
  elements: [
    {
      type: "gradient_background",
      motion_patterns: motionPatternsByType.gradient_background,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.gradient_background),
    },
    {
      type: "particle_field",
      motion_patterns: motionPatternsByType.particle_field,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.particle_field),
    },
    {
      type: "geometry_layer",
      motion_patterns: motionPatternsByType.geometry_layer,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.geometry_layer),
    },
    {
      type: "path_layer",
      motion_patterns: motionPatternsByType.path_layer,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.path_layer),
    },
    {
      type: "image_asset",
      motion_patterns: motionPatternsByType.image_asset,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.image_asset),
    },
    {
      type: "video_asset",
      motion_patterns: motionPatternsByType.video_asset,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.video_asset),
    },
    {
      type: "grid_drift",
      motion_patterns: motionPatternsByType.grid_drift,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.grid_drift),
    },
    {
      type: "noise_overlay",
      motion_patterns: motionPatternsByType.noise_overlay,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.noise_overlay),
    },
    {
      type: "light_streak",
      motion_patterns: motionPatternsByType.light_streak,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.light_streak),
    },
    {
      type: "ripple_layer",
      motion_patterns: motionPatternsByType.ripple_layer,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.ripple_layer),
    },
    {
      type: "paint_splash",
      motion_patterns: motionPatternsByType.paint_splash,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.paint_splash),
    },
    {
      type: "audio_visualizer",
      motion_patterns: motionPatternsByType.audio_visualizer,
      loop_safe: true,
      params_schema: z.toJSONSchema(elementParamSchemas.audio_visualizer),
    },
  ],
  loop_safe_patterns: motionPatternValues,
  limits: {
    max_elements: 8,
    max_media_elements: 3,
    max_particles: 500,
    max_opacity_sum: 4,
  },
} as const;

/** 校验单个元素的参数，并返回带默认值的规范参数对象。 */
export function validateElementParams(
  type: RegisteredElementType,
  params: unknown,
) {
  if (
    type === "audio_visualizer" &&
    params &&
    typeof params === "object" &&
    !Array.isArray(params)
  ) {
    const {
      texture: _legacyTexture,
      depth: _legacyDepth,
      ...currentParams
    } = params as Record<string, unknown>;
    return elementParamSchemas[type].safeParse(currentParams);
  }
  return elementParamSchemas[type].safeParse(params);
}

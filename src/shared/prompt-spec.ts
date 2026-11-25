import { alignLoopFrames, visualSpecSchema } from "./visual-spec";
import type { VisualSpec } from "./visual-spec";

const paletteColors = [
  "#FF315A",
  "#FF762E",
  "#FFD83D",
  "#8DE34A",
  "#00D5C5",
  "#218CFF",
  "#6858F4",
  "#D34FE8",
];

/** 识别无需外部模型即可直接生成的本地颜料飞溅描述。 */
export function isLocalPaintPrompt(prompt: string) {
  return /调色盘|色彩|多色|颜色|颜料|油彩|油漆|飞溅|泼|甩|撞色|笔触|paint|splash|palette|color/i.test(
    prompt,
  );
}

/** 识别需要节拍、波形或频谱响应的本地音频可视化描述。 */
export function isAudioVisualizerPrompt(prompt: string) {
  return /音频|音乐可视化|节拍|频谱|波形|声波|audio|visualizer|spectrum|waveform|beat/i.test(
    prompt,
  );
}

function resolveAudioVisualizerMode(
  prompt: string,
): "bars" | "waveform" | "radial" {
  return /波形|waveform|曲线/i.test(prompt)
    ? "waveform"
    : /环形|圆环|radial|circle/i.test(prompt)
      ? "radial"
      : "bars";
}

function resolveAudioVisualizerStyle(
  prompt: string,
): "satin" | "capsule" | "line" | "dots" {
  return /胶囊|圆角|capsule/i.test(prompt)
    ? "capsule"
    : /细线|线条|line/i.test(prompt)
      ? "line"
      : /圆点|点阵|dots/i.test(prompt)
        ? "dots"
        : "satin";
}

function resolveAudioVisualizerLayout(
  prompt: string,
): "center" | "bottom" | "mirror" {
  return /底部|下沿|bottom/i.test(prompt)
    ? "bottom"
    : /居中|center/i.test(prompt)
      ? "center"
      : "mirror";
}

function resolveAudioMaterial(prompt: string) {
  return {
    glow: /柔和辉光|柔和光晕|soft glow/i.test(prompt)
      ? 0.44
      : /辉光|光晕|neon|glow/i.test(prompt)
        ? 0.38
        : 0.28,
  };
}

/** 将自由提示词落到当前可验证的本地视觉模板；不执行模型返回的代码。 */
export function createPromptVisualSpec(
  prompt: string,
  durationSeconds = 20,
): VisualSpec {
  const normalizedPrompt = prompt.trim().toLocaleLowerCase();
  const paintLike = isLocalPaintPrompt(normalizedPrompt);
  const audioLike = isAudioVisualizerPrompt(normalizedPrompt);
  const audioMode = resolveAudioVisualizerMode(normalizedPrompt);
  const audioStyle = resolveAudioVisualizerStyle(normalizedPrompt);
  const audioLayout = resolveAudioVisualizerLayout(normalizedPrompt);
  const audioMaterial = resolveAudioMaterial(normalizedPrompt);
  const loopFrames = alignLoopFrames(durationSeconds, 30, paintLike ? 10 : 8);
  const spec = {
    composition_id: "LoopBackground",
    duration_seconds: durationSeconds,
    fps: 30 as const,
    resolution: { width: 1920, height: 1080 },
    loop: {
      loop_frames: loopFrames,
      seamless_required: true,
      strategy: "frame_modulo" as const,
    },
    global_palette: {
      background: "#120D1C",
      primary: "#322244",
      accent: "#213449",
      mood: "dark_high_contrast" as const,
    },
    elements: [
      {
        type: "gradient_background" as const,
        opacity: 1,
        motion_pattern: "sine" as const,
        params: {
          angle_deg: 135,
          drift_amount: 0.08,
          color_slots: ["background", "primary", "accent"],
        },
      },
      audioLike
        ? {
            type: "audio_visualizer" as const,
            opacity: 0.94,
            motion_pattern: "audio_reactive" as const,
            params: {
              mode: audioMode,
              visual_style: audioStyle,
              layout: audioLayout,
              bar_count: 32,
              amplitude: 0.72,
              smoothing: 0.58,
              glow: audioMaterial.glow,
              color_slot: "primary" as const,
              secondary_color_slot: "accent" as const,
            },
          }
        : paintLike
          ? {
              type: "paint_splash" as const,
              opacity: 0.99,
              motion_pattern: "splash_loop" as const,
              params: {
                colors: paletteColors,
                stroke_count: 20,
                droplets_per_stroke: 30,
                min_radius: 32,
                max_radius: 180,
                velocity: 0.98,
                spread: 1,
                texture: 0.96,
              },
            }
          : {
              type: "paint_splash" as const,
              opacity: 0.92,
              motion_pattern: "splash_loop" as const,
              params: {
                colors: paletteColors,
                stroke_count: 14,
                droplets_per_stroke: 22,
                min_radius: 32,
                max_radius: 220,
                velocity: 0.78,
                spread: 0.76,
                texture: 0.82,
              },
            },
      ...(!audioLike
        ? [
            {
              type: "noise_overlay" as const,
              opacity: 0.06,
              motion_pattern: "static" as const,
              params: { scale: 1.2, intensity: 0.32, color_slot: "accent" },
            },
          ]
        : []),
    ],
    confidence: 1,
  };
  return visualSpecSchema.parse(spec);
}

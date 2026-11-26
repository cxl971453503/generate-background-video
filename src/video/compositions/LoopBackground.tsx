import { AbsoluteFill } from "remotion";
import { useMemo } from "react";
import {
  makeAudioClock,
  resolveAudioTiming,
  resolveVideoTiming,
} from "../../shared/loop-timing";
import { GradientBackground } from "../primitives/GradientBackground";
import { ParticleField } from "../primitives/ParticleField";
import { GeometryLayer } from "../primitives/GeometryLayer";
import { GridDrift } from "../primitives/GridDrift";
import { NoiseOverlay } from "../primitives/NoiseOverlay";
import { LightStreak } from "../primitives/LightStreak";
import { RippleLayer } from "../primitives/RippleLayer";
import { PathLayer } from "../primitives/PathLayer";
import { MediaAssetLayer } from "../primitives/MediaAssetLayer";
import { PaintSplashLayer } from "../primitives/PaintSplashLayer";
import { AudioVisualizerLayer } from "../primitives/AudioVisualizerLayer";
import type { LoopBackgroundProps } from "../lib/types";

const componentMap = {
  gradient_background: GradientBackground,
  particle_field: ParticleField,
  geometry_layer: GeometryLayer,
  path_layer: PathLayer,
  grid_drift: GridDrift,
  noise_overlay: NoiseOverlay,
  light_streak: LightStreak,
  ripple_layer: RippleLayer,
  paint_splash: PaintSplashLayer,
  audio_visualizer: AudioVisualizerLayer,
} as const;
const paintLineTypes = new Set(["light_streak", "path_layer", "grid_drift"]);

/** 根据视觉规格把注册表中的参数化原语组合成无文字循环背景。 */
export function LoopBackground({
  spec,
  audiomap,
  audiomapSummary,
  assetSources,
  assetDurations,
  timing,
}: LoopBackgroundProps) {
  const { width, height } = spec.resolution;
  const audioClock = useMemo(
    () =>
      makeAudioClock(
        timing?.audio ??
          resolveAudioTiming(spec, audiomap, [], audiomapSummary?.bpm),
        spec.fps,
        spec.loop.loop_frames,
        audiomap,
      ),
    [spec, audiomap, audiomapSummary?.bpm, timing],
  );
  const hasPaintSplash = spec.elements.some(
    (element) => element.type === "paint_splash",
  );
  return (
    <AbsoluteFill
      style={{
        width,
        height,
        overflow: "hidden",
        backgroundColor: spec.global_palette.background,
      }}
    >
      {spec.elements.map((element, index) => {
        if (
          hasPaintSplash &&
          (paintLineTypes.has(element.type) ||
            (element.type === "geometry_layer" &&
              element.params.shape === "line"))
        )
          return null;
        if (element.type === "image_asset" || element.type === "video_asset") {
          const assetKey = String(element.params.asset_key ?? "");
          const asset = timing?.assets[assetKey];
          const duration = assetDurations?.[assetKey];
          const videoTiming =
            asset?.kind === "video"
              ? asset.timing
              : !timing && duration
                ? resolveVideoTiming(spec.loop.loop_frames, spec.fps, duration)
                : undefined;
          return (
            <MediaAssetLayer
              key={`${element.type}-${index}`}
              element={element}
              spec={spec}
              src={assetSources?.[assetKey]}
              videoTiming={videoTiming}
            />
          );
        }
        const Component = componentMap[element.type];
        return (
          <Component
            key={`${element.type}-${index}`}
            element={element}
            spec={spec}
            audioClock={audioClock}
          />
        );
      })}
    </AbsoluteFill>
  );
}

import {
  Img,
  Sequence,
  Video,
  interpolate,
  useCurrentFrame,
  useVideoConfig,
} from "remotion";
import type { CSSProperties } from "react";
import { sineLoop, useLoopFrame } from "../lib/loop";
import type { PrimitiveProps } from "../lib/types";

/** 在循环输出尾部淡入视频的起始帧，闭合原始视频的时间接缝。 */
function VideoLoopSeam({
  src,
  style,
  sourceFrames,
  overlapFrames,
}: {
  src: string;
  style: CSSProperties;
  sourceFrames: number;
  overlapFrames: number;
}) {
  const frame = useCurrentFrame();
  const opacity = interpolate(frame, [0, overlapFrames - 1], [0, 1], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const sourceOverlap = Math.min(overlapFrames, sourceFrames);
  return (
    <Video
      src={src}
      muted
      loop
      crossOrigin="anonymous"
      volume={0}
      trimBefore={Math.max(0, sourceFrames - sourceOverlap + 1)}
      durationInFrames={sourceOverlap}
      style={{ ...style, opacity: opacity * Number(style.opacity ?? 1) }}
    />
  );
}

/** 将经资源库审核的图片或静音视频按参数裁切到指定画面区域。 */
export function MediaAssetLayer({
  element,
  spec,
  src,
  durationSeconds,
}: PrimitiveProps & { src?: string; durationSeconds?: number }) {
  const { fps, durationInFrames } = useVideoConfig();
  const frame = useCurrentFrame();
  const loopFrame = useLoopFrame(spec.loop.loop_frames);
  if (!src) return null;
  const p = element.params;
  const left = Number(p.x_percent ?? 0);
  const top = Number(p.y_percent ?? 0);
  const width = Number(p.width_percent ?? 100);
  const height = Number(p.height_percent ?? 100);
  const zoom = Number(p.zoom_amount ?? 0);
  const drift = zoom ? sineLoop(loopFrame, spec.loop.loop_frames, 1) * zoom : 0;
  const style = {
    position: "absolute" as const,
    left: `${left}%`,
    top: `${top}%`,
    width: `${width}%`,
    height: `${height}%`,
    objectFit: String(p.fit ?? "cover") as "cover" | "contain",
    objectPosition: "center",
    borderRadius: Number(p.corner_radius ?? 0),
    opacity: element.opacity,
    scale: 1 + drift,
    overflow: "hidden",
  };
  if (element.type === "image_asset") return <Img src={src} style={style} />;
  if (!durationSeconds || durationSeconds <= 0) return null;
  const sourceFrames = Math.max(4, Math.round(durationSeconds * fps));
  const overlapFrames = Math.max(
    2,
    Math.min(Math.round(fps * 0.75), Math.floor(durationInFrames / 4)),
  );
  const seamStart = Math.max(0, durationInFrames - overlapFrames);
  const seamProgress = interpolate(
    frame,
    [seamStart, durationInFrames - 1],
    [0, 1],
    { extrapolateLeft: "clamp", extrapolateRight: "clamp" },
  );
  const videoStyle = {
    ...style,
    opacity: element.opacity * (1 - seamProgress),
  };
  return (
    <>
      <Video
        src={src}
        muted
        loop
        crossOrigin="anonymous"
        volume={0}
        style={videoStyle}
      />
      <Sequence from={seamStart} durationInFrames={overlapFrames}>
        <VideoLoopSeam
          src={src}
          style={style}
          sourceFrames={sourceFrames}
          overlapFrames={overlapFrames}
        />
      </Sequence>
    </>
  );
}

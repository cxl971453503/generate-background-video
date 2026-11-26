import { Freeze, Img, Loop, Video, useCurrentFrame } from "remotion";
import type { CSSProperties } from "react";
import { getVideoPlayback, smoothstep } from "../../shared/loop-timing";
import type { VideoTiming } from "../../shared/loop-timing";
import { sineLoop, useLoopFrame } from "../lib/loop";
import type { PrimitiveProps } from "../lib/types";

function VideoCycle({
  src,
  style,
  timing,
}: {
  src: string;
  style: CSSProperties;
  timing: VideoTiming;
}) {
  const frame = useCurrentFrame();
  const { mainSourceFrames, rate, overlapOutputFrames } =
    getVideoPlayback(timing);
  const overlap = frame < overlapOutputFrames;
  const headWeight = smoothstep((frame * rate) / timing.overlapSourceFrames);
  return (
    <>
      <Video
        src={src}
        muted
        crossOrigin="anonymous"
        trimBefore={timing.sourceStartFrame}
        playbackRate={rate}
        style={{ ...style, opacity: headWeight }}
      />
      {overlap && (
        <Video
          src={src}
          muted
          crossOrigin="anonymous"
          trimBefore={timing.sourceStartFrame + mainSourceFrames}
          playbackRate={rate}
          style={{
            ...style,
            opacity: 1 - headWeight,
            mixBlendMode: "plus-lighter",
          }}
        />
      )}
    </>
  );
}

/** 图层变换跟随画面周期，视频播放和交叠使用已确定的素材子周期。 */
export function MediaAssetLayer({
  element,
  spec,
  src,
  videoTiming,
}: Pick<PrimitiveProps, "element" | "spec"> & {
  src?: string;
  videoTiming?: VideoTiming;
}) {
  const loopFrame = useLoopFrame(spec.loop.loop_frames);
  if (!src) return null;
  const p = element.params;
  const zoom = Number(p.zoom_amount ?? 0);
  const drift = sineLoop(loopFrame, spec.loop.loop_frames, 1) * zoom;
  const style: CSSProperties = {
    position: "absolute",
    left: `${Number(p.x_percent ?? 0)}%`,
    top: `${Number(p.y_percent ?? 0)}%`,
    width: `${Number(p.width_percent ?? 100)}%`,
    height: `${Number(p.height_percent ?? 100)}%`,
    borderRadius: Number(p.corner_radius ?? 0),
    opacity: element.opacity,
    scale: 1 + drift,
    overflow: "hidden",
  };
  const objectFit = p.fit === "contain" ? "contain" : "cover";
  if (element.type === "image_asset")
    return <Img src={src} style={{ ...style, objectFit }} />;
  if (!videoTiming) return null;
  const mediaStyle: CSSProperties = {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    objectFit,
  };
  return (
    <div style={{ ...style, isolation: "isolate" }}>
      {videoTiming.overlapSourceFrames === 0 ? (
        <Freeze frame={0}>
          <Video
            src={src}
            muted
            crossOrigin="anonymous"
            trimBefore={videoTiming.sourceStartFrame}
            style={mediaStyle}
          />
        </Freeze>
      ) : (
        <Loop durationInFrames={videoTiming.periodFrames} layout="none">
          <VideoCycle src={src} style={mediaStyle} timing={videoTiming} />
        </Loop>
      )}
    </div>
  );
}

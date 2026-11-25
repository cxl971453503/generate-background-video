import { useMemo } from "react";
import { useLoopFrame, pulseLoop, rotationLoop, sineLoop } from "../lib/loop";
import { createSeededRandom } from "../lib/seededRandom";
import { resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

/** 绘制经过路径字符校验的 SVG 路径，支持星形、多边形和自定义轮廓的循环布局。 */
export function PathLayer({ element, spec }: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const p = element.params;
  const pathData = String(p.path_data ?? "M 0 -80 L 70 60 L -70 60 Z");
  const count = Math.max(1, Math.min(12, Number(p.count ?? 4)));
  const range = Array.isArray(p.size_range)
    ? (p.size_range as number[])
    : [120, 360];
  const items = useMemo(() => {
    const random = createSeededRandom(
      `${spec.composition_id}-path-${pathData}`,
    );
    return Array.from({ length: count }, () => ({
      x: random() * width,
      y: random() * height,
      size: range[0]! + random() * (range[1]! - range[0]!),
      phase: random() * Math.PI * 2,
    }));
  }, [count, height, pathData, range[0], range[1], spec.composition_id, width]);
  const frame = useLoopFrame(spec.loop.loop_frames);
  const color = resolveColor(
    spec.global_palette,
    String(p.color_slot ?? "accent"),
  );
  const strokeWidth = Number(p.stroke_width ?? 4);
  const fill = Boolean(p.fill);
  return (
    <svg
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        opacity: element.opacity,
      }}
      viewBox={`0 0 ${width} ${height}`}
    >
      {items.map((item, index) => {
        const shift =
          element.motion_pattern === "sine" ||
          element.motion_pattern === "drift_loop"
            ? sineLoop(frame, spec.loop.loop_frames, 1) * 30
            : 0;
        const pulse =
          element.motion_pattern === "pulse"
            ? 0.88 + pulseLoop(frame, spec.loop.loop_frames, 1) * 0.18
            : 1;
        const rotation =
          element.motion_pattern === "drift_loop"
            ? rotationLoop(frame, spec.loop.loop_frames, 1)
            : item.phase * 12;
        return (
          <path
            key={index}
            d={pathData}
            transform={`translate(${item.x + shift} ${item.y}) rotate(${rotation}) scale(${(item.size / 200) * pulse})`}
            fill={fill ? color : "none"}
            stroke={color}
            strokeWidth={strokeWidth}
            opacity={0.78}
          />
        );
      })}
    </svg>
  );
}

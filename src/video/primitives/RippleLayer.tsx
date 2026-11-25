import { useMemo } from "react";
import { useLoopFrame, loopProgress, pulseLoop } from "../lib/loop";
import { createSeededRandom } from "../lib/seededRandom";
import { resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

/** 绘制半径和透明度在周期边界同时归零的涟漪层。 */
export function RippleLayer({ element, spec }: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const p = element.params;
  const count = Math.max(1, Math.min(8, Math.round(Number(p.count ?? 3))));
  const items = useMemo(() => {
    const random = createSeededRandom(`${spec.composition_id}-ripple`);
    return Array.from({ length: count }, () => ({
      x: width * (0.2 + random() * 0.6),
      y: height * (0.2 + random() * 0.6),
      offset: random(),
    }));
  }, [count, spec.composition_id, width, height]);
  const progress = loopProgress(
    useLoopFrame(spec.loop.loop_frames),
    spec.loop.loop_frames,
  );
  const cycles = Math.max(1, Math.round(Number(p.speed ?? 0.3) * 4));
  const color = resolveColor(
    spec.global_palette,
    String(p.color_slot ?? "primary"),
  );
  const maxRadius = Number(p.max_radius ?? 500);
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
        const phase = (progress * cycles + item.offset) % 1;
        const radius = phase * maxRadius;
        const fade = Math.sin(Math.PI * phase);
        const opacity =
          fade *
          (0.22 +
            pulseLoop(
              useLoopFrame(spec.loop.loop_frames),
              spec.loop.loop_frames,
              1,
            ) *
              0.16);
        return (
          <circle
            key={index}
            cx={item.x}
            cy={item.y}
            r={radius}
            fill="none"
            stroke={color}
            strokeWidth={Number(p.stroke_width ?? 5)}
            opacity={opacity}
          />
        );
      })}
    </svg>
  );
}

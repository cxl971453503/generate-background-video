import { useMemo } from "react";
import { useLoopFrame, loopProgress, sineLoop } from "../lib/loop";
import { createSeededRandom } from "../lib/seededRandom";
import { hexToRgba, resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

/** 绘制从屏幕外进入并在一个周期内回到原位的流光。 */
export function LightStreak({ element, spec }: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const p = element.params;
  const count = Math.max(1, Math.min(12, Math.round(Number(p.count ?? 3))));
  const widthRange = Array.isArray(p.width_range)
    ? (p.width_range as number[])
    : [10, 40];
  const lengthRange = Array.isArray(p.length_range)
    ? (p.length_range as number[])
    : [300, 800];
  const items = useMemo(() => {
    const random = createSeededRandom(`${spec.composition_id}-streak`);
    return Array.from({ length: count }, () => ({
      offset: random(),
      width: Number(
        (widthRange[0]! + random() * (widthRange[1]! - widthRange[0]!)).toFixed(
          2,
        ),
      ),
      length:
        Number(lengthRange[0]!) +
        random() * (Number(lengthRange[1]!) - Number(lengthRange[0]!)),
    }));
  }, [
    count,
    spec.composition_id,
    widthRange[0],
    widthRange[1],
    lengthRange[0],
    lengthRange[1],
  ]);
  const progress = loopProgress(
    useLoopFrame(spec.loop.loop_frames),
    spec.loop.loop_frames,
  );
  const cycles = Math.max(1, Math.round(Number(p.speed ?? 0.3) * 2));
  const angle = Number(p.angle_deg ?? 25);
  const color = resolveColor(
    spec.global_palette,
    String(p.color_slot ?? "accent"),
  );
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
      preserveAspectRatio="none"
    >
      {items.map((item, index) => {
        const x =
          -item.length +
          ((progress * cycles + item.offset) % 1) * (width + item.length * 2);
        const y =
          height * (0.15 + item.offset * 0.7) +
          sineLoop(
            useLoopFrame(spec.loop.loop_frames),
            spec.loop.loop_frames,
            1,
          ) *
            20;
        return (
          <rect
            key={index}
            x={x}
            y={y}
            width={item.length}
            height={item.width}
            rx={item.width / 2}
            fill={hexToRgba(color, 0.55)}
            transform={`rotate(${angle} ${x} ${y})`}
          />
        );
      })}
    </svg>
  );
}

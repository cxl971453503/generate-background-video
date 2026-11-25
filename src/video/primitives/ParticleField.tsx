import { useMemo } from "react";
import { useLoopFrame, loopProgress, sineLoop } from "../lib/loop";
import { createSeededRandom } from "../lib/seededRandom";
import { resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

type Particle = {
  x: number;
  y: number;
  size: number;
  phase: number;
  alpha: number;
};
const clamp = (value: number, min: number, max: number) =>
  Math.max(min, Math.min(max, value));

/** 使用固定种子绘制可循环的粒子场，支持把粒子限制在指定焦点周围。 */
export function ParticleField({ element, spec }: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const params = element.params;
  const count = Math.max(
    20,
    Math.min(500, Math.round(Number(params.count ?? 120))),
  );
  const sizeRange = Array.isArray(params.size_range)
    ? (params.size_range as number[])
    : [1, 3];
  const hasFocus =
    typeof params.center_x_percent === "number" &&
    typeof params.center_y_percent === "number";
  const centerX = (Number(params.center_x_percent ?? 50) / 100) * width;
  const centerY = (Number(params.center_y_percent ?? 50) / 100) * height;
  const spreadX = (width * Number(params.spread_x_percent ?? 100)) / 100;
  const spreadY = (height * Number(params.spread_y_percent ?? 100)) / 100;
  const sourceId = element.source_element_ids?.[0] ?? "unmapped";
  const particles = useMemo<Particle[]>(() => {
    const random = createSeededRandom(
      `${spec.composition_id}-${sourceId}-particles`,
    );
    return Array.from({ length: count }, () => ({
      x: random() * width,
      y: random() * height,
      size: sizeRange[0]! + random() * (sizeRange[1]! - sizeRange[0]!),
      phase: random() * Math.PI * 2,
      alpha: 0.55 + random() * 0.4,
    }));
  }, [
    count,
    sizeRange[0],
    sizeRange[1],
    sourceId,
    spec.composition_id,
    width,
    height,
  ]);
  const localFrame = useLoopFrame(spec.loop.loop_frames);
  const progress = loopProgress(localFrame, spec.loop.loop_frames);
  const speed = clamp(Number(params.speed ?? 0.3), 0, 1);
  const pattern = element.motion_pattern;
  const color = resolveColor(
    spec.global_palette,
    String(params.color_slot ?? "primary"),
  );
  const cycles = Math.max(1, Math.round(speed * 2));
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
      {particles.map((particle, index) => {
        const cycle = progress * Math.PI * 2 * cycles + particle.phase;
        const baseX = hasFocus
          ? centerX + (particle.x / width - 0.5) * spreadX
          : particle.x;
        const baseY = hasFocus
          ? centerY + (particle.y / height - 0.5) * spreadY
          : particle.y;
        const orbitX = hasFocus ? Math.max(14, spreadX * 0.1) : 10;
        const orbitY = hasFocus ? Math.max(10, spreadY * 0.18) : 18;
        let x = hasFocus
          ? baseX + Math.sin(cycle) * orbitX
          : baseX + sineLoop(localFrame, spec.loop.loop_frames, 1) * 10;
        let y = hasFocus
          ? baseY + Math.cos(cycle) * orbitY
          : baseY + Math.cos(cycle) * 18;
        if (pattern === "vortex_loop") {
          const originX = hasFocus ? centerX : width / 2;
          const originY = hasFocus ? centerY : height / 2;
          x =
            originX +
            (baseX - originX) * Math.cos(cycle) -
            (baseY - originY) * Math.sin(cycle);
          y =
            originY +
            (baseX - originX) * Math.sin(cycle) +
            (baseY - originY) * Math.cos(cycle);
        } else if (
          pattern === "linear_loop" ||
          (!hasFocus && pattern === "drift_loop")
        ) {
          const top = hasFocus ? centerY - spreadY / 2 : 0;
          const regionHeight = hasFocus ? spreadY : height;
          y =
            top +
            ((((baseY - top - progress * regionHeight * cycles) %
              regionHeight) +
              regionHeight) %
              regionHeight);
        }
        const minimumVisibleSize = hasFocus ? 1.8 : 1.1;
        return (
          <circle
            key={index}
            cx={x}
            cy={y}
            r={Math.max(minimumVisibleSize, particle.size)}
            fill={color}
            opacity={particle.alpha}
          />
        );
      })}
    </svg>
  );
}

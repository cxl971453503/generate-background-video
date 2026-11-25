import { useLoopFrame, loopProgress } from "../lib/loop";
import { hexToRgba, resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

/** 绘制位移量在循环末端闭合的网格背景。 */
export function GridDrift({ element, spec }: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const p = element.params;
  const cell = Math.max(10, Math.min(200, Number(p.cell_size ?? 80)));
  const progress = loopProgress(
    useLoopFrame(spec.loop.loop_frames),
    spec.loop.loop_frames,
  );
  const travel = cell * Math.max(1, Math.round(Number(p.speed ?? 0.3) * 4));
  const offset =
    element.motion_pattern === "static" ? 0 : (progress * travel) % cell;
  const color = hexToRgba(
    resolveColor(spec.global_palette, String(p.color_slot ?? "primary")),
    0.35,
  );
  const direction = String(p.direction ?? "up");
  const horizontalOffset = direction === "right" ? offset : -offset;
  const verticalOffset = direction === "down" ? offset : -offset;
  const backgroundPosition =
    direction === "left" || direction === "right"
      ? `${horizontalOffset}px 0`
      : `0 ${verticalOffset}px`;
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        opacity: element.opacity,
        backgroundImage: `linear-gradient(${color} ${Number(p.line_width ?? 2)}px, transparent ${Number(p.line_width ?? 2)}px), linear-gradient(90deg, ${color} ${Number(p.line_width ?? 2)}px, transparent ${Number(p.line_width ?? 2)}px)`,
        backgroundSize: `${cell}px ${cell}px`,
        backgroundPosition,
      }}
    />
  );
}

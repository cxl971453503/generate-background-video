import { useMemo } from "react";
import {
  useLoopFrame,
  loopProgress,
  pulseLoop,
  sineLoop,
  rotationLoop,
} from "../lib/loop";
import { createSeededRandom } from "../lib/seededRandom";
import { resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

/** 生成正多边形的 SVG 点串。 */
function polygonPoints(
  cx: number,
  cy: number,
  radius: number,
  sides: number,
  rotation = -Math.PI / 2,
) {
  return Array.from({ length: sides }, (_, index) => {
    const angle = rotation + (index * Math.PI * 2) / sides;
    return `${cx + Math.cos(angle) * radius},${cy + Math.sin(angle) * radius}`;
  }).join(" ");
}

/** 绘制少量确定性几何主体，支持定位的呼吸环与循环形状。 */
export function GeometryLayer({ element, spec }: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const p = element.params;
  const count = Math.max(1, Math.min(24, Math.round(Number(p.count ?? 6))));
  const range = Array.isArray(p.size_range)
    ? (p.size_range as number[])
    : [80, 260];
  const shape = String(p.shape ?? "ring");
  const centered =
    typeof p.center_x_percent === "number" &&
    typeof p.center_y_percent === "number";
  const centerX = (Number(p.center_x_percent ?? 50) / 100) * width;
  const centerY = (Number(p.center_y_percent ?? 50) / 100) * height;
  const items = useMemo(() => {
    if (centered && (shape === "ring" || shape === "ellipse_ring")) {
      return Array.from({ length: count }, (_, index) => ({
        x: centerX,
        y: centerY,
        size:
          count === 1
            ? (range[0]! + range[1]!) / 2
            : range[0]! + ((range[1]! - range[0]!) * index) / (count - 1),
        phase: (index * Math.PI * 2) / count,
      }));
    }
    const random = createSeededRandom(`${spec.composition_id}-geometry`);
    return Array.from({ length: count }, () => ({
      x: centered ? centerX : random() * width,
      y: centered ? centerY : random() * height,
      size: range[0]! + random() * (range[1]! - range[0]!),
      phase: random() * Math.PI * 2,
    }));
  }, [
    centered,
    centerX,
    centerY,
    count,
    range[0],
    range[1],
    shape,
    spec.composition_id,
    width,
    height,
  ]);
  const localFrame = useLoopFrame(spec.loop.loop_frames);
  const progress = loopProgress(localFrame, spec.loop.loop_frames);
  const color = resolveColor(
    spec.global_palette,
    String(p.color_slot ?? "accent"),
  );
  const strokeWidth = Number(p.stroke_width ?? 3);
  const fill = Boolean(p.fill);
  const ellipseRatio = Number(p.ellipse_ratio ?? 0.58);
  const breathAmount = Number(p.breath_amount ?? 0.12);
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
        const isRing = shape === "ring" || shape === "ellipse_ring";
        const wave = Math.sin(progress * Math.PI * 2 + item.phase);
        const pulse = isRing
          ? 1 + wave * breathAmount
          : element.motion_pattern === "pulse"
            ? 0.9 + pulseLoop(localFrame, spec.loop.loop_frames, 1) * 0.15
            : 1;
        const shift =
          !isRing &&
          (element.motion_pattern === "sine" ||
            element.motion_pattern === "drift_loop")
            ? sineLoop(localFrame, spec.loop.loop_frames, 1) * 24
            : 0;
        const x = item.x + shift;
        const y = item.y;
        const size = item.size * pulse;
        const rotation =
          element.motion_pattern === "drift_loop"
            ? rotationLoop(localFrame, spec.loop.loop_frames, 1)
            : item.phase * 30;
        const transform = `rotate(${rotation} ${x} ${y})`;
        const common = {
          stroke: color,
          strokeWidth,
          fill: fill ? color : "none",
          opacity: 0.82,
          transform,
        };
        if (shape === "ellipse_ring")
          return (
            <ellipse
              key={index}
              cx={x}
              cy={y}
              rx={size / 2}
              ry={(size * ellipseRatio) / 2}
              {...common}
            />
          );
        if (shape === "circle")
          return <circle key={index} cx={x} cy={y} r={size / 2} {...common} />;
        if (shape === "rect")
          return (
            <rect
              key={index}
              x={x - size / 2}
              y={y - size / 2}
              width={size}
              height={size}
              rx={size * 0.12}
              {...common}
            />
          );
        if (shape === "line")
          return (
            <line
              key={index}
              x1={x - size}
              y1={y}
              x2={x + size}
              y2={y}
              {...common}
            />
          );
        if (shape === "triangle")
          return (
            <polygon
              key={index}
              points={polygonPoints(x, y, size / 2, 3)}
              {...common}
            />
          );
        if (shape === "diamond")
          return (
            <polygon
              key={index}
              points={polygonPoints(x, y, size / 2, 4, Math.PI / 4)}
              {...common}
            />
          );
        if (shape === "pentagon")
          return (
            <polygon
              key={index}
              points={polygonPoints(x, y, size / 2, 5)}
              {...common}
            />
          );
        if (shape === "hexagon")
          return (
            <polygon
              key={index}
              points={polygonPoints(x, y, size / 2, 6)}
              {...common}
            />
          );
        if (shape === "star") {
          const points = Array.from({ length: 10 }, (_, point) => {
            const angle = -Math.PI / 2 + (point * Math.PI) / 5;
            const radius = point % 2 === 0 ? size / 2 : size / 4;
            return `${x + Math.cos(angle) * radius},${y + Math.sin(angle) * radius}`;
          }).join(" ");
          return <polygon key={index} points={points} {...common} />;
        }
        if (shape === "cross")
          return (
            <path
              key={index}
              d={`M${x - size / 2} ${y - size / 6}H${x - size / 6}V${y - size / 2}H${x + size / 6}V${y - size / 6}H${x + size / 2}V${y + size / 6}H${x + size / 6}V${y + size / 2}H${x - size / 6}V${y + size / 6}H${x - size / 2}Z`}
              {...common}
            />
          );
        if (shape === "arch")
          return (
            <path
              key={index}
              d={`M${x - size / 2} ${y + size / 2}V${y}A${size / 2} ${size / 2} 0 0 1 ${x + size / 2} ${y}V${y + size / 2}`}
              {...common}
            />
          );
        return <circle key={index} cx={x} cy={y} r={size / 2} {...common} />;
      })}
    </svg>
  );
}

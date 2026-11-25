import { hexToRgba, resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

/** 使用 SVG 内置噪声滤镜增加低透明度颗粒质感。 */
export function NoiseOverlay({ element, spec }: PrimitiveProps) {
  const { width, height } = spec.resolution;
  const p = element.params;
  const color = resolveColor(
    spec.global_palette,
    String(p.color_slot ?? "accent"),
  );
  const intensity = Math.max(0, Math.min(1, Number(p.intensity ?? 0.4)));
  return (
    <svg
      style={{
        position: "absolute",
        inset: 0,
        width: "100%",
        height: "100%",
        opacity: element.opacity * intensity,
      }}
      viewBox={`0 0 ${width} ${height}`}
      preserveAspectRatio="none"
    >
      <filter id={`noise-${spec.composition_id}`}>
        <feTurbulence
          type="fractalNoise"
          baseFrequency={Number(p.scale ?? 1) * 0.03}
          numOctaves="2"
          seed="7"
        />
      </filter>
      <rect
        width="100%"
        height="100%"
        filter={`url(#noise-${spec.composition_id})`}
        fill={hexToRgba(color, 0.25)}
      />
    </svg>
  );
}

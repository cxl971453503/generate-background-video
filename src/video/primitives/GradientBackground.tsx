import { useLoopFrame, loopProgress } from "../lib/loop";
import { resolveColor } from "../lib/palette";
import type { PrimitiveProps } from "../lib/types";

/** 绘制可循环的底层渐变氛围。 */
export function GradientBackground({ element, spec }: PrimitiveProps) {
  const params = element.params;
  const localFrame = useLoopFrame(spec.loop.loop_frames);
  const progress = loopProgress(localFrame, spec.loop.loop_frames);
  const animatedAngle =
    element.motion_pattern === "static"
      ? 0
      : Math.sin(progress * Math.PI * 2) *
        Number(params.drift_amount ?? 0.2) *
        20;
  const angle = Number(params.angle_deg ?? 135) + animatedAngle;
  const slots = Array.isArray(params.color_slots)
    ? (params.color_slots as string[])
    : ["background", "primary"];
  const colors = slots.map((slot) => resolveColor(spec.global_palette, slot));
  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        opacity: element.opacity,
        background: `linear-gradient(${angle}deg, ${colors.join(", ")})`,
      }}
    />
  );
}

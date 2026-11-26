import { Composition } from "remotion";
import { LoopBackground } from "./compositions/LoopBackground";
import { createDefaultVisualSpec } from "../shared/visual-spec";
import type { LoopBackgroundProps } from "./lib/types";
import type { ComponentType } from "react";

const defaultSpec = createDefaultVisualSpec();

/** 注册唯一的参数化循环背景组合，实际渲染通过 inputProps 覆盖规格。 */
export function Root() {
  return (
    <Composition
      id="LoopBackground"
      component={
        LoopBackground as unknown as ComponentType<Record<string, unknown>>
      }
      durationInFrames={defaultSpec.duration_seconds * defaultSpec.fps}
      fps={defaultSpec.fps}
      width={defaultSpec.resolution.width}
      height={defaultSpec.resolution.height}
      defaultProps={{ spec: defaultSpec }}
      calculateMetadata={({ props }) => {
        const { spec, timing } = props as unknown as LoopBackgroundProps;
        return {
          durationInFrames:
            timing?.totalFrames ?? Math.round(spec.duration_seconds * spec.fps),
          fps: timing?.fps ?? spec.fps,
          width: spec.resolution.width,
          height: spec.resolution.height,
        };
      }}
    />
  );
}

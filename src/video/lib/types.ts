export type {
  GlobalPalette,
  VisualElement,
  VisualSpec,
  ElementType,
  MotionPattern,
} from "../../shared/visual-spec";
import type {
  AudioMap,
  VisualSpec,
  VisualElement,
} from "../../shared/visual-spec";

export interface LoopBackgroundProps {
  spec: VisualSpec;
  audiomap?: AudioMap;
  audiomapSummary?: AudioMap["summary_for_llm"];
  assetSources?: Record<string, string>;
  assetDurations?: Record<string, number>;
}
export interface PrimitiveProps {
  element: VisualElement;
  spec: VisualSpec;
  audioBpm?: number;
  audioMap?: AudioMap;
}

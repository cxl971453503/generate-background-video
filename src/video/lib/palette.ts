import type { GlobalPalette } from "../../shared/visual-spec";

/** 从全局调色板读取颜色槽位。 */
export function resolveColor(palette: GlobalPalette, slot: string | undefined) {
  return palette[slot === "primary" || slot === "accent" ? slot : "background"];
}

/** 将十六进制颜色转换为带透明度的 CSS rgba。 */
export function hexToRgba(hex: string, alpha: number) {
  const normalized = hex.replace("#", "");
  const red = Number.parseInt(normalized.slice(0, 2), 16) || 0;
  const green = Number.parseInt(normalized.slice(2, 4), 16) || 0;
  const blue = Number.parseInt(normalized.slice(4, 6), 16) || 0;
  return `rgba(${red}, ${green}, ${blue}, ${Math.max(0, Math.min(1, alpha))})`;
}

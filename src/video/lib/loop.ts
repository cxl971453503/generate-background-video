import { useCurrentFrame } from "remotion";

/** 获取当前循环单元内的局部帧，所有模板动画都基于它计算。 */
export function useLoopFrame(loopFrames: number) {
  const frame = useCurrentFrame();
  return ((frame % loopFrames) + loopFrames) % loopFrames;
}

/** 将局部帧转换为周期相位，避免循环接缝重复停留在同一帧。 */
export function loopProgress(localFrame: number, loopFrames: number) {
  return loopFrames <= 0 ? 0 : localFrame / loopFrames;
}
/** 生成首尾相同的正弦运动值。 */
export function sineLoop(localFrame: number, loopFrames: number, cycles = 1) {
  return Math.sin(loopProgress(localFrame, loopFrames) * Math.PI * 2 * cycles);
}
/** 生成首尾相同的 0 到 1 脉冲值。 */
export function pulseLoop(localFrame: number, loopFrames: number, cycles = 2) {
  return (sineLoop(localFrame, loopFrames, cycles) + 1) / 2;
}
/** 生成首尾相同的角度旋转值。 */
export function rotationLoop(
  localFrame: number,
  loopFrames: number,
  turns = 1,
) {
  return loopProgress(localFrame, loopFrames) * 360 * turns;
}

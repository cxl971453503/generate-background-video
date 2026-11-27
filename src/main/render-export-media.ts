import { getVideoMetadata, RenderInternals } from "@remotion/renderer";
import { stat } from "node:fs/promises";
import type { ExportMedia } from "./render-export";

export async function validateEncodedVideo(
  path: string,
  expected: ExportMedia,
): Promise<ExportMedia> {
  const file = await stat(path);
  if (!file.isFile() || file.size < 1024)
    throw new Error(`导出文件为空或不完整：${path}`);
  const metadata = await getVideoMetadata(path, { logLevel: "error" });
  const duration = metadata.durationInSeconds;
  if (
    metadata.codec !== "h264" ||
    metadata.width !== expected.width ||
    metadata.height !== expected.height ||
    metadata.fps !== expected.fps ||
    duration === null ||
    !Number.isFinite(duration) ||
    Math.abs(duration - expected.durationSeconds) > 1 / expected.fps + 0.001
  ) {
    throw new Error(
      `视频规格校验失败：${path}（${metadata.codec} ${metadata.width}×${metadata.height} ${metadata.fps}fps）`,
    );
  }
  return { ...expected, durationSeconds: duration };
}

/** 多读一次未落凭据的文件，区分编码完成后的中断与截断的 MP4。 */
export async function inspectUnmarkedVideo(
  path: string,
  expected: ExportMedia,
) {
  if ((await stat(path)).size === 0) return null;
  let stdout: string;
  try {
    ({ stdout } = await RenderInternals.callFf({
      bin: "ffmpeg",
      args: [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-i",
        path,
        "-map",
        "0:v:0",
        "-c:v",
        "rawvideo",
        "-threads:v",
        "1",
        "-progress",
        "pipe:1",
        "-nostats",
        "-f",
        "null",
        "-",
      ],
      indent: false,
      logLevel: "error",
      binariesDirectory: null,
      cancelSignal: undefined,
      options: { timeout: 120_000, windowsHide: true },
    }));
  } catch (error) {
    const details = error as { stderr?: string; exitCode?: number };
    if (
      details.exitCode &&
      /moov atom not found|partial file|truncated/i.test(details.stderr ?? "")
    )
      return null;
    throw new Error(`无法完整解码待恢复视频：${path}（${String(error)}）`, {
      cause: error,
    });
  }
  const frames = [...stdout.matchAll(/^frame\s*=\s*(\d+)\s*$/gm)].at(-1);
  if (
    Number(frames?.[1]) !== Math.round(expected.fps * expected.durationSeconds)
  ) {
    throw new Error(`待恢复视频的帧数与作业不一致：${path}`);
  }
  return validateEncodedVideo(path, expected);
}

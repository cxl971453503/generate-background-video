import type { AudioMap } from "../shared/visual-spec";
import type { AudioAnalysisRequest } from "./audio-analysis.worker";

/** Decode in the renderer, then transfer PCM buffers to the analysis worker. */
export async function analyzeAudioInWorker(url: string): Promise<AudioMap> {
  const response = await fetch(url);
  if (!response.ok) throw new Error("音频资源读取失败");
  const bytes = await response.arrayBuffer();
  const context = new AudioContext();
  let buffer: AudioBuffer;
  try {
    buffer = await context.decodeAudioData(bytes);
  } finally {
    await context.close();
  }
  if (
    !Number.isFinite(buffer.duration) ||
    buffer.duration <= 0 ||
    buffer.duration > 600
  )
    throw new Error("当前版本仅支持分析 10 分钟以内的音频");

  const channels = Array.from({ length: buffer.numberOfChannels }, (_, index) =>
    buffer.getChannelData(index).slice(),
  );
  const request: AudioAnalysisRequest = {
    channels,
    sampleRate: buffer.sampleRate,
    duration: buffer.duration,
  };
  const worker = new Worker(
    new URL("./audio-analysis.worker.ts", import.meta.url),
    { type: "module" },
  );
  try {
    return await new Promise<AudioMap>((resolve, reject) => {
      worker.onmessage = ({
        data,
      }: MessageEvent<{ audioMap: AudioMap } | { error: string }>) => {
        if ("error" in data) reject(new Error(data.error));
        else resolve(data.audioMap);
      };
      worker.onerror = () => reject(new Error("无法运行本地音频分析"));
      worker.onmessageerror = () =>
        reject(new Error("无法读取本地音频分析结果"));
      worker.postMessage(
        request,
        channels.map(({ buffer }) => buffer),
      );
    });
  } finally {
    worker.terminate();
  }
}

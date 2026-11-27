import { analyzeAudioBuffer } from "./audio-analysis";

export type AudioAnalysisRequest = {
  channels: Float32Array<ArrayBuffer>[];
  sampleRate: number;
  duration: number;
};

self.onmessage = (event: MessageEvent<AudioAnalysisRequest>) => {
  const { channels, sampleRate, duration } = event.data;
  try {
    const audioMap = analyzeAudioBuffer({
      length: channels[0]!.length,
      numberOfChannels: channels.length,
      sampleRate,
      duration,
      getChannelData: (channel) => channels[channel]!,
    });
    self.postMessage({ audioMap });
  } catch (error) {
    self.postMessage({
      error: error instanceof Error ? error.message : "音频分析失败",
    });
  }
};

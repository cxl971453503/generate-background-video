import { analyzeAudioUrl } from "./audio-analysis";

type Request = { id: number; url: string };

self.onmessage = async (event: MessageEvent<Request>) => {
  const { id, url } = event.data;
  try {
    const audioMap = await analyzeAudioUrl(url);
    self.postMessage({ id, audioMap });
  } catch (error) {
    self.postMessage({
      id,
      error: error instanceof Error ? error.message : "音频分析失败",
    });
  }
};

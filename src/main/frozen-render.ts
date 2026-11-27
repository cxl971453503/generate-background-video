import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { frozenRenderSchema } from "../shared/loop-timing";
import type { FrozenRender, RenderTiming } from "../shared/loop-timing";
import type { AudioMap, VisualSpec } from "../shared/visual-spec";

export async function fingerprintFile(path: string) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

export function fingerprintJson(value: unknown) {
  const json = JSON.stringify(value, (_key, item: unknown) =>
    item && typeof item === "object" && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
        )
      : item,
  );
  return createHash("sha256").update(json).digest("hex");
}

export function freezeRender(
  spec: VisualSpec,
  timing: RenderTiming,
): FrozenRender {
  return { timing, compiledFingerprint: fingerprintJson({ spec, timing }) };
}

export function validateFrozenRender(
  snapshot: unknown,
  spec: VisualSpec,
  map?: AudioMap,
  assetIds?: Record<string, string>,
): FrozenRender {
  const parsed = frozenRenderSchema.safeParse(snapshot);
  if (!parsed.success)
    throw new Error("编译结果缺少有效的循环时间契约，请重新编译并确认");
  const { timing, compiledFingerprint } = parsed.data;
  const { fps, totalFrames, loopFrames, audio, assets } = timing;
  if (
    fps !== spec.fps ||
    totalFrames !== Math.round(spec.duration_seconds * fps) ||
    loopFrames !== spec.loop.loop_frames ||
    totalFrames % loopFrames !== 0 ||
    compiledFingerprint !== fingerprintJson({ spec, timing }) ||
    timing.audioMapFingerprint !== (map ? fingerprintJson(map) : undefined)
  ) {
    throw new Error("循环规格或音乐分析与已确认的编译快照不一致，请重新编译");
  }
  const hasAudio = map?.source === "audio";
  const end = audio.startSeconds + audio.sourceSeconds;
  const hasMappedBeats =
    (timing.version === 1 || map?.beat_status) &&
    map?.beats.some((beat) => beat >= audio.startSeconds && beat < end);
  if (
    Math.abs(audio.sourceSeconds / audio.rate - loopFrames / fps) > 1e-8 ||
    audio.seamFrames > Math.max(1, Math.floor(loopFrames / 4)) ||
    Boolean(timing.audioFileFingerprint) !== hasAudio ||
    (audio.beatSource === "map") !== Boolean(hasMappedBeats) ||
    (timing.version === 2 &&
      (audio.bpm !== (hasMappedBeats ? map?.bpm : null) ||
        audio.beatOffsetSeconds !== (hasMappedBeats ? map?.beats[0] : 0))) ||
    (hasAudio &&
      (end > map.duration_seconds + 1e-8 ||
        (audio.mode !== "source_sync" && audio.mode !== "song_overview"))) ||
    (audio.mode === "source_sync" && audio.rate !== 1) ||
    (audio.mode === "song_overview" &&
      (audio.startSeconds !== 0 ||
        audio.sourceSeconds !== map?.duration_seconds)) ||
    (!hasAudio &&
      (audio.mode !== (map ? "score_reference" : "synthetic") ||
        audio.startSeconds !== 0 ||
        audio.rate !== 1))
  ) {
    throw new Error("音频选段或拍点规则与循环规格不一致，请重新编译");
  }
  const mediaKeys = new Set<string>();
  for (const element of spec.elements) {
    if (element.type !== "image_asset" && element.type !== "video_asset")
      continue;
    const key = String(element.params.asset_key);
    mediaKeys.add(key);
    const asset = Object.hasOwn(assets, key) ? assets[key] : undefined;
    if (
      asset?.kind !== (element.type === "video_asset" ? "video" : "image") ||
      (assetIds && assetIds[key] !== asset.resourceId)
    ) {
      throw new Error(`素材「${key}」与已确认的时间契约不一致`);
    }
    if (asset.kind === "video") {
      const video = asset.timing;
      if (
        loopFrames % video.periodFrames !== 0 ||
        video.overlapSourceFrames * 2 >= video.sourceFrames ||
        (video.overlapSourceFrames === 0 && video.sourceFrames !== 1)
      ) {
        throw new Error(`素材「${key}」的循环或交叠区间无效`);
      }
    }
  }
  if (Object.keys(assets).length !== mediaKeys.size)
    throw new Error("编译快照中的素材绑定不完整");
  return parsed.data;
}

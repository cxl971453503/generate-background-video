import { app, nativeImage } from "electron";
import {
  copyFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve, sep } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { getVideoMetadata } from "@remotion/renderer";
import { z } from "zod";
import {
  DEFAULT_RENDER_DURATION_SECONDS,
  MAX_RENDER_DURATION_SECONDS,
  MIN_RENDER_DURATION_SECONDS,
  areFocusedProfileFieldsReviewed,
  songProfileFingerprint,
  styleConceptSchema,
} from "../shared/domain";
import type {
  AudioImportResult,
  AudioAsset,
  PromptVideoJob,
  RenderJob,
  ResourceAsset,
  ResourceImportResult,
  ScoreAsset,
  ScoreImportResult,
  SongProfile,
  SongTask,
  StyleConcept,
  StyleOption,
  WorkspaceState,
} from "../shared/domain";
import {
  audioMapSchema,
  buildReferenceAudiomap,
  emotionProfileSchema,
  normalizeVisualSpec,
  validateEmotionProfileReferences,
  visualSpecSchema,
} from "../shared/visual-spec";
import type { AudioMap, EmotionProfile } from "../shared/visual-spec";
import type { VisualSpec } from "../shared/visual-spec";
import type { SongVisualContentDrafts } from "../shared/content-planning";
import { scoreRhythmSchema } from "../shared/score-rhythm";
import {
  buildEmotionEvidenceSources,
  songPlanningFingerprintMaterial,
  songVisualContentDraftsSchema,
  validateEmotionEvidenceSources,
  validateEmotionSectionReferences,
  validateVisualPlanMediaPlanning,
  validateVisualPlanAudioReferences,
} from "../shared/content-planning";
import {
  getAssetPreparationContractIssues,
  getAssetPreparationIssues,
  getRenderPlanApprovalIssues,
  getRenderPlanCompilationIssues,
  renderPlanSchema,
  validateRenderPlanAgainstCatalog,
  validateVisualSpecAgainstApprovedPlan,
  visualContentPlanSchema,
  visualSpecCompilationMaterial,
  visualSpecCompilerSnapshotSchema,
} from "../shared/visual-content-plan";
import type {
  RenderPlan,
  VisualContentPlan,
  VisualSpecCompilerSnapshot,
} from "../shared/visual-content-plan";
import { resolveAudioTiming, resolveVideoTiming } from "../shared/loop-timing";
import type { RenderTiming } from "../shared/loop-timing";
import { songProfileSchema } from "../shared/score-recognition";
import {
  fingerprintFile,
  fingerprintJson,
  freezeRender,
  validateFrozenRender,
} from "./frozen-render";
import {
  exportDirectories,
  removePublishedExport,
  statIfPresent,
  syncDirectory,
  syncFile,
  verifyDigest,
  writeAtomicJson,
  type PublishedExport,
} from "./render-export";

/** 返回当前用户的工作区数据目录。 */
const dataDirectory = () => join(app.getPath("userData"), "workspace");
/** 返回工作区 JSON 文件的完整路径。 */
const statePath = () => join(dataDirectory(), "workspace.json");

async function fingerprintSongAudio(task?: SongTask) {
  if (task?.audiomap?.source !== "audio") return undefined;
  const root = resolve(dataDirectory());
  const path = task.audioAsset && resolve(root, task.audioAsset.relativePath);
  if (!path?.startsWith(root + sep))
    throw new Error("已分析的音频文件不存在，请重新导入并分析");
  return fingerprintFile(path);
}

export async function freezeCompiledVisualSpec(
  spec: VisualSpec,
  contentPlan: VisualContentPlan,
  renderPlan: RenderPlan,
  compilationMap?: AudioMap,
  taskId?: string,
) {
  const state = await loadWorkspace();
  const task = taskId
    ? state.tasks.find((item) => item.id === taskId)
    : undefined;
  const map = task?.audiomap;
  const audioMapFingerprint = map ? fingerprintJson(map) : undefined;
  if (
    (compilationMap ? fingerprintJson(compilationMap) : undefined) !==
    audioMapFingerprint
  )
    throw new Error("音乐分析在编译期间发生变化，请重新编译");
  const assets: RenderTiming["assets"] = Object.fromEntries(
    await Promise.all(
      renderPlan.assetPreparations
        .filter(({ status }) => status === "ready")
        .map(async (preparation) => {
          const resource = state.resources.find(
            ({ id, kind }) =>
              id === preparation.resourceId && kind === preparation.kind,
          );
          if (!resource)
            throw new Error(`已确认素材「${preparation.assetKey}」不存在`);
          const path = resolveResourcePath(resource);
          const fingerprint = await fingerprintFile(path);
          const entry = { resourceId: resource.id, fingerprint };
          if (resource.kind === "image")
            return [preparation.assetKey, { ...entry, kind: "image" as const }];
          const metadata = await getVideoMetadata(path, { logLevel: "error" });
          if (
            !metadata.durationInSeconds ||
            !Number.isFinite(metadata.durationInSeconds) ||
            metadata.durationInSeconds < 0.5
          )
            throw new Error(`无法确定已确认视频「${resource.name}」的有效时长`);
          return [
            preparation.assetKey,
            {
              ...entry,
              kind: "video" as const,
              timing: resolveVideoTiming(
                spec.loop.loop_frames,
                spec.fps,
                metadata.durationInSeconds,
              ),
            },
          ];
        }),
    ),
  );
  const sectionIds = contentPlan.elements
    .filter(({ enabled }) => enabled)
    .flatMap((element) => element.motionPlan?.audioResponse?.sectionIds ?? []);
  const snapshot = freezeRender(spec, {
    version: 2,
    fps: spec.fps,
    totalFrames: Math.round(spec.duration_seconds * spec.fps),
    loopFrames: spec.loop.loop_frames,
    audio: resolveAudioTiming(spec, map, sectionIds),
    audioMapFingerprint,
    audioFileFingerprint: await fingerprintSongAudio(task),
    assets,
  });
  return validateFrozenRender(snapshot, spec, map);
}
let mutationTail = Promise.resolve();

/** 串行执行工作区写操作，避免并发读写覆盖同一份 JSON 数据。 */
function serializeMutation<T>(action: () => Promise<T>): Promise<T> {
  const result = mutationTail.then(action, action);
  mutationTail = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}
const maxImageBytes = 25 * 1024 * 1024;
const maxImageDimension = 30000;
const maxImagePixels = 60_000_000;
const maxTaskImageBytes = 100 * 1024 * 1024;
const maxAudioBytes = 50 * 1024 * 1024;
const maxResourceImageBytes = 50 * 1024 * 1024;
const maxResourceVideoBytes = 300 * 1024 * 1024;
const recommendationCandidateSchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    description: z.string().trim().min(8).max(300),
    palette: z
      .array(z.string().regex(/^#[0-9a-fA-F]{6}$/))
      .min(2)
      .max(5),
    intensity: z.number().min(0).max(1.5),
    concept: styleConceptSchema,
    visualSpec: visualSpecSchema,
    emotionProfile: emotionProfileSchema,
    fallbackUsed: z.boolean().optional(),
    fallbackReason: z.string().max(300).optional(),
  })
  .strict();

/** 根据文件签名识别图片格式，不依赖用户提供的文件扩展名。 */
function detectedImageType(
  bytes: Buffer,
): { mimeType: string; extension: string } | null {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
  ) {
    return { mimeType: "image/png", extension: ".png" };
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { mimeType: "image/jpeg", extension: ".jpg" };
  }
  if (
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP"
  ) {
    return { mimeType: "image/webp", extension: ".webp" };
  }
  return null;
}

/** 根据文件扩展名和容器头识别可进入资源库的视频格式。 */
function detectedVideoType(
  bytes: Buffer,
  sourcePath: string,
): { mimeType: string; extension: string } | null {
  const extension = sourcePath.toLowerCase().slice(sourcePath.lastIndexOf("."));
  const hasFtyp =
    bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp";
  if (hasFtyp && extension === ".mp4")
    return { mimeType: "video/mp4", extension: ".mp4" };
  if (hasFtyp && extension === ".mov")
    return { mimeType: "video/quicktime", extension: ".mov" };
  if (
    bytes.length >= 4 &&
    bytes[0] === 0x1a &&
    bytes[1] === 0x45 &&
    bytes[2] === 0xdf &&
    bytes[3] === 0xa3 &&
    extension === ".webm"
  )
    return { mimeType: "video/webm", extension: ".webm" };
  return null;
}

/** 返回资源库目录下的安全文件路径，拒绝任务数据中的路径逃逸。 */
function resolveResourcePath(asset: ResourceAsset): string {
  const root = resolve(dataDirectory());
  const assetPath = resolve(root, asset.relativePath);
  const resourceRoot = resolve(root, "resources");
  if (!assetPath.startsWith(resourceRoot + sep))
    throw new Error("资源文件路径无效");
  return assetPath;
}

/** 将资源字节写入资源库，并返回图片尺寸等可展示的元数据。 */
async function storeResourceBytesUnsafe(input: {
  name: string;
  bytes: Buffer;
  kind: "image" | "video";
  mimeType?: string;
  source: ResourceAsset["source"];
  assetKey?: string;
  prompt?: string;
}): Promise<ResourceAsset> {
  const imageType =
    input.kind === "image" ? detectedImageType(input.bytes) : null;
  const videoType =
    input.kind === "video" ? detectedVideoType(input.bytes, input.name) : null;
  if (input.kind === "image" && !imageType)
    throw new Error("生成结果不是支持的 PNG、JPG 或 WebP 图片");
  if (input.kind === "video" && !videoType)
    throw new Error("视频必须是 MP4、MOV 或 WebM 文件");
  const mediaType = imageType ?? videoType;
  if (!mediaType) throw new Error("资源格式不受支持");
  const maxBytes =
    input.kind === "image" ? maxResourceImageBytes : maxResourceVideoBytes;
  if (input.bytes.length < 1 || input.bytes.length > maxBytes)
    throw new Error(
      input.kind === "image"
        ? "图片资源不能超过 50 MB"
        : "视频资源不能超过 300 MB",
    );
  let width: number | undefined;
  let height: number | undefined;
  if (input.kind === "image") {
    const image = nativeImage.createFromBuffer(input.bytes);
    const size = image.getSize();
    if (image.isEmpty() || size.width < 1 || size.height < 1)
      throw new Error("图片资源无法解码");
    if (
      size.width > maxImageDimension ||
      size.height > maxImageDimension ||
      size.width * size.height > maxImagePixels
    )
      throw new Error("图片资源尺寸过大");
    width = size.width;
    height = size.height;
  }
  const id = randomUUID();
  const extension = mediaType.extension;
  const relativePath = join("resources", id + extension);
  const destination = join(dataDirectory(), relativePath);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, input.bytes, { flag: "wx" });
  let durationSeconds: number | undefined;
  if (input.kind === "video") {
    try {
      const metadata = await getVideoMetadata(destination, {
        logLevel: "error",
      });
      if (
        !Number.isFinite(metadata.width) ||
        !Number.isFinite(metadata.height) ||
        metadata.durationInSeconds === null ||
        !Number.isFinite(metadata.durationInSeconds) ||
        metadata.durationInSeconds < 0.5
      )
        throw new Error("未能读取视频时长或画面尺寸");
      width = metadata.width;
      height = metadata.height;
      durationSeconds = metadata.durationInSeconds ?? undefined;
    } catch (error) {
      await rm(destination, { force: true });
      throw new Error(
        `无法解析视频素材：${error instanceof Error ? error.message : "格式或编码不受支持"}`,
      );
    }
  }
  const promptFingerprint = input.prompt
    ? createHash("sha256")
        .update(input.prompt.trim().toLocaleLowerCase())
        .digest("hex")
    : undefined;
  const name =
    input.source === "generated"
      ? input.name.replace(/\.[^.]+$/, extension)
      : input.name;
  return {
    id,
    name,
    kind: input.kind,
    mimeType: input.mimeType ?? mediaType.mimeType,
    size: input.bytes.length,
    width,
    height,
    durationSeconds,
    relativePath,
    source: input.source,
    assetKey: input.assetKey,
    prompt: input.prompt,
    promptFingerprint,
    tags: [],
    createdAt: new Date().toISOString(),
  };
}

/** 读取并检查真实图片内容、文件大小和解码后的像素规格。 */
async function readValidatedScoreSource(sourcePath: string) {
  const fileStats = await stat(sourcePath);
  if (!fileStats.isFile()) throw new Error("不是普通文件");
  // 先检查文件系统元数据，避免对明显超限的文件分配完整内存并读取内容。
  if (fileStats.size < 1 || fileStats.size > maxImageBytes)
    throw new Error("文件大小需在 1 字节至 25 MB 之间");
  const bytes = await readFile(sourcePath);
  if (bytes.length === 0 || bytes.length > maxImageBytes)
    throw new Error("文件大小需在 1 字节至 25 MB 之间");
  const imageType = detectedImageType(bytes);
  if (!imageType) throw new Error("文件内容不是支持的 PNG、JPG 或 WebP 图片");
  const decodedImage = nativeImage.createFromBuffer(bytes);
  const { width, height } = decodedImage.getSize();
  if (decodedImage.isEmpty() || width < 1 || height < 1)
    throw new Error("图片无法解码");
  if (width > maxImageDimension || height > maxImageDimension)
    throw new Error("图片尺寸不能超过 30000 × 30000 像素");
  if (width * height > maxImagePixels)
    throw new Error("图片像素总数不能超过 6000 万");
  return { bytes, imageType, width, height, name: basename(sourcePath) };
}

/** 将校验通过的简谱图片写入当前歌曲的隔离媒体目录。 */
async function storeValidatedScoreImage(
  taskId: string,
  image: Awaited<ReturnType<typeof readValidatedScoreSource>>,
): Promise<ScoreAsset> {
  const id = randomUUID();
  const relativePath = join(
    "songs",
    taskId,
    "scores",
    id + image.imageType.extension,
  );
  const destination = join(dataDirectory(), relativePath);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, image.bytes, { flag: "wx" });
  return {
    id,
    name: image.name,
    mimeType: image.imageType.mimeType,
    size: image.bytes.length,
    width: image.width,
    height: image.height,
    relativePath,
    addedAt: new Date().toISOString(),
  };
}

/** 确保歌曲图片操作不会与识谱或视频作业并行修改同一任务。 */
function assertScoreTaskEditable(task: SongTask) {
  const hasActiveRender = task.renderJobs.some(
    (job) =>
      job.status === "planning" ||
      job.status === "queued" ||
      job.status === "rendering" ||
      job.status === "validating",
  );
  if (
    task.status === "rendering" ||
    task.status === "recognizing" ||
    hasActiveRender
  ) {
    throw new Error("识谱或视频生成期间不能修改这首歌的简谱");
  }
}

/** 简谱图片变化后，保留资料草稿但要求重新确认并刷新风格。 */
function invalidateScoreDerivedData(task: SongTask) {
  if (task.scoreRhythm) {
    const currentAssetIds = new Set(task.scoreAssets.map(({ id }) => id));
    task.scoreRhythm = {
      ...task.scoreRhythm,
      measures: task.scoreRhythm.measures.map((measure) => ({
        ...measure,
        confirmed: false,
      })),
    };
    if (task.scoreRhythm.measures.some(({ source, events }) =>
      !currentAssetIds.has(source.assetId) ||
      events.some((event) => !currentAssetIds.has(event.source.assetId)),
    )) task.scoreRhythm = undefined;
  }
  task.audiomap = undefined;
  markVisualContentDraftsStale(task);
  markRenderPlanStale(task);
  if (task.profile) {
    task.profileConfirmed = false;
    task.profile = Object.fromEntries(
      Object.entries(task.profile).map(([key, field]) => [
        key,
        { ...field, confirmed: false },
      ]),
    ) as SongProfile;
    task.styleOptions = task.styleOptions.map((style) => ({
      ...style,
      stale: true,
      selected: false,
    }));
    task.status = "review-required";
  } else {
    task.status = task.scoreAssets.length ? "images-added" : "created";
  }
}

/** 音频或简谱输入改变后，使依赖旧音乐资料的视觉方案过期。 */
function invalidateMusicDerivedData(task: SongTask) {
  task.audiomap = undefined;
  markVisualContentDraftsStale(task);
  markRenderPlanStale(task);
  task.styleOptions = task.styleOptions.map((style) => ({
    ...style,
    stale: true,
    selected: false,
  }));
  task.status = task.profileConfirmed
    ? "profile-confirmed"
    : task.profile
      ? "review-required"
      : task.scoreAssets.length || task.audioAsset
        ? "images-added"
        : "created";
}

/** 来源输入变化时保留已生成的规划材料供审阅，同时将其标记为过期。 */
function markVisualContentDraftsStale(task: SongTask) {
  if (!task.visualContentDrafts) return;
  const now = new Date().toISOString();
  task.visualContentDrafts = {
    ...task.visualContentDrafts,
    candidates: {
      ...task.visualContentDrafts.candidates,
      candidates: task.visualContentDrafts.candidates.candidates.map(
        (candidate) => ({
          ...candidate,
          plan: { ...candidate.plan, status: "stale", updatedAt: now },
        }),
      ),
    },
  };
}

function markRenderPlanStale(task: SongTask) {
  if (!task.renderPlan) return;
  task.renderPlan = {
    ...task.renderPlan,
    status: "stale",
    compilerStatus: "stale",
    compiledVisualSpec: undefined,
    compilerSnapshot: undefined,
    updatedAt: new Date().toISOString(),
  };
}

/** 按音频文件签名识别受支持的本地音频格式。 */
function detectAudioMime(
  bytes: Buffer,
  sourcePath: string,
): { mimeType: string; extension: string } | null {
  const extension = sourcePath.toLowerCase().slice(sourcePath.lastIndexOf("."));
  if (
    extension === ".mp3" &&
    (bytes.subarray(0, 3).toString("ascii") === "ID3" ||
      (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0))
  )
    return { mimeType: "audio/mpeg", extension: ".mp3" };
  if (
    extension === ".wav" &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WAVE"
  )
    return { mimeType: "audio/wav", extension: ".wav" };
  if (extension === ".m4a" && bytes.toString("ascii", 4, 8) === "ftyp")
    return { mimeType: "audio/mp4", extension: ".m4a" };
  if (extension === ".flac" && bytes.toString("ascii", 0, 4) === "fLaC")
    return { mimeType: "audio/flac", extension: ".flac" };
  if (extension === ".ogg" && bytes.toString("ascii", 0, 4) === "OggS")
    return { mimeType: "audio/ogg", extension: ".ogg" };
  return null;
}

/** 校验并将唯一音频源保存到歌曲任务的本地工作区。 */
async function importAudioFileUnsafe(
  taskId: string,
  sourcePath: string,
): Promise<AudioImportResult> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  assertScoreTaskEditable(task);
  const fileStats = await stat(sourcePath);
  if (
    !fileStats.isFile() ||
    fileStats.size < 1 ||
    fileStats.size > maxAudioBytes
  )
    return {
      state,
      rejected: "音频文件需为有效普通文件且不超过 50 MB",
      cancelled: false,
    };
  const bytes = await readFile(sourcePath);
  const audioType = detectAudioMime(bytes, sourcePath);
  if (!audioType)
    return {
      state,
      rejected: "仅支持有效的 MP3、WAV、M4A、FLAC 或 OGG 音频",
      cancelled: false,
    };
  const id = randomUUID();
  const relativePath = join("songs", taskId, "audio", id + audioType.extension);
  const destination = join(dataDirectory(), relativePath);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, bytes, { flag: "wx" });
  const previous = task.audioAsset;
  task.audioAsset = {
    id,
    name: basename(sourcePath),
    mimeType: audioType.mimeType,
    size: bytes.length,
    relativePath,
    addedAt: new Date().toISOString(),
  };
  invalidateMusicDerivedData(task);
  task.updatedAt = new Date().toISOString();
  const saved = await saveWorkspace(state);
  if (previous)
    await rm(join(dataDirectory(), previous.relativePath), {
      force: true,
    }).catch(() => undefined);
  return { state: saved, rejected: null, cancelled: false };
}

/** 仅允许访问工作区内记录的简谱文件，防止任务数据中的路径逃逸。 */
function resolveScoreAssetPath(asset: ScoreAsset): string {
  const root = resolve(dataDirectory());
  const assetPath = resolve(root, asset.relativePath);
  if (!assetPath.startsWith(root + sep)) throw new Error("简谱图片路径无效");
  return assetPath;
}

/** 构造首次启动时使用的空歌曲任务工作区。 */
const initialState = (): WorkspaceState => ({
  schemaVersion: 1,
  workspaceId: randomUUID(),
  tasks: [],
  resources: [],
  promptVideoJobs: [],
  selectedTaskId: null,
  updatedAt: new Date().toISOString(),
});

/** 读取版本化工作区；仅在首次启动时创建一个空工作区。 */
async function loadWorkspaceOnce(): Promise<WorkspaceState> {
  await mkdir(dataDirectory(), { recursive: true });
  try {
    const parsed = JSON.parse(
      await readFile(statePath(), "utf8"),
    ) as WorkspaceState;
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.tasks)) {
      throw new Error("工作区数据格式无效");
    }
    if (!Array.isArray(parsed.resources))
      throw new Error("工作区资源数据格式无效");
    if (!Array.isArray(parsed.promptVideoJobs))
      throw new Error("工作区提示词视频作业数据格式无效");
    const resources = parsed.resources;
    const tasks = await Promise.all(
      parsed.tasks.map(async (task) => {
        const restored = {
          ...task,
          ...(task.scoreRhythm
            ? { scoreRhythm: scoreRhythmSchema.parse(task.scoreRhythm) }
            : {}),
          ...(task.visualContentDrafts
            ? {
                visualContentDrafts: songVisualContentDraftsSchema.parse(
                  task.visualContentDrafts,
                ),
              }
            : {}),
          ...(task.renderPlan
            ? { renderPlan: renderPlanSchema.parse(task.renderPlan) }
            : {}),
        };
        if (
          restored.visualContentDrafts &&
          validateVisualPlanMediaPlanning(
            restored.visualContentDrafts.candidates.candidates.map(
              (candidate) => candidate.plan,
            ),
          ).length
        ) {
          markVisualContentDraftsStale(restored);
        }
        if (
          restored.renderPlan &&
          validateRenderPlanAgainstCatalog(restored.renderPlan).length
        )
          markRenderPlanStale(restored);
        if (restored.renderPlan?.compilerStatus === "ready") {
          const selected =
            restored.visualContentDrafts?.candidates.candidates.find(
              (candidate) =>
                candidate.candidateId ===
                  restored.visualContentDrafts?.candidates
                    .selectedCandidateId &&
                candidate.plan.status === "approved",
            )?.plan;
          const duration =
            restored.renderPlan.compilerSnapshot?.durationSeconds;
          const expected =
            selected && duration
              ? createHash("sha256")
                  .update(
                    visualSpecCompilationMaterial(
                      selected,
                      restored.renderPlan,
                      duration,
                    ),
                  )
                  .digest("hex")
              : "";
          const songSourceCurrent =
            selected?.origin !== "song" ||
            Boolean(
              restored.profile &&
              restored.profileConfirmed &&
              restored.audiomap &&
              selected.sourceFingerprint ===
                createHash("sha256")
                  .update(
                    songPlanningFingerprintMaterial(
                      restored.profile,
                      restored.audiomap,
                    ),
                  )
                  .digest("hex"),
            );
          const specIssues =
            selected && restored.renderPlan.compiledVisualSpec && duration
              ? validateVisualSpecAgainstApprovedPlan(
                  restored.renderPlan.compiledVisualSpec,
                  selected,
                  restored.renderPlan,
                  duration,
                  restored.audiomap,
                )
              : ["缺少编译规格或来源快照"];
          let missingAsset = false;
          for (const preparation of restored.renderPlan.assetPreparations.filter(
            (asset) => asset.status === "ready",
          )) {
            const resource = resources.find(
              (item) =>
                item.id === preparation.resourceId &&
                item.kind === preparation.kind,
            );
            if (!resource) {
              missingAsset = true;
              break;
            }
            try {
              await stat(resolveResourcePath(resource));
            } catch {
              missingAsset = true;
              break;
            }
          }
          if (
            !selected ||
            !songSourceCurrent ||
            !restored.renderPlan.compilerSnapshot ||
            !restored.renderPlan.compilerSnapshot.frozenRender ||
            restored.renderPlan.compilerSnapshot.inputFingerprint !==
              expected ||
            specIssues.length ||
            missingAsset
          ) {
            restored.renderPlan = {
              ...restored.renderPlan,
              compilerStatus: "not_ready",
              compiledVisualSpec: undefined,
              compilerSnapshot: undefined,
              updatedAt: new Date().toISOString(),
            };
          }
        }
        return restored;
      }),
    );
    return {
      ...parsed,
      tasks,
      resources,
      promptVideoJobs: parsed.promptVideoJobs,
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    const state = initialState();
    await saveWorkspace(state);
    return state;
  }
}

let initialLoad: Promise<WorkspaceState> | null = null;

/** 共享首次初始化请求，避免多个 IPC 同时启动时竞争创建工作区。 */
export async function loadWorkspace(): Promise<WorkspaceState> {
  if (!initialLoad) initialLoad = loadWorkspaceOnce();
  try {
    return await initialLoad;
  } finally {
    initialLoad = null;
  }
}

/** 以临时文件加原子重命名的方式持久化工作区。 */
export async function saveWorkspace(
  state: WorkspaceState,
): Promise<WorkspaceState> {
  await mkdir(dataDirectory(), { recursive: true });
  const next = { ...state, updatedAt: new Date().toISOString() };
  await writeAtomicJson(statePath(), next);
  return next;
}

/** 新建由唯一 ID 标识的歌曲任务；显示名称可以与其他任务重复。 */
async function createSongTaskUnsafe(title: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const now = new Date().toISOString();
  const task: SongTask = {
    id: randomUUID(),
    title: title.trim() || "未命名歌曲",
    status: "created",
    scoreAssets: [],
    profile: null,
    profileConfirmed: false,
    styleOptions: [],
    renderJobs: [],
    renderDurationSeconds: DEFAULT_RENDER_DURATION_SECONDS,
    createdAt: now,
    updatedAt: now,
  };
  state.tasks.unshift(task);
  state.selectedTaskId = task.id;
  return saveWorkspace(state);
}

/** 更新指定歌曲任务的显示名称。 */
async function renameSongTaskUnsafe(
  taskId: string,
  title: string,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  task.title = title.trim() || "未命名歌曲";
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 切换当前歌曲任务；传入 null 时清除选中项。 */
async function selectSongTaskUnsafe(
  taskId: string | null,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  if (taskId && !state.tasks.some((task) => task.id === taskId))
    throw new Error("找不到这首歌的任务");
  state.selectedTaskId = taskId;
  return saveWorkspace(state);
}

/** 删除歌曲任务；可选清理其简谱图片和位于应用视频目录内的导出文件。 */
async function deleteSongTaskUnsafe(
  taskId: string,
  deleteMedia: boolean,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (
    task?.status === "recognizing" ||
    task?.renderJobs.some(
      (job) =>
        job.status === "planning" ||
        job.status === "queued" ||
        job.status === "rendering" ||
        job.status === "validating",
    )
  ) {
    throw new Error("这首歌还有识谱或视频作业正在运行，请等待结束后再删除");
  }
  if (deleteMedia && task) {
    const mediaRoot = resolve(dataDirectory());
    for (const asset of task.scoreAssets) {
      const imagePath = resolve(mediaRoot, asset.relativePath);
      if (imagePath.startsWith(mediaRoot + sep))
        await rm(imagePath, { force: true });
    }
    if (task.audioAsset) {
      const audioPath = resolve(mediaRoot, task.audioAsset.relativePath);
      if (audioPath.startsWith(mediaRoot + sep))
        await rm(audioPath, { force: true });
    }
    const exportRoot = resolve(app.getPath("videos"), "Loop Studio");
    for (const job of task.renderJobs) {
      if (!job.outputPath || !job.exportParent) continue;
      const outputPath = resolve(job.outputPath);
      const { published } = exportDirectories(
        resolve(exportRoot, job.exportParent),
        job.id,
      );
      if (
        published.startsWith(exportRoot + sep) &&
        dirname(outputPath) === published
      )
        await removePublishedExport(outputPath);
    }
  }
  state.tasks = state.tasks.filter((task) => task.id !== taskId);
  if (state.selectedTaskId === taskId)
    state.selectedTaskId = state.tasks[0]?.id ?? null;
  return saveWorkspace(state);
}

/** 验证图片格式、大小、像素数并复制到指定歌曲任务的本地目录。 */
async function importScoreImagesUnsafe(
  taskId: string,
  sourcePaths: string[],
  replaceAssetId?: string,
): Promise<ScoreImportResult> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  assertScoreTaskEditable(task);
  const replaceIndex = replaceAssetId
    ? task.scoreAssets.findIndex((asset) => asset.id === replaceAssetId)
    : -1;
  if (replaceAssetId && replaceIndex < 0)
    throw new Error("找不到要替换的简谱图片");
  if (replaceAssetId && sourcePaths.length !== 1)
    throw new Error("替换操作只能选择一张简谱图片");

  const importRestriction =
    !replaceAssetId && task.scoreAssets.length > 0
      ? "当前歌曲任务已有简谱图片，请使用图片上的“替换”操作。"
      : !replaceAssetId && sourcePaths.length > 1
        ? "每个歌曲任务只能上传一张简谱图片，请只选择一个文件。"
        : null;
  if (importRestriction) {
    return {
      state,
      rejected: sourcePaths.map((sourcePath) => ({
        name: basename(sourcePath),
        reason: importRestriction,
      })),
      cancelled: false,
    };
  }

  const rejected: ScoreImportResult["rejected"] = [];
  const oldAsset = replaceIndex >= 0 ? task.scoreAssets[replaceIndex] : null;
  let importedBytes =
    task.scoreAssets.reduce((sum, asset) => sum + asset.size, 0) -
    (oldAsset?.size ?? 0);
  const allowedPaths = sourcePaths.slice(0, 1);
  let importedCount = 0;
  for (const sourcePath of allowedPaths) {
    const name = basename(sourcePath);
    try {
      const validated = await readValidatedScoreSource(sourcePath);
      if (importedBytes + validated.bytes.length > maxTaskImageBytes)
        throw new Error("单首歌曲的简谱图片总大小不能超过 100 MB");
      const asset = await storeValidatedScoreImage(taskId, validated);
      if (replaceIndex >= 0) task.scoreAssets[replaceIndex] = asset;
      else task.scoreAssets.push(asset);
      importedBytes += asset.size;
      importedCount++;
    } catch (error) {
      rejected.push({
        name,
        reason: error instanceof Error ? error.message : "导入失败",
      });
    }
  }
  const overLimit = sourcePaths
    .slice(allowedPaths.length)
    .map((sourcePath) => ({
      name: basename(sourcePath),
      reason: "每个歌曲任务只能上传一张简谱图片",
    }));
  rejected.push(...overLimit);

  if (importedCount > 0) {
    invalidateScoreDerivedData(task);
  }
  task.updatedAt = new Date().toISOString();
  const saved = await saveWorkspace(state);
  if (oldAsset && importedCount > 0)
    await rm(resolveScoreAssetPath(oldAsset), { force: true }).catch(
      () => undefined,
    );
  return { state: saved, rejected, cancelled: false };
}

/** 删除一张简谱图片并使依赖原图的歌曲资料重新进入审核。 */
async function removeScoreAssetUnsafe(
  taskId: string,
  assetId: string,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  assertScoreTaskEditable(task);
  const index = task.scoreAssets.findIndex((asset) => asset.id === assetId);
  if (index < 0) throw new Error("找不到要删除的简谱图片");
  const [removed] = task.scoreAssets.splice(index, 1);
  invalidateScoreDerivedData(task);
  task.updatedAt = new Date().toISOString();
  const saved = await saveWorkspace(state);
  await rm(resolveScoreAssetPath(removed), { force: true }).catch(
    () => undefined,
  );
  return saved;
}

/** 从本地工作区删除音频源并将旧音乐骨架和风格方案过期。 */
async function removeAudioAssetUnsafe(taskId: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task?.audioAsset) throw new Error("找不到这首歌的音频文件");
  assertScoreTaskEditable(task);
  const oldAsset = task.audioAsset;
  task.audioAsset = undefined;
  invalidateMusicDerivedData(task);
  task.updatedAt = new Date().toISOString();
  const saved = await saveWorkspace(state);
  await rm(join(dataDirectory(), oldAsset.relativePath), { force: true }).catch(
    () => undefined,
  );
  return saved;
}

/** 从任务媒体目录读取并校验一张简谱图片，供预览或识谱请求使用。 */
export async function loadScoreImage(
  taskId: string,
  assetId: string,
): Promise<{ mimeType: string; base64: string }> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const asset = task?.scoreAssets.find((item) => item.id === assetId);
  if (!asset) throw new Error("找不到这张简谱图片");

  const root = resolve(dataDirectory());
  const imagePath = resolve(root, asset.relativePath);
  if (!imagePath.startsWith(root + sep)) throw new Error("图片路径无效");
  const bytes = await readFile(imagePath);
  const imageType = detectedImageType(bytes);
  if (!imageType || imageType.mimeType !== asset.mimeType)
    throw new Error("图片文件校验失败");
  return { mimeType: asset.mimeType, base64: bytes.toString("base64") };
}

/** 返回歌曲任务内音频的校验后路径，仅供主进程本地资源服务使用。 */
export async function getAudioFilePath(
  taskId: string,
  audioAssetId: string,
): Promise<{ path: string; mimeType: string }> {
  const state = await loadWorkspace();
  const asset = state.tasks.find((item) => item.id === taskId)?.audioAsset;
  if (!asset || asset.id !== audioAssetId)
    throw new Error("找不到这首歌的音频文件");
  const root = resolve(dataDirectory());
  const audioPath = resolve(root, asset.relativePath);
  if (!audioPath.startsWith(root + sep)) throw new Error("音频文件路径无效");
  const fileStats = await stat(audioPath);
  if (!fileStats.isFile() || fileStats.size !== asset.size)
    throw new Error("音频文件校验失败");
  const header = await open(audioPath, "r");
  const bytes = Buffer.alloc(Math.min(fileStats.size, 4096));
  await header.read(bytes, 0, bytes.length, 0).finally(() => header.close());
  const detected = detectAudioMime(bytes, audioPath);
  if (!detected || detected.mimeType !== asset.mimeType)
    throw new Error("音频文件校验失败");
  return { path: audioPath, mimeType: asset.mimeType };
}

/** 保存本机提取的音乐骨架，并使依赖旧骨架的视觉方案过期。 */
async function saveAudioMapUnsafe(
  taskId: string,
  input: unknown,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  assertScoreTaskEditable(task);
  const audiomap = audioMapSchema.parse(input) as AudioMap;
  if (audiomap.source === "audio" && !task.audioAsset)
    throw new Error("音频分析结果没有关联本地音频文件");
  if (audiomap.source === "score-reference" && task.audioAsset)
    throw new Error("已有音频时必须使用音频优先分析结果");
  task.audiomap = audiomap;
  markVisualContentDraftsStale(task);
  markRenderPlanStale(task);
  task.styleOptions = task.styleOptions.map((style) => ({
    ...style,
    stale: true,
    selected: false,
  }));
  if (task.profileConfirmed) task.status = "profile-confirmed";
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 仅当输入仍一致时，持久化通过校验的规划结果及其提示词、Schema 快照。 */
async function saveSongVisualContentDraftsUnsafe(
  taskId: string,
  expectedProfileFingerprint: string,
  audiomapInput: unknown,
  draftsInput: unknown,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (
    !task?.profile ||
    !task.profileConfirmed ||
    !areFocusedProfileFieldsReviewed(task.profile)
  )
    throw new Error("请先确认歌曲资料");
  if (songProfileFingerprint(task.profile) !== expectedProfileFingerprint)
    throw new Error("歌曲资料在内容规划期间变化，请重新确认并生成");
  const audiomap = audioMapSchema.parse(audiomapInput) as AudioMap;
  if (
    task.audioAsset &&
    (!task.audiomap ||
      task.audiomap.source !== "audio" ||
      JSON.stringify(task.audiomap) !== JSON.stringify(audiomap))
  ) {
    throw new Error("本地音频分析在内容规划期间变化，请重新生成");
  }
  if (
    !task.audioAsset &&
    JSON.stringify(buildReferenceAudiomap(task.profile, task.scoreRhythm)) !==
      JSON.stringify(audiomap)
  )
    throw new Error("音乐骨架在内容规划期间变化，请重新生成");
  const drafts = songVisualContentDraftsSchema.parse(
    draftsInput,
  ) as SongVisualContentDrafts;
  if (drafts.candidates.audiomapSource !== audiomap.source)
    throw new Error("内容候选声明的音乐来源与当前 audiomap 不一致");
  const expectedSourceFingerprint = createHash("sha256")
    .update(songPlanningFingerprintMaterial(task.profile, audiomap))
    .digest("hex");
  if (drafts.promptSnapshot.sourceFingerprint !== expectedSourceFingerprint)
    throw new Error("内容计划来源指纹与当前歌曲资料不一致");
  const evidenceSources = buildEmotionEvidenceSources(task.profile, audiomap);
  const evidenceIssues = validateEmotionEvidenceSources(
    drafts.emotionProfile,
    evidenceSources,
  );
  const sectionIssues = validateEmotionSectionReferences(
    drafts.emotionProfile,
    audiomap,
  );
  const visualSectionIssues = validateVisualPlanAudioReferences(
    drafts.candidates,
    audiomap,
  );
  const mediaPlanningIssues = validateVisualPlanMediaPlanning(
    drafts.candidates.candidates.map((candidate) => candidate.plan),
  );
  const issues = [
    ...evidenceIssues,
    ...sectionIssues,
    ...visualSectionIssues,
    ...mediaPlanningIssues,
  ];
  if (issues.length)
    throw new Error(`内容计划引用校验失败：${issues.join("；")}`);
  task.audiomap = audiomap;
  task.styleOptions = task.styleOptions.map((style) => ({
    ...style,
    stale: true,
    selected: false,
  }));
  markRenderPlanStale(task);
  task.visualContentDrafts = drafts;
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 仅当原始歌曲输入仍有效时，保存用户编辑、选中结果和确认状态。 */
async function updateSongVisualContentDraftsUnsafe(
  taskId: string,
  draftsInput: unknown,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (
    !task?.profile ||
    !task.profileConfirmed ||
    !areFocusedProfileFieldsReviewed(task.profile)
  )
    throw new Error("请先确认歌曲资料");
  if (task.status === "rendering")
    throw new Error("视频生成期间不能修改内容计划");
  if (!task.audiomap) throw new Error("歌曲音乐骨架已失效，请重新生成内容计划");
  const drafts = songVisualContentDraftsSchema.parse(
    draftsInput,
  ) as SongVisualContentDrafts;
  if (
    drafts.candidates.candidates.some(
      (candidate) => candidate.plan.status === "stale",
    )
  )
    throw new Error("内容计划已过期，请重新生成后再编辑");
  const expectedSourceFingerprint = createHash("sha256")
    .update(songPlanningFingerprintMaterial(task.profile, task.audiomap))
    .digest("hex");
  if (drafts.promptSnapshot.sourceFingerprint !== expectedSourceFingerprint)
    throw new Error("内容计划来源已变化，请重新生成");
  if (drafts.candidates.audiomapSource !== task.audiomap.source)
    throw new Error("内容计划使用的音乐来源已变化，请重新生成");
  const evidenceSources = buildEmotionEvidenceSources(
    task.profile,
    task.audiomap,
  );
  const issues = [
    ...validateEmotionEvidenceSources(drafts.emotionProfile, evidenceSources),
    ...validateEmotionSectionReferences(drafts.emotionProfile, task.audiomap),
    ...validateVisualPlanAudioReferences(drafts.candidates, task.audiomap),
    ...validateVisualPlanMediaPlanning(
      drafts.candidates.candidates.map((candidate) => candidate.plan),
    ),
  ];
  if (issues.length)
    throw new Error(`内容计划引用校验失败：${issues.join("；")}`);
  task.styleOptions = task.styleOptions.map((style) => ({
    ...style,
    stale: true,
    selected: false,
  }));
  markRenderPlanStale(task);
  task.visualContentDrafts = drafts;
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 仅为当前已确认的视觉计划保存元素路线草案或审批结果。 */
async function updateSongRenderPlanUnsafe(
  taskId: string,
  renderPlanInput: unknown,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  if (task.status === "rendering")
    throw new Error("视频生成期间不能修改技术路线");
  const drafts = task.visualContentDrafts;
  const selectedPlan = drafts?.candidates.candidates.find(
    (candidate) =>
      candidate.candidateId === drafts.candidates.selectedCandidateId &&
      candidate.plan.status === "approved",
  )?.plan;
  if (
    !selectedPlan ||
    !task.profile ||
    !task.profileConfirmed ||
    !task.audiomap
  )
    throw new Error("请先选择并确认内容方案");
  if (
    selectedPlan.sourceFingerprint !==
    createHash("sha256")
      .update(songPlanningFingerprintMaterial(task.profile, task.audiomap))
      .digest("hex")
  ) {
    throw new Error("已确认内容方案的来源已变化，请重新规划并确认");
  }
  const renderPlan = renderPlanSchema.parse(renderPlanInput) as RenderPlan;
  if (renderPlan.compilerStatus !== "not_ready")
    throw new Error("规格编译状态只能由后续 VisualSpec 编译器设置");
  if (renderPlan.compiledVisualSpec || renderPlan.compilerSnapshot)
    throw new Error("路线编辑不能直接写入规格编译结果");
  if (
    renderPlan.visualContentPlanId !== selectedPlan.id ||
    renderPlan.sourceFingerprint !== selectedPlan.sourceFingerprint
  )
    throw new Error("技术路线与当前确认的内容方案不匹配");
  if (renderPlan.status === "stale")
    throw new Error("技术路线已过期，请重新规划");
  const enabledElementIds = new Set(
    selectedPlan.elements
      .filter((element) => element.enabled)
      .map((element) => element.elementId),
  );
  const routeElementIds = new Set(
    renderPlan.elementRoutes.map((route) => route.elementId),
  );
  if (
    enabledElementIds.size !== routeElementIds.size ||
    [...enabledElementIds].some((id) => !routeElementIds.has(id))
  ) {
    throw new Error("每个启用元素必须且只能配置一条实现路线");
  }
  const routeIssues = validateRenderPlanAgainstCatalog(renderPlan);
  if (routeIssues.length)
    throw new Error(`技术路线与当前能力目录不一致：${routeIssues.join("；")}`);
  if (renderPlan.status === "approved") {
    const issues = getRenderPlanApprovalIssues(selectedPlan, renderPlan);
    if (issues.length)
      throw new Error(`技术路线尚不能批准：${issues.join("；")}`);
  }
  const assetContractIssues = getAssetPreparationContractIssues(
    selectedPlan,
    renderPlan,
  );
  if (assetContractIssues.length)
    throw new Error(
      `素材计划与已确认内容不匹配：${assetContractIssues.join("；")}`,
    );
  for (const preparation of renderPlan.assetPreparations) {
    if (preparation.status !== "ready") continue;
    const resource = state.resources.find(
      (item) => item.id === preparation.resourceId,
    );
    if (
      !resource ||
      resource.kind !== preparation.kind ||
      (preparation.source && resource.source !== preparation.source)
    )
      throw new Error(
        `元素「${preparation.elementId}」绑定的素材不存在或类型不匹配`,
      );
    try {
      await stat(resolveResourcePath(resource));
    } catch {
      throw new Error(`元素「${preparation.elementId}」绑定的素材文件已丢失`);
    }
  }
  task.renderPlan = renderPlan;
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 仅在内容、路线、素材、输出时长仍与编译快照一致时保存 VisualSpec。 */
async function saveSongVisualSpecCompilationUnsafe(
  taskId: string,
  inputFingerprint: string,
  durationSeconds: number,
  visualSpecInput: unknown,
  snapshotInput: unknown,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  if (task.status === "rendering")
    throw new Error("视频生成期间不能保存规格编译结果");
  const contentPlan = task.visualContentDrafts?.candidates.candidates.find(
    (candidate) =>
      candidate.candidateId ===
        task.visualContentDrafts?.candidates.selectedCandidateId &&
      candidate.plan.status === "approved",
  )?.plan;
  const renderPlan = task.renderPlan;
  if (
    !contentPlan ||
    !renderPlan ||
    renderPlan.status !== "approved" ||
    !["not_ready", "ready"].includes(renderPlan.compilerStatus)
  )
    throw new Error("当前内容或技术路线已变化，不能保存编译结果");
  if (
    !task.profile ||
    !task.profileConfirmed ||
    !task.audiomap ||
    contentPlan.sourceFingerprint !==
      createHash("sha256")
        .update(songPlanningFingerprintMaterial(task.profile, task.audiomap))
        .digest("hex")
  )
    throw new Error("歌曲资料或音频骨架已变化，请重新规划后再保存");
  const blockers = [
    ...getRenderPlanApprovalIssues(contentPlan, renderPlan),
    ...getAssetPreparationIssues(contentPlan, renderPlan),
  ];
  if (blockers.length)
    throw new Error(`规格编译前置校验失败：${blockers.join("；")}`);
  if (
    !Number.isInteger(durationSeconds) ||
    durationSeconds < MIN_RENDER_DURATION_SECONDS ||
    durationSeconds > MAX_RENDER_DURATION_SECONDS
  )
    throw new Error("规格编译时长无效");
  const material = visualSpecCompilationMaterial(
    contentPlan,
    renderPlan,
    durationSeconds,
  );
  const currentFingerprint = createHash("sha256")
    .update(material)
    .digest("hex");
  if (inputFingerprint !== currentFingerprint)
    throw new Error(
      "规格编译期间内容、路线、素材或输出参数发生变化，请重新编译",
    );
  if (
    !snapshotInput ||
    typeof snapshotInput !== "object" ||
    Array.isArray(snapshotInput)
  )
    throw new Error("VisualSpec 编译来源快照无效");
  const snapshot = visualSpecCompilerSnapshotSchema.parse({
    ...(snapshotInput as Record<string, unknown>),
    inputFingerprint: currentFingerprint,
    durationSeconds,
  }) as VisualSpecCompilerSnapshot;
  const visualSpec = visualSpecSchema.parse(visualSpecInput) as VisualSpec;
  const specIssues = validateVisualSpecAgainstApprovedPlan(
    visualSpec,
    contentPlan,
    renderPlan,
    durationSeconds,
    task.audiomap,
  );
  if (specIssues.length)
    throw new Error(`VisualSpec 未通过审批路线校验：${specIssues.join("；")}`);
  validateFrozenRender(snapshot.frozenRender, visualSpec, task.audiomap);
  for (const preparation of renderPlan.assetPreparations.filter(
    (item) => item.status === "ready",
  )) {
    const resource = state.resources.find(
      (item) =>
        item.id === preparation.resourceId && item.kind === preparation.kind,
    );
    if (!resource)
      throw new Error(
        `元素「${preparation.elementId}」素材已不存在，请重新准备`,
      );
    try {
      await stat(resolveResourcePath(resource));
    } catch {
      throw new Error(
        `元素「${preparation.elementId}」素材文件已丢失，请重新准备`,
      );
    }
  }
  const nextRenderPlan = renderPlanSchema.parse({
    ...renderPlan,
    compilerStatus: "ready",
    compiledVisualSpec: visualSpec,
    compilerSnapshot: snapshot,
    updatedAt: new Date().toISOString(),
  }) as RenderPlan;
  task.renderPlan = nextRenderPlan;
  task.renderDurationSeconds = durationSeconds;
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 在歌曲计划发送外部编译服务前，复核来源、批准状态、素材绑定和输出参数。 */
export async function validateSongVisualSpecCompilationInput(
  taskId: string,
  contentPlanInput: unknown,
  renderPlanInput: unknown,
  durationSeconds: number,
): Promise<string> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (
    !task?.profile ||
    !task.profileConfirmed ||
    !task.audiomap ||
    !task.visualContentDrafts
  )
    throw new Error("歌曲规划资料已变化，请重新确认后再编译");
  const selected = task.visualContentDrafts.candidates.candidates.find(
    (candidate) =>
      candidate.candidateId ===
        task.visualContentDrafts?.candidates.selectedCandidateId &&
      candidate.plan.status === "approved",
  )?.plan;
  const contentPlan = visualContentPlanSchema.parse(
    contentPlanInput,
  ) as VisualContentPlan;
  const renderPlan = renderPlanSchema.parse(renderPlanInput) as RenderPlan;
  if (
    !selected ||
    JSON.stringify(selected) !== JSON.stringify(contentPlan) ||
    !task.renderPlan ||
    JSON.stringify(task.renderPlan) !== JSON.stringify(renderPlan)
  )
    throw new Error("歌曲任务中的内容或技术路线已变化，请重新审阅");
  const sourceFingerprint = createHash("sha256")
    .update(songPlanningFingerprintMaterial(task.profile, task.audiomap))
    .digest("hex");
  if (contentPlan.sourceFingerprint !== sourceFingerprint)
    throw new Error("歌曲资料或音频骨架已变化，请重新规划内容");
  if (
    renderPlan.status !== "approved" ||
    !["not_ready", "ready"].includes(renderPlan.compilerStatus)
  )
    throw new Error("技术路线未批准或已过期，请先重新审核技术路线");
  if (
    !Number.isInteger(durationSeconds) ||
    durationSeconds < MIN_RENDER_DURATION_SECONDS ||
    durationSeconds > MAX_RENDER_DURATION_SECONDS
  )
    throw new Error("规格编译时长无效");
  const issues = [
    ...getRenderPlanApprovalIssues(contentPlan, renderPlan),
    ...getAssetPreparationIssues(contentPlan, renderPlan),
  ];
  if (issues.length)
    throw new Error(`规格编译前置校验失败：${issues.join("；")}`);
  for (const preparation of renderPlan.assetPreparations.filter(
    (item) => item.status === "ready",
  )) {
    const resource = state.resources.find(
      (item) =>
        item.id === preparation.resourceId && item.kind === preparation.kind,
    );
    if (!resource)
      throw new Error(
        `元素「${preparation.elementId}」素材已不存在，请重新准备`,
      );
    try {
      await stat(resolveResourcePath(resource));
    } catch {
      throw new Error(
        `元素「${preparation.elementId}」素材文件已丢失，请重新准备`,
      );
    }
  }
  return createHash("sha256")
    .update(
      visualSpecCompilationMaterial(contentPlan, renderPlan, durationSeconds),
    )
    .digest("hex");
}

/** 导入图片或视频到全局资源库，并保留资源文件与工作区记录的一致性。 */
async function importResourcesUnsafe(
  sourcePaths: string[],
): Promise<ResourceImportResult> {
  const state = await loadWorkspace();
  const rejected: ResourceImportResult["rejected"] = [];
  let changed = false;
  for (const sourcePath of sourcePaths) {
    const name = basename(sourcePath);
    try {
      const fileStats = await stat(sourcePath);
      if (!fileStats.isFile()) throw new Error("不是普通文件");
      if (fileStats.size < 1 || fileStats.size > maxResourceVideoBytes)
        throw new Error("资源文件不能超过 300 MB");
      const bytes = await readFile(sourcePath);
      const imageType = detectedImageType(bytes);
      const videoType = detectedVideoType(bytes, sourcePath);
      if (!imageType && !videoType)
        throw new Error("仅支持 PNG、JPG、WebP、MP4、MOV 或 WebM");
      const kind = imageType ? "image" : "video";
      const resource = await storeResourceBytesUnsafe({
        name,
        bytes,
        kind,
        source: "imported",
        assetKey:
          name
            .replace(/\.[^.]+$/, "")
            .replace(/[^a-zA-Z0-9_-]+/g, "_")
            .slice(0, 80) || undefined,
      });
      state.resources.push(resource);
      changed = true;
    } catch (error) {
      rejected.push({
        name,
        reason: error instanceof Error ? error.message : "资源导入失败",
      });
    }
  }
  const saved = changed ? await saveWorkspace(state) : state;
  return { state: saved, rejected, cancelled: false };
}

/** 读取资源库中的图片或视频，供预览和 Remotion 模板使用。 */
export async function loadResourceData(
  resourceId: string,
): Promise<{ mimeType: string; base64: string }> {
  const state = await loadWorkspace();
  const resource = state.resources.find((item) => item.id === resourceId);
  if (!resource) throw new Error("找不到资源库文件");
  const bytes = await readFile(resolveResourcePath(resource));
  return { mimeType: resource.mimeType, base64: bytes.toString("base64") };
}

/** 返回资源库文件的校验后路径，仅供主进程的本地资源服务读取。 */
export async function getResourceFilePath(
  resourceId: string,
): Promise<{ path: string; mimeType: string }> {
  const state = await loadWorkspace();
  const resource = state.resources.find((item) => item.id === resourceId);
  if (!resource)
    throw Object.assign(new Error("找不到资源库文件"), { code: "ENOENT" });
  const path = resolveResourcePath(resource);
  await stat(path);
  return { path, mimeType: resource.mimeType };
}

/** 按素材键查找可复用的资源，优先返回文件仍存在的记录。 */
export async function findResourceByAssetKey(
  assetKey: string,
  kind: ResourceAsset["kind"],
): Promise<ResourceAsset | null> {
  const state = await loadWorkspace();
  const resource = [...state.resources]
    .reverse()
    .find((item) => item.assetKey === assetKey && item.kind === kind);
  if (!resource) return null;
  try {
    await stat(resolveResourcePath(resource));
    return resource;
  } catch {
    return null;
  }
}

/** 按冻结的资源库 ID 读取渲染素材，拒绝资源类型变化或文件丢失。 */
export async function getPinnedResource(
  resourceId: string,
  kind: ResourceAsset["kind"],
): Promise<ResourceAsset> {
  const state = await loadWorkspace();
  const resource = state.resources.find(
    (item) => item.id === resourceId && item.kind === kind,
  );
  if (!resource) throw new Error("已确认渲染素材不存在或类型已变化");
  try {
    await stat(resolveResourcePath(resource));
  } catch {
    throw new Error(`已确认渲染素材「${resource.name}」的本地文件已丢失`);
  }
  return resource;
}

/** 按模型给出的语义关键词匹配本地资源名称、标签和图片生成描述。 */
export async function findResourceBySearchTerms(
  searchTerms: string[],
  kind: ResourceAsset["kind"],
): Promise<ResourceAsset | null> {
  const state = await loadWorkspace();
  const terms = searchTerms
    .map((term) => term.trim().toLocaleLowerCase())
    .filter(Boolean);
  const matches = state.resources
    .filter((item) => item.kind === kind)
    .map((item) => {
      const haystack = [item.name, ...item.tags, item.prompt ?? ""]
        .join(" ")
        .toLocaleLowerCase();
      return {
        item,
        score: terms.filter((term) => haystack.includes(term)).length,
      };
    })
    .filter((entry) => entry.score > 0)
    .sort((left, right) => right.score - left.score);
  for (const entry of matches) {
    try {
      await stat(resolveResourcePath(entry.item));
      return entry.item;
    } catch {
      /* 跳过已丢失的资源文件。 */
    }
  }
  return null;
}

/** 将模型生成的图片加入资源库；同一素材键已有文件时直接复用。 */
async function saveGeneratedImageUnsafe(
  name: string,
  bytes: Buffer,
  assetKey: string,
  prompt: string,
): Promise<ResourceAsset> {
  const state = await loadWorkspace();
  const existing = [...state.resources]
    .reverse()
    .find((item) => item.assetKey === assetKey && item.kind === "image");
  if (existing) {
    try {
      await stat(resolveResourcePath(existing));
      return existing;
    } catch {
      /* 文件丢失时重新生成并补回资源库。 */
    }
  }
  const resource = await storeResourceBytesUnsafe({
    name,
    bytes,
    kind: "image",
    source: "generated",
    assetKey,
    prompt,
  });
  state.resources.push(resource);
  await saveWorkspace(state);
  return resource;
}

/** 将成功导出的视频复制到资源库，供用户集中查看和后续复用。 */
async function prepareRenderedResource(
  result: PublishedExport,
): Promise<ResourceAsset> {
  const relativePath = join(
    "resources",
    "rendered",
    result.resourceId + ".mp4",
  );
  const destination = join(dataDirectory(), relativePath);
  await mkdir(dirname(destination), { recursive: true });
  if (!(await statIfPresent(destination))) {
    const temporary = destination + ".part";
    const partial = await statIfPresent(temporary);
    if (partial && !partial.isFile())
      throw new Error(`资源库临时文件类型无效：${temporary}`);
    await copyFile(result.outputPath, temporary);
    await syncFile(temporary);
    await verifyDigest(temporary, result.video);
    await rename(temporary, destination);
    await syncDirectory(dirname(destination));
  } else {
    await verifyDigest(destination, result.video);
  }
  return {
    id: result.resourceId,
    sourceJobId: result.jobId,
    sha256: result.video.sha256,
    name: result.resourceName,
    kind: "video",
    mimeType: "video/mp4",
    size: result.video.size,
    width: result.media.width,
    height: result.media.height,
    durationSeconds: result.media.durationSeconds,
    relativePath,
    source: "rendered",
    assetKey: `rendered_${result.jobId}`,
    prompt: result.prompt,
    tags: result.tags.filter(Boolean).slice(0, 12),
    createdAt: new Date().toISOString(),
  };
}

/** 一次工作区提交同时关联同一个资源 ID 和完成终态。 */
export const commitRenderedExport = (result: PublishedExport) =>
  serializeMutation(async () => {
    const state = structuredClone(await loadWorkspace());
    const task = result.taskId
      ? state.tasks.find((item) => item.id === result.taskId)
      : undefined;
    const job = result.taskId
      ? task?.renderJobs.find((item) => item.id === result.jobId)
      : state.promptVideoJobs.find((item) => item.id === result.jobId);
    if (!job || job.status === "failed" || job.status === "cancelled")
      throw new Error(`无法关联已终止或不存在的作业：${result.jobId}`);
    const libraryStatus =
      result.video.size > maxResourceVideoBytes
        ? "skipped_size_limit"
        : "saved";
    const matches = state.resources.filter(
      (item) =>
        item.sourceJobId === result.jobId || item.id === result.resourceId,
    );
    if (matches.length > 1)
      throw new Error(`作业存在多条资源记录：${result.jobId}`);
    let [resource] = matches;
    if (resource) {
      if (
        libraryStatus !== "saved" ||
        resource.source !== "rendered" ||
        resource.kind !== "video" ||
        resource.id !== result.resourceId ||
        resource.sourceJobId !== result.jobId ||
        resource.sha256 !== result.video.sha256
      )
        throw new Error(`作业资源记录冲突：${result.jobId}`);
      await verifyDigest(resolveResourcePath(resource), result.video);
    }
    if (
      job.status === "completed" &&
      job.outputPath === result.outputPath &&
      job.libraryStatus === libraryStatus &&
      job.resourceId === resource?.id &&
      (libraryStatus === "skipped_size_limit" || resource)
    )
      return state;
    if (libraryStatus === "saved" && !resource) {
      resource = await prepareRenderedResource(result);
      state.resources.push(resource);
    }
    job.status = "completed";
    job.progress = 100;
    job.outputPath = result.outputPath;
    job.resourceId = resource?.id;
    job.libraryStatus = libraryStatus;
    job.error = undefined;
    job.updatedAt = new Date().toISOString();
    if (task && "songTaskId" in job) {
      appendRenderJobLog(job, "媒体规格检查通过，导出已完成", job.updatedAt);
      refreshSongRenderStatus(task, job.updatedAt);
    }
    return saveWorkspace(state);
  });

/** 从资源库删除一个文件及其记录。 */
async function removeResourceUnsafe(
  resourceId: string,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const index = state.resources.findIndex((item) => item.id === resourceId);
  if (index < 0) throw new Error("找不到要删除的资源");
  const activeRenderUsesAsset = state.tasks.some((task) =>
    task.renderJobs.some(
      (job) =>
        ["planning", "queued", "rendering", "validating"].includes(
          job.status,
        ) && Object.values(job.assetResourceIds ?? {}).includes(resourceId),
    ),
  );
  const activePromptUsesAsset = state.promptVideoJobs.some(
    (job) =>
      ["planning", "queued", "rendering", "validating"].includes(job.status) &&
      Object.values(job.assetResourceIds ?? {}).includes(resourceId),
  );
  if (activeRenderUsesAsset || activePromptUsesAsset)
    throw new Error("素材正被渲染作业使用，作业结束后才能删除");
  const [resource] = state.resources.splice(index, 1);
  for (const task of state.tasks) {
    if (
      !task.renderPlan?.assetPreparations.some(
        (preparation) => preparation.resourceId === resourceId,
      )
    )
      continue;
    task.renderPlan = {
      ...task.renderPlan,
      compilerStatus: "not_ready",
      compiledVisualSpec: undefined,
      compilerSnapshot: undefined,
      assetPreparations: task.renderPlan.assetPreparations.map((preparation) =>
        preparation.resourceId === resourceId
          ? {
              ...preparation,
              status: "pending",
              resourceId: undefined,
              source: undefined,
            }
          : preparation,
      ),
      updatedAt: new Date().toISOString(),
    };
  }
  const saved = await saveWorkspace(state);
  await rm(resolveResourcePath(resource!), { force: true }).catch(
    () => undefined,
  );
  return saved;
}

/** 保存歌曲资料；仅内部识谱结果可在识谱状态写入，用户编辑仍受并发保护。 */
async function saveSongProfileUnsafe(
  taskId: string,
  profile: SongProfile,
  confirmed: boolean,
  recognitionResult = false,
  recognizedScoreRhythm?: unknown,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  if (
    task.status === "rendering" ||
    (task.status === "recognizing" && !recognitionResult)
  )
    throw new Error("识谱或视频生成期间不能修改歌曲资料");
  if (recognitionResult && task.status !== "recognizing")
    throw new Error("识谱状态已变化，请重新发起识谱");
  const validatedProfile = songProfileSchema.parse(profile) as SongProfile;
  if (confirmed && !areFocusedProfileFieldsReviewed(validatedProfile))
    throw new Error("请先重点复核低置信或暂未识别的字段");
  if (
    confirmed &&
    !Object.values(validatedProfile).some(
      (field) => field.value !== null && field.value !== "",
    )
  )
    throw new Error("至少填写一项歌曲资料后再确认");
  const nextProfile = Object.fromEntries(
    Object.entries(validatedProfile).map(([key, field]) => [
      key,
      {
        ...field,
        confirmed: confirmed || field.confirmed,
        ...(confirmed &&
        ["tempoBpm", "timeSignature", "tempoUnit"].includes(key)
          ? { reviewedByUser: true }
          : {}),
      },
    ]),
  ) as SongProfile;
  const previousScoreRhythm = task.scoreRhythm;
  if (recognitionResult && recognizedScoreRhythm && !task.scoreRhythm?.measures.some(({ confirmed }) => confirmed)) {
    const rhythm = scoreRhythmSchema.parse(recognizedScoreRhythm);
    const assetIds = new Set(task.scoreAssets.map((asset) => asset.id));
    if (rhythm.measures.some((measure) =>
      !assetIds.has(measure.source.assetId) ||
      measure.events.some((event) => !assetIds.has(event.source.assetId))))
      throw new Error("识谱节奏候选引用了无效的简谱图片");
    task.scoreRhythm = rhythm;
  }
  const changed = Boolean(
    (task.profile && JSON.stringify(task.profile) !== JSON.stringify(nextProfile)) ||
    (recognitionResult && JSON.stringify(previousScoreRhythm) !== JSON.stringify(task.scoreRhythm)),
  );
  if (changed) {
    if (task.audiomap?.source === "score-reference") task.audiomap = undefined;
    task.styleOptions = task.styleOptions.map((style) => ({
      ...style,
      stale: true,
      selected: false,
    }));
    markVisualContentDraftsStale(task);
    markRenderPlanStale(task);
  }
  task.profile = nextProfile;
  task.profileConfirmed = confirmed;
  if (confirmed && task.title === "未命名歌曲" && task.profile.songTitle.value)
    task.title = task.profile.songTitle.value;
  task.status = confirmed ? "profile-confirmed" : "review-required";
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 保存人工编辑的逐小节节奏，来源必须仍属于当前歌曲简谱。 */
async function saveScoreRhythmUnsafe(
  taskId: string,
  rhythmInput: unknown,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  assertScoreTaskEditable(task);
  const rhythm = scoreRhythmSchema.parse(rhythmInput);
  const assetIds = new Set(task.scoreAssets.map((asset) => asset.id));
  for (const measure of rhythm.measures) {
    if (!assetIds.has(measure.source.assetId) ||
        measure.events.some((event) => !assetIds.has(event.source.assetId)))
      throw new Error("谱面节奏引用了已移除或不属于当前歌曲的图片");
  }
  task.scoreRhythm = rhythm;
  if (task.audiomap?.source === "score-reference") task.audiomap = undefined;
  markVisualContentDraftsStale(task);
  markRenderPlanStale(task);
  task.styleOptions = task.styleOptions.map((style) => ({
    ...style,
    stale: true,
    selected: false,
  }));
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 保存模型推荐的三种动态创意组合，并拒绝应用到已变化的歌曲资料。 */
async function saveRecommendedSongStylesUnsafe(
  taskId: string,
  expectedProfileFingerprint: string,
  audiomap: AudioMap,
  emotionProfile: EmotionProfile,
  candidates: unknown,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  if (task.status === "rendering")
    throw new Error("视频生成期间不能重新推荐风格");
  if (
    !task.profileConfirmed ||
    !task.profile ||
    !areFocusedProfileFieldsReviewed(task.profile)
  )
    throw new Error("请先确认这首歌的资料");
  if (task.visualContentDrafts)
    throw new Error(
      "此歌曲已进入内容方案审阅流程，请先完成内容确认和技术路线规划",
    );
  if (songProfileFingerprint(task.profile) !== expectedProfileFingerprint)
    throw new Error("歌曲资料已在推荐期间变化，请重新生成方案");
  const validatedAudiomap = audioMapSchema.parse(audiomap) as AudioMap;
  const currentAudiomap = task.audioAsset
    ? task.audiomap
    : buildReferenceAudiomap(task.profile, task.scoreRhythm);
  if (JSON.stringify(currentAudiomap) !== JSON.stringify(validatedAudiomap))
    throw new Error("音乐骨架在推荐期间变化，请重新生成方案");
  const validatedEmotionProfile = emotionProfileSchema.parse(emotionProfile);
  const profileReferenceIssues = validateEmotionProfileReferences(
    validatedEmotionProfile,
    validatedAudiomap,
  );
  if (profileReferenceIssues.length)
    throw new Error(
      `情绪画像引用了不存在的音乐段落：${profileReferenceIssues.join("；")}`,
    );
  const validatedCandidates = z
    .array(recommendationCandidateSchema)
    .length(3)
    .parse(candidates);
  const now = new Date().toISOString();
  task.audiomap = validatedAudiomap;
  task.styleOptions = validatedCandidates.map((candidate) => {
    const styleId = randomUUID();
    const assetKeys = new Map(
      (candidate.visualSpec.planned_assets ?? []).map((asset) => [
        asset.asset_key,
        `a${styleId.slice(0, 8)}_${asset.asset_key.slice(0, 60)}`,
      ]),
    );
    const scopedSpec = {
      ...candidate.visualSpec,
      planned_assets: candidate.visualSpec.planned_assets?.map((asset) => ({
        ...asset,
        asset_key: assetKeys.get(asset.asset_key)!,
      })),
      elements: candidate.visualSpec.elements.map((element) => {
        if (element.type !== "image_asset" && element.type !== "video_asset")
          return element;
        const oldKey = String(element.params.asset_key ?? "");
        return {
          ...element,
          params: {
            ...element.params,
            asset_key: assetKeys.get(oldKey) ?? oldKey,
          },
        };
      }),
    };
    const validatedSpec = normalizeVisualSpec(scopedSpec, validatedAudiomap);
    return {
      id: styleId,
      songTaskId: task.id,
      ...candidate,
      visualSpec: validatedSpec.spec,
      emotionProfile: validatedEmotionProfile,
      fallbackUsed: Boolean(candidate.fallbackUsed || validatedSpec.fallback),
      fallbackReason:
        candidate.fallbackReason ||
        (validatedSpec.fallback
          ? validatedSpec.issues.map((issue) => issue.message).join("；")
          : undefined),
      // 先让用户看清候选并主动选择，避免点击导出时意外启动全部风格。
      selected: false,
      createdAt: now,
    };
  });
  task.status = "styles-ready";
  task.updatedAt = now;
  return saveWorkspace(state);
}

/** 保存当前歌曲的风格勾选状态，拒绝其他歌曲或已过期的风格 ID。 */
async function selectSongStylesUnsafe(
  taskId: string,
  styleOptionIds: string[],
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  const selected = new Set(styleOptionIds);
  if (
    Array.from(selected).some(
      (id) =>
        !task.styleOptions.some((style) => style.id === id && !style.stale),
    )
  )
    throw new Error("所选风格不属于这首歌，或已因歌曲资料变化而过期");
  task.styleOptions = task.styleOptions.map((style) => ({
    ...style,
    selected: selected.has(style.id),
  }));
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 修改单个风格的动效强度，范围限定为 0 到 150%。 */
async function updateSongStyleIntensityUnsafe(
  taskId: string,
  styleOptionId: string,
  intensity: number,
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const style = task?.styleOptions.find((item) => item.id === styleOptionId);
  if (!task || !style) throw new Error("找不到这首歌的风格方案");
  if (style.stale) throw new Error("此风格方案已过期，请先重新推荐");
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1.5)
    throw new Error("动效强度需在 0% 到 150% 之间");
  style.intensity = Math.round(intensity * 100) / 100;
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 按选择创建独立渲染作业，并在作业中冻结风格参数快照。 */
async function createRenderJobsUnsafe(
  taskId: string,
  styleOptionIds: string[],
  durationSeconds: number,
  allowRemoteImageGeneration: boolean,
): Promise<{ state: WorkspaceState; jobs: RenderJob[] }> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  if (
    task.status !== "styles-ready" &&
    task.status !== "rendering" &&
    task.status !== "completed" &&
    task.status !== "failed"
  ) {
    throw new Error("请先确认歌曲信息并生成风格方案");
  }
  if (task.visualContentDrafts) {
    const approvedPlan = task.visualContentDrafts.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId ===
          task.visualContentDrafts?.candidates.selectedCandidateId &&
        candidate.plan.status === "approved",
    );
    if (!approvedPlan || !task.profile || !task.audiomap)
      throw new Error("请先确认内容方案后再进入渲染流程");
    if (
      approvedPlan.plan.status === "stale" ||
      approvedPlan.plan.sourceFingerprint !==
        createHash("sha256")
          .update(songPlanningFingerprintMaterial(task.profile, task.audiomap))
          .digest("hex")
    ) {
      throw new Error("已确认内容方案的歌曲来源已变化，请重新规划并确认");
    }
    if (!task.renderPlan || task.renderPlan.status !== "approved")
      throw new Error("请先确认每个启用元素的技术路线");
    const compileBlockers = getRenderPlanCompilationIssues(
      approvedPlan.plan,
      task.renderPlan,
    );
    if (compileBlockers.length)
      throw new Error(
        `渲染路线还未通过编译前置校验：${compileBlockers.join("；")}`,
      );
    if (
      !task.renderPlan.compiledVisualSpec ||
      !task.renderPlan.compilerSnapshot ||
      task.renderPlan.compilerSnapshot.durationSeconds !== durationSeconds
    )
      throw new Error("当前输出时长没有匹配的 VisualSpec 编译结果，请重新编译");
    const expectedInputFingerprint = createHash("sha256")
      .update(
        visualSpecCompilationMaterial(
          approvedPlan.plan,
          task.renderPlan,
          durationSeconds,
        ),
      )
      .digest("hex");
    if (
      task.renderPlan.compilerSnapshot.inputFingerprint !==
      expectedInputFingerprint
    )
      throw new Error("VisualSpec 编译来源已变化，请重新编译");
    throw new Error("当前任务使用已确认内容计划，请使用“渲染已确认方案”入口");
  }
  const styleIds = Array.from(new Set(styleOptionIds));
  if (!styleIds.length) throw new Error("请至少选择一种风格");
  if (
    styleIds.some(
      (id) =>
        !task.styleOptions.some((style) => style.id === id && !style.stale),
    )
  )
    throw new Error("所选风格不属于这首歌，或已因歌曲资料变化而过期");
  if (
    !task.profileConfirmed ||
    !task.profile ||
    !areFocusedProfileFieldsReviewed(task.profile)
  )
    throw new Error("请先确认这首歌的资料");
  if (
    !Number.isInteger(durationSeconds) ||
    durationSeconds < MIN_RENDER_DURATION_SECONDS ||
    durationSeconds > MAX_RENDER_DURATION_SECONDS
  ) {
    throw new Error(
      `视频时长必须是 ${MIN_RENDER_DURATION_SECONDS} 到 ${MAX_RENDER_DURATION_SECONDS} 秒的整数`,
    );
  }
  const now = new Date().toISOString();
  const jobs: RenderJob[] = styleIds.map((styleOptionId) => ({
    id: randomUUID(),
    songTaskId: task.id,
    styleOptionId,
    styleSnapshot: (() => {
      const style = task.styleOptions.find(
        (item) => item.id === styleOptionId,
      )!;
      return {
        palette: [...style.palette],
        intensity: style.intensity,
        name: style.name,
        concept: style.concept ? structuredClone(style.concept) : undefined,
      };
    })(),
    visualSpec: (() => {
      const style = task.styleOptions.find(
        (item) => item.id === styleOptionId,
      )!;
      if (!style.visualSpec)
        throw new Error("所选视觉方案缺少模板规格，请重新生成视觉方案");
      const normalized = normalizeVisualSpec(
        {
          ...style.visualSpec,
          duration_seconds: durationSeconds,
          fps: 30,
          resolution: { width: 1920, height: 1080 },
        },
        task.audiomap,
      );
      const requestedIntensity = Math.min(1.5, Math.max(0, style.intensity));
      const baseOpacity = normalized.spec.elements.reduce(
        (sum, element) => sum + element.opacity,
        0,
      );
      const adjusted = Math.min(
        requestedIntensity,
        baseOpacity > 0 ? 2.5 / baseOpacity : requestedIntensity,
      );
      const spec = {
        ...normalized.spec,
        elements: normalized.spec.elements.map((element) => ({
          ...element,
          opacity: Math.min(1, element.opacity * adjusted),
          params: Object.fromEntries(
            Object.entries(element.params).map(([key, value]) => [
              key,
              ["speed", "drift_amount", "intensity"].includes(key) &&
              typeof value === "number"
                ? Math.max(0, Math.min(1, value * adjusted))
                : value,
            ]),
          ),
        })),
      };
      return visualSpecSchema.parse({
        ...spec,
        duration_seconds: durationSeconds,
      });
    })(),
    emotionProfile: task.styleOptions.find((item) => item.id === styleOptionId)
      ?.emotionProfile,
    audiomap: task.audiomap ? structuredClone(task.audiomap) : undefined,
    allowRemoteImageGeneration,
    fallbackUsed: task.styleOptions.find((item) => item.id === styleOptionId)
      ?.fallbackUsed,
    fallbackReason: task.styleOptions.find((item) => item.id === styleOptionId)
      ?.fallbackReason,
    durationSeconds,
    status: "planning",
    progress: 0,
    createdAt: now,
    updatedAt: now,
  }));
  task.renderJobs.push(...jobs);
  task.renderDurationSeconds = durationSeconds;
  task.status = "rendering";
  task.updatedAt = now;
  return { state: await saveWorkspace(state), jobs };
}

/** 保存独立提示词视频作业，冻结通过本地 Schema 的视觉规格。 */
async function createPromptVideoJobUnsafe(
  prompt: string,
  durationSeconds: number,
  spec: unknown,
  planner: string,
  useConfiguredModel: boolean,
): Promise<{ state: WorkspaceState; job: PromptVideoJob }> {
  const state = await loadWorkspace();
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt || cleanPrompt.length > 1200)
    throw new Error("提示词必须为 1 到 1200 个字符");
  if (
    !Number.isInteger(durationSeconds) ||
    durationSeconds < MIN_RENDER_DURATION_SECONDS ||
    durationSeconds > MAX_RENDER_DURATION_SECONDS
  )
    throw new Error(
      `视频时长必须是 ${MIN_RENDER_DURATION_SECONDS} 到 ${MAX_RENDER_DURATION_SECONDS} 秒的整数`,
    );
  const visualSpec = visualSpecSchema.parse(spec);
  if (
    visualSpec.duration_seconds !== durationSeconds ||
    visualSpec.composition_id !== "LoopBackground"
  )
    throw new Error("提示词视觉规格与渲染参数不一致");
  const now = new Date().toISOString();
  const job: PromptVideoJob = {
    id: randomUUID(),
    prompt: cleanPrompt,
    durationSeconds,
    visualSpec,
    planner: planner.slice(0, 120),
    useConfiguredModel,
    status: "queued",
    progress: 0,
    createdAt: now,
    updatedAt: now,
  };
  state.promptVideoJobs.unshift(job);
  return { state: await saveWorkspace(state), job };
}

/** 将自由提示词流程中已编译计划冻结为本机提示词视频作业。 */
async function createApprovedPromptPlanJobUnsafe(
  prompt: string,
  durationSeconds: number,
  contentPlanInput: unknown,
  renderPlanInput: unknown,
): Promise<{ state: WorkspaceState; job: PromptVideoJob }> {
  const state = await loadWorkspace();
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt || cleanPrompt.length > 1200)
    throw new Error("提示词必须为 1 到 1200 个字符");
  if (
    !Number.isInteger(durationSeconds) ||
    durationSeconds < MIN_RENDER_DURATION_SECONDS ||
    durationSeconds > MAX_RENDER_DURATION_SECONDS
  )
    throw new Error("视频时长必须为 5 到 60 秒的整数");
  const contentPlan = visualContentPlanSchema.parse(
    contentPlanInput,
  ) as VisualContentPlan;
  const renderPlan = renderPlanSchema.parse(renderPlanInput) as RenderPlan;
  const expectedPromptFingerprint = createHash("sha256")
    .update(JSON.stringify({ origin: "prompt", prompt: cleanPrompt }))
    .digest("hex");
  if (contentPlan.sourceFingerprint !== expectedPromptFingerprint)
    throw new Error("自由提示词已变化，请重新规划并确认内容");
  if (
    contentPlan.origin !== "prompt" ||
    contentPlan.status !== "approved" ||
    renderPlan.status !== "approved" ||
    renderPlan.compilerStatus !== "ready" ||
    !renderPlan.compiledVisualSpec ||
    !renderPlan.compilerSnapshot ||
    renderPlan.compilerSnapshot.durationSeconds !== durationSeconds ||
    renderPlan.compilerSnapshot.visualContentPlanId !== contentPlan.id
  )
    throw new Error("请先编译与当前自由提示词方案一致的 VisualSpec");
  const fingerprint = createHash("sha256")
    .update(
      visualSpecCompilationMaterial(contentPlan, renderPlan, durationSeconds),
    )
    .digest("hex");
  if (renderPlan.compilerSnapshot.inputFingerprint !== fingerprint)
    throw new Error("自由提示词编译快照无效，请重新编译");
  const assetBlockers = getRenderPlanCompilationIssues(contentPlan, renderPlan);
  if (assetBlockers.length)
    throw new Error(`自由提示词渲染前置校验失败：${assetBlockers.join("；")}`);
  const specIssues = validateVisualSpecAgainstApprovedPlan(
    renderPlan.compiledVisualSpec,
    contentPlan,
    renderPlan,
    durationSeconds,
  );
  if (specIssues.length)
    throw new Error(`自由提示词 VisualSpec 校验失败：${specIssues.join("；")}`);
  const assetResourceIds: Record<string, string> = {};
  for (const preparation of renderPlan.assetPreparations.filter(
    (item) => item.status === "ready",
  )) {
    const resource = state.resources.find(
      (item) =>
        item.id === preparation.resourceId && item.kind === preparation.kind,
    );
    if (!resource)
      throw new Error(
        `元素「${preparation.elementId}」的素材不存在，请重新准备`,
      );
    try {
      await stat(resolveResourcePath(resource));
    } catch {
      throw new Error(
        `元素「${preparation.elementId}」的素材文件已丢失，请重新准备`,
      );
    }
    assetResourceIds[preparation.assetKey] = resource.id;
  }
  const visualSpec = visualSpecSchema.parse(renderPlan.compiledVisualSpec);
  const frozenRender = validateFrozenRender(
    renderPlan.compilerSnapshot.frozenRender,
    visualSpec,
    undefined,
    assetResourceIds,
  );
  const job: PromptVideoJob = {
    id: randomUUID(),
    prompt: cleanPrompt,
    durationSeconds,
    visualSpec,
    planner: `${renderPlan.compilerSnapshot.compilerModel} · 已确认内容计划`,
    useConfiguredModel: false,
    sourceRenderPlanId: renderPlan.id,
    sourceCompilerFingerprint: renderPlan.compilerSnapshot.inputFingerprint,
    frozenRender,
    assetResourceIds,
    status: "queued",
    progress: 0,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  state.promptVideoJobs.unshift(job);
  return { state: await saveWorkspace(state), job };
}

/** 更新独立提示词视频作业的状态、进度或错误。 */
async function updatePromptVideoJobUnsafe(
  jobId: string,
  update: Partial<
    Pick<
      PromptVideoJob,
      "status" | "progress" | "exportParent" | "error" | "planner"
    >
  > & { visualSpec?: unknown },
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const job = state.promptVideoJobs.find((item) => item.id === jobId);
  if (!job) throw new Error("找不到提示词视频作业");
  if (update.status) job.status = update.status;
  if (update.progress !== undefined)
    job.progress = Math.max(0, Math.min(100, Math.round(update.progress)));
  if (update.exportParent !== undefined) job.exportParent = update.exportParent;
  if (update.error !== undefined) job.error = update.error.slice(0, 500);
  if (update.visualSpec !== undefined)
    job.visualSpec = visualSpecSchema.parse(update.visualSpec);
  if (update.planner !== undefined) job.planner = update.planner.slice(0, 120);
  job.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 更新渲染作业状态、进度或错误，并重算歌曲任务状态。 */
async function updateRenderJobUnsafe(
  taskId: string,
  jobId: string,
  update: Pick<RenderJob, "status"> &
    Partial<Pick<RenderJob, "progress" | "exportParent" | "error">> & {
      log?: string;
    },
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const job = task?.renderJobs.find((item) => item.id === jobId);
  if (!task || !job) throw new Error("找不到视频生成作业");
  job.status = update.status;
  if (update.progress !== undefined) {
    const progress = Math.min(100, Math.round(update.progress));
    job.progress =
      update.status === "queued" ? progress : Math.max(job.progress, progress);
  }
  if (update.exportParent !== undefined) job.exportParent = update.exportParent;
  if (update.error !== undefined) job.error = update.error;
  job.updatedAt = new Date().toISOString();
  if (update.log?.trim()) appendRenderJobLog(job, update.log, job.updatedAt);
  refreshSongRenderStatus(task, job.updatedAt);
  return saveWorkspace(state);
}

function appendRenderJobLog(job: RenderJob, message: string, at: string) {
  job.logs = [
    ...(job.logs ?? []),
    { at, message: message.trim().slice(0, 500) },
  ].slice(-100);
}

function refreshSongRenderStatus(task: SongTask, updatedAt: string) {
  const latestJobsByStyle = new Map<string, RenderJob>();
  for (const item of task.renderJobs.filter(
    (renderJob) => !renderJob.sourceRenderPlanId,
  )) {
    const previous = latestJobsByStyle.get(item.styleOptionId);
    if (
      !previous ||
      Date.parse(item.createdAt) >= Date.parse(previous.createdAt)
    )
      latestJobsByStyle.set(item.styleOptionId, item);
  }
  const planJobs = task.renderJobs
    .filter((renderJob) => renderJob.sourceRenderPlanId)
    .sort(
      (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
    )
    .slice(0, 1);
  const latestJobs = [...latestJobsByStyle.values(), ...planJobs];
  const active = latestJobs.some(
    (item) =>
      item.status === "planning" ||
      item.status === "queued" ||
      item.status === "rendering" ||
      item.status === "validating",
  );
  if (active) task.status = "rendering";
  else if (
    latestJobs.length &&
    latestJobs.every((item) => item.status === "completed")
  )
    task.status = "completed";
  else if (latestJobs.some((item) => item.status === "failed"))
    task.status = "failed";
  else if (task.styleOptions.length) task.status = "styles-ready";
  else
    task.status = task.profileConfirmed
      ? "profile-confirmed"
      : task.profile
        ? "review-required"
        : task.scoreAssets.length || task.audioAsset
          ? "images-added"
          : "created";
  task.updatedAt = updatedAt;
}

/** 读取并验证渲染作业上下文，确保歌曲资料与风格仍有效。 */
export async function getRenderContext(taskId: string, jobId: string) {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const job = task?.renderJobs.find((item) => item.id === jobId);
  const style = task?.styleOptions.find(
    (item) => item.id === job?.styleOptionId,
  );
  if (!task || !job || (!style && !job.sourceRenderPlanId))
    throw new Error("视频生成作业数据不完整");
  if (
    !task.profileConfirmed ||
    !task.profile ||
    !areFocusedProfileFieldsReviewed(task.profile)
  )
    throw new Error("请先确认歌曲资料");
  if (job.sourceRenderPlanId) {
    const renderPlan = task.renderPlan;
    const contentPlan = task.visualContentDrafts?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId ===
          task.visualContentDrafts?.candidates.selectedCandidateId &&
        candidate.plan.status === "approved",
    )?.plan;
    if (
      !contentPlan ||
      !renderPlan ||
      renderPlan.id !== job.sourceRenderPlanId ||
      renderPlan.status !== "approved" ||
      renderPlan.compilerStatus !== "ready" ||
      renderPlan.compilerSnapshot?.inputFingerprint !==
        job.sourceCompilerFingerprint ||
      !job.frozenRender ||
      renderPlan.compilerSnapshot?.frozenRender?.compiledFingerprint !==
        job.frozenRender.compiledFingerprint
    )
      throw new Error("渲染作业所依赖的内容或路线已变化，请重新编译");
    const fingerprint = createHash("sha256")
      .update(
        visualSpecCompilationMaterial(
          contentPlan,
          renderPlan,
          job.durationSeconds,
        ),
      )
      .digest("hex");
    if (
      fingerprint !== job.sourceCompilerFingerprint ||
      !job.visualSpec ||
      JSON.stringify(job.visualSpec) !==
        JSON.stringify(renderPlan.compiledVisualSpec)
    )
      throw new Error("渲染作业规格与已确认编译结果不一致");
    if (
      !task.audiomap ||
      !task.profile ||
      contentPlan.sourceFingerprint !==
        createHash("sha256")
          .update(songPlanningFingerprintMaterial(task.profile, task.audiomap))
          .digest("hex")
    )
      throw new Error("歌曲资料或音频骨架已变化，不能继续渲染");
    const { timing } = validateFrozenRender(
      job.frozenRender,
      job.visualSpec,
      job.audiomap,
      job.assetResourceIds,
    );
    if (timing.audioFileFingerprint !== (await fingerprintSongAudio(task)))
      throw new Error("源音频与已确认的编译快照不一致，请重新分析和编译");
    for (const preparation of renderPlan.assetPreparations.filter(
      (asset) => asset.status === "ready",
    )) {
      const resourceId = job.assetResourceIds?.[preparation.assetKey];
      if (!resourceId || resourceId !== preparation.resourceId)
        throw new Error(
          `元素「${preparation.elementId}」的渲染素材绑定与作业快照不一致`,
        );
      const resource = state.resources.find(
        (item) => item.id === resourceId && item.kind === preparation.kind,
      );
      if (!resource)
        throw new Error(`元素「${preparation.elementId}」的渲染素材已不存在`);
      try {
        await stat(resolveResourcePath(resource));
      } catch {
        throw new Error(`元素「${preparation.elementId}」的渲染素材文件已丢失`);
      }
    }
    return { task, job, style: job.styleSnapshot };
  }
  if (!style || style.stale)
    throw new Error("请先确认歌曲资料并重新推荐有效风格");
  return { task, job, style: job.styleSnapshot ?? style };
}

/** 更新歌曲任务状态，用于标记识谱等正在执行的阶段。 */
async function setSongTaskStatusUnsafe(
  taskId: string,
  status: SongTask["status"],
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  task.status = status;
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 以下公开写接口统一经串行队列执行，避免任务和作业的并发更新互相覆盖。 */
/** 新建歌曲任务并串行保存。 */
export const createSongTask = (title: string) =>
  serializeMutation(() => createSongTaskUnsafe(title));
/** 重命名歌曲任务并串行保存。 */
export const renameSongTask = (taskId: string, title: string) =>
  serializeMutation(() => renameSongTaskUnsafe(taskId, title));
/** 切换选中的歌曲任务并串行保存。 */
export const selectSongTask = (taskId: string | null) =>
  serializeMutation(() => selectSongTaskUnsafe(taskId));
/** 删除歌曲任务并按需清理关联媒体。 */
export const deleteSongTask = (taskId: string, deleteMedia = false) =>
  serializeMutation(() => deleteSongTaskUnsafe(taskId, deleteMedia));
/** 导入并校验简谱图片。 */
export const importScoreImages = (taskId: string, sourcePaths: string[]) =>
  serializeMutation(() => importScoreImagesUnsafe(taskId, sourcePaths));
/** 校验并导入歌曲任务的本地音频文件。 */
export const importAudioFile = (taskId: string, sourcePath: string) =>
  serializeMutation(() => importAudioFileUnsafe(taskId, sourcePath));
/** 删除歌曲任务的本地音频文件。 */
export const removeAudioAsset = (taskId: string) =>
  serializeMutation(() => removeAudioAssetUnsafe(taskId));
/** 保存浏览器本地分析得到的音乐骨架。 */
export const saveAudioMap = (taskId: string, audiomap: unknown) =>
  serializeMutation(() => saveAudioMapUnsafe(taskId, audiomap));
/** 导入图片或视频到全局资源库。 */
export const importResources = (sourcePaths: string[]) =>
  serializeMutation(() => importResourcesUnsafe(sourcePaths));
/** 保存模型生成的图片并按素材键去重。 */
export const saveGeneratedImage = (
  name: string,
  bytes: Buffer,
  assetKey: string,
  prompt: string,
) =>
  serializeMutation(() =>
    saveGeneratedImageUnsafe(name, bytes, assetKey, prompt),
  );
/** 删除资源库中的图片或视频。 */
export const removeResource = (resourceId: string) =>
  serializeMutation(() => removeResourceUnsafe(resourceId));
/** 替换歌曲任务中的单张简谱图片。 */
export const replaceScoreAsset = (
  taskId: string,
  assetId: string,
  sourcePath: string,
) =>
  serializeMutation(() =>
    importScoreImagesUnsafe(taskId, [sourcePath], assetId),
  );
/** 删除一张歌曲简谱图片并使相关资料重新进入审核。 */
export const removeScoreAsset = (taskId: string, assetId: string) =>
  serializeMutation(() => removeScoreAssetUnsafe(taskId, assetId));
/** 保存用户编辑或确认后的歌曲资料。 */
export const saveSongProfile = (
  taskId: string,
  profile: SongProfile,
  confirmed: boolean,
) => serializeMutation(() => saveSongProfileUnsafe(taskId, profile, confirmed));
/** 保存用户校对后的结构化简谱节奏。 */
export const saveScoreRhythm = (taskId: string, rhythm: unknown) =>
  serializeMutation(() => saveScoreRhythmUnsafe(taskId, rhythm));
/** 识谱结果作为待人工复核的资料保存。 */
export const saveRecognizedSongProfile = (
  taskId: string,
  profile: SongProfile,
  scoreRhythm?: unknown,
) =>
  serializeMutation(() => saveSongProfileUnsafe(taskId, profile, false, true, scoreRhythm));
/** 基于歌曲资料生成一组三风格候选。 */
export const saveRecommendedSongStyles = (
  taskId: string,
  expectedProfileFingerprint: string,
  audiomap: AudioMap,
  emotionProfile: EmotionProfile,
  candidates: unknown,
) =>
  serializeMutation(() =>
    saveRecommendedSongStylesUnsafe(
      taskId,
      expectedProfileFingerprint,
      audiomap,
      emotionProfile,
      candidates,
    ),
  );
/** 保存经来源和段落引用校验的视觉内容计划及版本快照。 */
export const saveSongVisualContentDrafts = (
  taskId: string,
  expectedProfileFingerprint: string,
  audiomap: unknown,
  drafts: unknown,
) =>
  serializeMutation(() =>
    saveSongVisualContentDraftsUnsafe(
      taskId,
      expectedProfileFingerprint,
      audiomap,
      drafts,
    ),
  );
/** 保存歌曲内容计划的用户编辑、方案选择及确认状态。 */
export const updateSongVisualContentDrafts = (
  taskId: string,
  drafts: unknown,
) =>
  serializeMutation(() => updateSongVisualContentDraftsUnsafe(taskId, drafts));
/** 保存每个元素的技术路线、风险、依赖与审批状态。 */
export const updateSongRenderPlan = (taskId: string, renderPlan: unknown) =>
  serializeMutation(() => updateSongRenderPlanUnsafe(taskId, renderPlan));
/** 保存经来源指纹和本地能力目录复核的已编译 VisualSpec。 */
export const saveSongVisualSpecCompilation = (
  taskId: string,
  inputFingerprint: string,
  durationSeconds: number,
  visualSpec: unknown,
  snapshot: unknown,
) =>
  serializeMutation(() =>
    saveSongVisualSpecCompilationUnsafe(
      taskId,
      inputFingerprint,
      durationSeconds,
      visualSpec,
      snapshot,
    ),
  );
/** 更新歌曲任务中的风格勾选状态。 */
export const selectSongStyles = (taskId: string, styleOptionIds: string[]) =>
  serializeMutation(() => selectSongStylesUnsafe(taskId, styleOptionIds));
/** 修改风格动效强度。 */
export const updateSongStyleIntensity = (
  taskId: string,
  styleOptionId: string,
  intensity: number,
) =>
  serializeMutation(() =>
    updateSongStyleIntensityUnsafe(taskId, styleOptionId, intensity),
  );
/** 为选中的风格和指定时长创建独立渲染作业及参数快照。 */
export const createRenderJobs = (
  taskId: string,
  styleOptionIds: string[],
  durationSeconds: number,
  allowRemoteImageGeneration: boolean,
) =>
  serializeMutation(() =>
    createRenderJobsUnsafe(
      taskId,
      styleOptionIds,
      durationSeconds,
      allowRemoteImageGeneration,
    ),
  );
/** 根据已编译 VisualSpec 创建不可变的歌曲渲染作业快照。 */
async function createVisualPlanRenderJobUnsafe(
  taskId: string,
  durationSeconds: number,
  allowRemoteImageGeneration: boolean,
): Promise<{ state: WorkspaceState; job: RenderJob }> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (
    !task?.profile ||
    !task.profileConfirmed ||
    !areFocusedProfileFieldsReviewed(task.profile) ||
    !task.audiomap
  )
    throw new Error("请先确认歌曲资料和本地音乐骨架");
  if (task.status === "rendering")
    throw new Error("此歌曲已有渲染作业正在运行");
  const contentPlan = task.visualContentDrafts?.candidates.candidates.find(
    (candidate) =>
      candidate.candidateId ===
        task.visualContentDrafts?.candidates.selectedCandidateId &&
      candidate.plan.status === "approved",
  )?.plan;
  const renderPlan = task.renderPlan;
  if (
    !contentPlan ||
    !renderPlan ||
    renderPlan.status !== "approved" ||
    renderPlan.compilerStatus !== "ready" ||
    !renderPlan.compiledVisualSpec ||
    !renderPlan.compilerSnapshot
  )
    throw new Error("请先编译并确认当前 VisualSpec");
  if (
    contentPlan.origin !== "song" ||
    contentPlan.sourceFingerprint !==
      createHash("sha256")
        .update(songPlanningFingerprintMaterial(task.profile, task.audiomap))
        .digest("hex")
  )
    throw new Error("歌曲资料或音乐骨架已变化，请重新规划并确认");
  if (durationSeconds !== renderPlan.compilerSnapshot.durationSeconds)
    throw new Error("渲染时长与已编译 VisualSpec 不一致，请重新编译当前时长");
  const inputFingerprint = createHash("sha256")
    .update(
      visualSpecCompilationMaterial(contentPlan, renderPlan, durationSeconds),
    )
    .digest("hex");
  if (inputFingerprint !== renderPlan.compilerSnapshot.inputFingerprint)
    throw new Error("VisualSpec 编译输入已变化，请重新编译");
  if (allowRemoteImageGeneration)
    throw new Error(
      "已确认内容计划只能使用本地资源库素材，不能在渲染期间外发生成",
    );
  const blockers = getRenderPlanCompilationIssues(contentPlan, renderPlan);
  if (blockers.length)
    throw new Error(`渲染前置校验失败：${blockers.join("；")}`);
  const visualSpec = visualSpecSchema.parse(
    renderPlan.compiledVisualSpec,
  ) as VisualSpec;
  const issues = validateVisualSpecAgainstApprovedPlan(
    visualSpec,
    contentPlan,
    renderPlan,
    durationSeconds,
    task.audiomap,
  );
  if (issues.length)
    throw new Error(`已编译 VisualSpec 校验失败：${issues.join("；")}`);
  const assetResourceIds: Record<string, string> = {};
  for (const preparation of renderPlan.assetPreparations.filter(
    (item) => item.status === "ready",
  )) {
    const resource = state.resources.find(
      (item) =>
        item.id === preparation.resourceId && item.kind === preparation.kind,
    );
    if (!resource)
      throw new Error(
        `元素「${preparation.elementId}」的素材不存在，请重新准备`,
      );
    try {
      await stat(resolveResourcePath(resource));
    } catch {
      throw new Error(
        `元素「${preparation.elementId}」的素材文件已丢失，请重新准备`,
      );
    }
    assetResourceIds[preparation.assetKey] = resource.id;
  }
  const now = new Date().toISOString();
  const concept: StyleConcept = {
    visualStyle: "已确认内容计划编译",
    visualElements: contentPlan.elements
      .filter((element) => element.enabled)
      .map((element) => element.contentDescription.slice(0, 80)),
    motionDescription:
      contentPlan.elements
        .filter((element) => element.enabled && element.motionPlan)
        .map((element) => element.motionPlan!.movement)
        .join("；")
        .slice(0, 400) || "固定模板原语静态绘制",
    loopPlan:
      contentPlan.elements
        .filter((element) => element.enabled && element.motionPlan)
        .map((element) => element.motionPlan!.closure.seamAvoidance)
        .join("；")
        .slice(0, 300) || "所有静态层保持稳定边界",
    rationale: contentPlan.emotionRationale.slice(0, 400),
  };
  const frozenRender = validateFrozenRender(
    renderPlan.compilerSnapshot.frozenRender,
    visualSpec,
    task.audiomap,
    assetResourceIds,
  );
  if (
    frozenRender.timing.audioFileFingerprint !==
    (await fingerprintSongAudio(task))
  )
    throw new Error("源音频与已确认的编译快照不一致，请重新分析和编译");
  const job: RenderJob = {
    id: randomUUID(),
    songTaskId: task.id,
    styleOptionId: `visual-plan-${renderPlan.id}`,
    styleSnapshot: {
      palette: [
        visualSpec.global_palette.background,
        visualSpec.global_palette.primary,
        visualSpec.global_palette.accent,
      ],
      intensity: 1,
      name: contentPlan.overallConcept.slice(0, 80),
      concept,
    },
    visualSpec,
    audiomap: structuredClone(task.audiomap),
    allowRemoteImageGeneration: false,
    sourceRenderPlanId: renderPlan.id,
    sourceCompilerFingerprint: renderPlan.compilerSnapshot.inputFingerprint,
    frozenRender,
    assetResourceIds,
    durationSeconds,
    status: "planning",
    progress: 0,
    createdAt: now,
    updatedAt: now,
  };
  task.renderJobs.push(job);
  task.status = "rendering";
  task.renderDurationSeconds = durationSeconds;
  task.updatedAt = now;
  return { state: await saveWorkspace(state), job };
}

export const createVisualPlanRenderJob = (
  taskId: string,
  durationSeconds: number,
  allowRemoteImageGeneration = false,
) =>
  serializeMutation(() =>
    createVisualPlanRenderJobUnsafe(
      taskId,
      durationSeconds,
      allowRemoteImageGeneration,
    ),
  );
/** 创建提示词视频作业。 */
export const createPromptVideoJob = (
  prompt: string,
  durationSeconds: number,
  spec: unknown,
  planner: string,
  useConfiguredModel = false,
) =>
  serializeMutation(() =>
    createPromptVideoJobUnsafe(
      prompt,
      durationSeconds,
      spec,
      planner,
      useConfiguredModel,
    ),
  );
/** 冻结用户已确认的自由提示词内容计划编译结果及素材资源引用。 */
export const createApprovedPromptPlanJob = (
  prompt: string,
  durationSeconds: number,
  contentPlan: unknown,
  renderPlan: unknown,
) =>
  serializeMutation(() =>
    createApprovedPromptPlanJobUnsafe(
      prompt,
      durationSeconds,
      contentPlan,
      renderPlan,
    ),
  );
/** 更新提示词视频作业。 */
export const updatePromptVideoJob = (
  jobId: string,
  update: Parameters<typeof updatePromptVideoJobUnsafe>[1],
) => serializeMutation(() => updatePromptVideoJobUnsafe(jobId, update));
/** 写入渲染作业状态和进度。 */
export const updateRenderJob = (
  taskId: string,
  jobId: string,
  update: Parameters<typeof updateRenderJobUnsafe>[2],
) => serializeMutation(() => updateRenderJobUnsafe(taskId, jobId, update));
/** 更新识谱等歌曲级操作的运行状态。 */
export const setSongTaskStatus = (taskId: string, status: SongTask["status"]) =>
  serializeMutation(() => setSongTaskStatusUnsafe(taskId, status));

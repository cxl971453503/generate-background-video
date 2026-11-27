import { z } from "zod";
import type { AudioMap, EmotionProfile, VisualSpec } from "./visual-spec";
import type { SongVisualContentDrafts } from "./content-planning";
import type { RenderPlan } from "./visual-content-plan";
import type { FrozenRender } from "./loop-timing";
import type { ScoreRhythm } from "./score-rhythm";
import type { tempoUnits } from "./song-rhythm";

export type Confidence = "high" | "medium" | "low" | "unknown";
export type FieldSource = "user" | "score-image" | "model" | "unknown";

export const DEFAULT_RENDER_DURATION_SECONDS = 12;
export const MIN_RENDER_DURATION_SECONDS = 5;
export const MAX_RENDER_DURATION_SECONDS = 60;

export interface SongField<T> {
  value: T | null;
  source: FieldSource;
  confidence: Confidence;
  confirmed: boolean;
  editedByUser: boolean;
  recognitionIssue?: string;
  reviewedByUser?: true;
}

export interface ScoreAsset {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  width: number;
  height: number;
  relativePath: string;
  addedAt: string;
}

export interface AudioAsset {
  id: string;
  name: string;
  mimeType: string;
  size: number;
  durationSeconds?: number;
  relativePath: string;
  addedAt: string;
}

/** 资源库中的图片或视频素材。资源文件统一保存在本地工作区。 */
export interface ResourceAsset {
  id: string;
  name: string;
  kind: "image" | "video";
  mimeType: string;
  size: number;
  width?: number;
  height?: number;
  durationSeconds?: number;
  relativePath: string;
  source: "imported" | "generated" | "rendered";
  sourceJobId?: string;
  sha256?: string;
  assetKey?: string;
  prompt?: string;
  promptFingerprint?: string;
  tags: string[];
  createdAt: string;
}

export interface ResourceImportResult {
  state: WorkspaceState;
  rejected: Array<{ name: string; reason: string }>;
  cancelled: boolean;
}

export interface ScoreImportResult {
  state: WorkspaceState;
  rejected: Array<{ name: string; reason: string }>;
  cancelled: boolean;
}

export interface AudioImportResult {
  state: WorkspaceState;
  rejected: string | null;
  cancelled: boolean;
}

export interface VisionProviderSettings {
  endpoint: string;
  model: string;
  apiKeyStatus: "missing" | "configured" | "requires-reentry";
}

export type ImageProviderKind = "openai" | "cloudflare";

export interface ImageProviderEntrySettings {
  id: string;
  provider: ImageProviderKind;
  baseUrl: string;
  model: string;
  priority: number;
  maxAttempts: number;
  apiKeyConfigured: boolean;
}

export interface ImageProviderSettings {
  providers: ImageProviderEntrySettings[];
}

/** 生成单项图片素材前展示给用户的外发确认内容。 */
export interface ImageAssetGenerationReview {
  token: string;
  elementId: string;
  assetKey: string;
  prompt: string;
  providers: Array<{
    provider: ImageProviderKind;
    endpoint: string;
    model: string;
    priority: number;
    maxAttempts: number;
  }>;
  expiresAt: string;
}

export interface GeneratedImageAssetResult {
  resource: ResourceAsset;
  state: WorkspaceState;
}

/** 用户确认前展示的 VisualSpec 编译服务和完整提示词。 */
export interface VisualSpecCompilationReview {
  token: string;
  endpoint: string;
  model: string;
  durationSeconds: number;
  prompt: string;
  expiresAt: string;
}

export interface VisualSpecCompilationResult {
  renderPlan: RenderPlan;
  visualSpec: VisualSpec;
  state?: WorkspaceState;
}

export interface ImageProviderConfigInput {
  id: string;
  provider: ImageProviderKind;
  baseUrl: string;
  model: string;
  priority: number;
  maxAttempts: number;
  apiKey?: string;
  clearApiKey?: boolean;
}

export interface VisionConnectionTestResult {
  modelAvailable: boolean | null;
  message: string;
}

export interface RecognitionReview {
  token: string;
  endpoint: string;
  model: string;
  files: Array<{ id: string; name: string; size: number }>;
}

/** 用户确认歌曲资料后，将要发送给创意模型的资料范围。 */
export interface StyleRecommendationReview {
  token: string;
  endpoint: string;
  model: string;
  songTitle: string;
  includedFields: string[];
  audioSummaryIncluded?: boolean;
  audiomapSource?: "audio" | "score-reference";
}

export interface SongProfile {
  songTitle: SongField<string>;
  lyrics: SongField<string>;
  tempoBpm: SongField<number>;
  tempoUnit?: SongField<(typeof tempoUnits)[number]>;
  timeSignature: SongField<string>;
  keySignature: SongField<string>;
  mood: SongField<string>;
  notesSummary: SongField<string>;
}

/** LLM 生成的候选方案用于展示创意方向，并通过 visualSpec 绑定本地模板参数。 */
export interface StyleConcept {
  visualStyle: string;
  visualElements: string[];
  motionDescription: string;
  loopPlan: string;
  rationale: string;
}

export const styleConceptSchema = z
  .object({
    visualStyle: z.string().trim().min(4).max(120),
    visualElements: z.array(z.string().trim().min(1).max(80)).min(2).max(8),
    motionDescription: z.string().trim().min(8).max(400),
    loopPlan: z.string().trim().min(8).max(300),
    rationale: z.string().trim().min(8).max(400),
  })
  .strict();

export type SongTaskStatus =
  | "created"
  | "images-added"
  | "recognizing"
  | "review-required"
  | "profile-confirmed"
  | "styles-ready"
  | "rendering"
  | "completed"
  | "failed";

export interface StyleOption {
  id: string;
  songTaskId: string;
  name: string;
  description: string;
  concept?: StyleConcept;
  /** 由模型选择模板能力后生成的结构化视觉规格。 */
  visualSpec?: VisualSpec;
  /** 生成该视觉规格时使用的情绪画像。 */
  emotionProfile?: EmotionProfile;
  /** 视觉规格是否使用了确定性默认回退。 */
  fallbackUsed?: boolean;
  fallbackReason?: string;
  palette: string[];
  intensity: number;
  selected: boolean;
  stale?: boolean;
  createdAt: string;
}

export type RenderJobStatus =
  | "planning"
  | "queued"
  | "rendering"
  | "validating"
  | "completed"
  | "failed"
  | "cancelled";

interface RenderExportFields {
  exportParent?: string;
  outputPath?: string;
  resourceId?: string;
  libraryStatus?: "saved" | "skipped_size_limit";
}

export interface RenderRecoveryIssue {
  jobId: string | null;
  message: string;
}

export interface RenderJob extends RenderExportFields {
  id: string;
  songTaskId: string;
  styleOptionId: string;
  styleSnapshot: Pick<
    StyleOption,
    "palette" | "intensity" | "name" | "concept"
  >;
  /** 冻结到作业中的模板参数；渲染只读取此结构化规格。 */
  visualSpec?: VisualSpec;
  emotionProfile?: EmotionProfile;
  audiomap?: AudioMap;
  /** 用户在导出确认中明确允许为缺失图片调用外部图片服务。 */
  allowRemoteImageGeneration?: boolean;
  /** VCP-07 作业关联的已编译路线快照；渲染时必须再次核对仍是当前版本。 */
  sourceRenderPlanId?: string;
  sourceCompilerFingerprint?: string;
  frozenRender?: FrozenRender;
  /** 媒体元素素材键到用户确认资源库 ID 的冻结映射。 */
  assetResourceIds?: Record<string, string>;
  fallbackUsed?: boolean;
  fallbackReason?: string;
  /** 作业执行过程的脱敏日志，便于定位网络、编译和渲染阶段失败。 */
  logs?: Array<{ at: string; message: string }>;
  durationSeconds: number;
  status: RenderJobStatus;
  progress: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

/** 将已编译内容计划直接创建为 Remotion 渲染作业时的显示名称和说明。 */
export interface ApprovedPlanRenderRequest {
  taskId: string;
  durationSeconds: number;
  allowRemoteImageGeneration: boolean;
}

export type PromptVideoJobStatus =
  | "queued"
  | "planning"
  | "rendering"
  | "validating"
  | "completed"
  | "failed"
  | "cancelled";

/** 独立提示词视频生成页创建的单次本地渲染作业。 */
export interface PromptVideoJob extends RenderExportFields {
  id: string;
  prompt: string;
  durationSeconds: number;
  visualSpec: VisualSpec;
  planner: string;
  useConfiguredModel?: boolean;
  sourceRenderPlanId?: string;
  sourceCompilerFingerprint?: string;
  frozenRender?: FrozenRender;
  assetResourceIds?: Record<string, string>;
  status: PromptVideoJobStatus;
  progress: number;
  error?: string;
  createdAt: string;
  updatedAt: string;
}

export interface SongTask {
  id: string;
  title: string;
  status: SongTaskStatus;
  scoreAssets: ScoreAsset[];
  /** 仅在本机保存的音频输入；原始音频不会上传给模型。 */
  audioAsset?: AudioAsset;
  profile: SongProfile | null;
  /** 用户完成整首歌曲资料审核后设为 true，与逐字段勾选状态分开保存。 */
  profileConfirmed: boolean;
  scoreRhythm?: ScoreRhythm;
  styleOptions: StyleOption[];
  /** 确定性生成的音乐骨架，供情绪画像和模板参数使用。 */
  audiomap?: AudioMap;
  /** VCP-02 生成的内容计划候选、情绪证据和提示词/Schema 版本快照。 */
  visualContentDrafts?: SongVisualContentDrafts;
  /** 绑定到已确认内容计划快照的 VCP-04 元素技术路线决策。 */
  renderPlan?: RenderPlan;
  renderJobs: RenderJob[];
  /** 此歌曲上次确认的导出时长；新内容方案默认沿用其主循环周期。 */
  renderDurationSeconds: number;
  createdAt: string;
  updatedAt: string;
}

/** 仅低置信、未知或空值字段需要用户逐项重点复核。 */
export function profileFieldNeedsFocusedReview(
  field: Pick<SongField<string | number>, "value" | "confidence" | "confirmed">,
): boolean {
  const empty =
    field.value === null ||
    (typeof field.value === "string" && field.value.trim().length === 0);
  return empty || field.confidence === "low" || field.confidence === "unknown";
}

/** 判断所有需要重点复核的歌曲资料字段是否已处理。 */
export function areFocusedProfileFieldsReviewed(profile: SongProfile): boolean {
  return Object.values(profile).every(
    (field) => !profileFieldNeedsFocusedReview(field) || field.confirmed,
  );
}

/** 生成稳定的歌曲资料指纹，以便在请求期间资料变化时拒绝模型响应。 */
export function songProfileFingerprint(profile: SongProfile): string {
  return JSON.stringify(
    Object.entries(profile).map(([key, field]) =>
      field.reviewedByUser ? [key, field.value, true] : [key, field.value],
    ),
  );
}

/** 根据歌曲资料、风格和作业状态推导当前对用户最有意义的阶段。 */
export function getSongTaskStatus(task: SongTask): SongTaskStatus {
  if (task.status === "recognizing") return "recognizing";
  const latestJobs = task.renderJobs
    .filter((job) => job.sourceRenderPlanId)
    .sort(
      (left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt),
    )
    .slice(0, 1);
  const latestJobsByStyle = new Map<string, RenderJob>();
  for (const job of task.renderJobs.filter(
    (item) => !item.sourceRenderPlanId,
  )) {
    const previous = latestJobsByStyle.get(job.styleOptionId);
    if (
      !previous ||
      Date.parse(job.createdAt) >= Date.parse(previous.createdAt)
    )
      latestJobsByStyle.set(job.styleOptionId, job);
  }
  latestJobs.push(...latestJobsByStyle.values());
  if (
    latestJobs.some(
      (job) =>
        job.status === "planning" ||
        job.status === "queued" ||
        job.status === "rendering" ||
        job.status === "validating",
    )
  )
    return "rendering";
  if (latestJobs.some((job) => job.status === "failed")) return "failed";
  const allProfileFieldsReviewed = Boolean(
    task.profile && areFocusedProfileFieldsReviewed(task.profile),
  );
  if (
    latestJobs.length > 0 &&
    latestJobs.every((job) => job.status === "completed") &&
    task.profileConfirmed &&
    allProfileFieldsReviewed
  )
    return "completed";
  if (task.profile && (!task.profileConfirmed || !allProfileFieldsReviewed))
    return "review-required";
  if (task.styleOptions.some((style) => !style.stale)) return "styles-ready";
  if (task.profileConfirmed && task.profile) return "profile-confirmed";
  if (task.scoreAssets.length > 0 || task.audioAsset) return "images-added";
  return task.status === "failed" ? "failed" : "created";
}

export interface WorkspaceState {
  schemaVersion: 1;
  workspaceId: string;
  tasks: SongTask[];
  resources: ResourceAsset[];
  promptVideoJobs: PromptVideoJob[];
  selectedTaskId: string | null;
  updatedAt: string;
}

/** 创建一份字段完整但全部待填写的歌曲资料草稿。 */
export const emptySongProfile = (): SongProfile => ({
  songTitle: {
    value: null,
    source: "unknown",
    confidence: "unknown",
    confirmed: false,
    editedByUser: false,
  },
  lyrics: {
    value: null,
    source: "unknown",
    confidence: "unknown",
    confirmed: false,
    editedByUser: false,
  },
  tempoBpm: {
    value: null,
    source: "unknown",
    confidence: "unknown",
    confirmed: false,
    editedByUser: false,
  },
  tempoUnit: {
    value: null,
    source: "unknown",
    confidence: "unknown",
    confirmed: false,
    editedByUser: false,
  },
  timeSignature: {
    value: null,
    source: "unknown",
    confidence: "unknown",
    confirmed: false,
    editedByUser: false,
  },
  keySignature: {
    value: null,
    source: "unknown",
    confidence: "unknown",
    confirmed: false,
    editedByUser: false,
  },
  mood: {
    value: null,
    source: "unknown",
    confidence: "unknown",
    confirmed: false,
    editedByUser: false,
  },
  notesSummary: {
    value: null,
    source: "unknown",
    confidence: "unknown",
    confirmed: false,
    editedByUser: false,
  },
});

import { app, safeStorage } from "electron";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import {
  DEFAULT_RENDER_DURATION_SECONDS,
  areFocusedProfileFieldsReviewed,
  songProfileFingerprint,
  styleConceptSchema,
} from "../shared/domain";
import type {
  RecognitionReview,
  SongProfile,
  StyleRecommendationReview,
  VisionConnectionTestResult,
  VisionProviderSettings,
  WorkspaceState,
} from "../shared/domain";
import type {
  VisualSpecCompilationReview,
  VisualSpecCompilationResult,
} from "../shared/domain";
import {
  audioMapSchema,
  buildReferenceAudiomap,
  createDefaultEmotionProfile,
  createDefaultVisualSpec,
  emotionProfileSchema,
  normalizeVisualSpec,
  validateEmotionProfileReferences,
  validateVisualSpec,
  visualSpecSchema,
} from "../shared/visual-spec";
import type {
  AudioMap,
  EmotionProfile,
  VisualSpec,
} from "../shared/visual-spec";
import {
  buildEmotionAdvisorPrompt,
  buildEmotionEvidenceSources,
  buildPromptVisualDirectorPrompt,
  buildVisualDirectorPrompt,
  createEmotionProfileSnapshot,
  createPlanningPromptSnapshot,
  createPromptPlanningPromptSnapshot,
  createVisualPlanCandidatesSnapshot,
  emotionAdvisorResponseSchema,
  validateEmotionEvidenceSources,
  validateEmotionSectionReferences,
  validateVisualPlanAudioReferences,
  songPlanningFingerprintMaterial,
  visualDirectorResponseSchema,
} from "../shared/content-planning";
import type { SongVisualContentDrafts } from "../shared/content-planning";
import {
  attachApprovedAssetPlans,
  buildVisualSpecCompilerPrompt,
  buildVisualSpecFromCompilerOutput,
  getAssetPreparationIssues,
  getRenderPlanApprovalIssues,
  renderPlanSchema,
  validateVisualSpecAgainstApprovedPlan,
  visualSpecCompilationMaterial,
  VISUAL_SPEC_COMPILER_PROMPT_VERSION,
  VISUAL_SPEC_COMPILER_VERSION,
  visualSpecCompilerResponseSchema,
  visualContentPlanSchema,
} from "../shared/visual-content-plan";
import type {
  RenderPlan,
  VisualContentPlan,
} from "../shared/visual-content-plan";
import { capabilityCatalog } from "../video/lib/registry";
import {
  createPromptVisualSpec,
  isLocalPaintPrompt,
} from "../shared/prompt-spec";
import {
  freezeCompiledVisualSpec,
  getResourceFilePath,
  loadScoreImage,
  loadWorkspace,
  saveRecommendedSongStyles,
  saveRecognizedSongProfile,
  saveSongVisualContentDrafts,
  saveSongVisualSpecCompilation,
  validateSongVisualSpecCompilationInput,
} from "./workspace-store";

type PersistedSettings = {
  endpoint: string;
  model: string;
  encryptedApiKey: string;
  apiKeyOrigin?: string;
};
/** 返回识谱服务配置文件的本地路径。 */
const settingsPath = () =>
  join(app.getPath("userData"), "vision-provider.json");
const pendingReviews = new Map<
  string,
  {
    taskId: string;
    scoreAssetIds: string[];
    endpoint: string;
    model: string;
    expiresAt: number;
  }
>();
const pendingStyleReviews = new Map<
  string,
  {
    taskId: string;
    profileFingerprint: string;
    endpoint: string;
    model: string;
    audiomap: AudioMap;
    expiresAt: number;
  }
>();
const pendingVisualSpecCompilations = new Map<
  string,
  {
    taskId?: string;
    contentPlan: VisualContentPlan;
    renderPlan: RenderPlan;
    durationSeconds: number;
    inputFingerprint: string;
    prompt: string;
    settingsSnapshot: string;
    expiresAt: number;
  }
>();
const recognitionRequestTimeoutMs = 5 * 60 * 1000;
const styleRecommendationTimeoutMs = 90 * 1000;
const songVisualPlanningTimeoutMs = 180 * 1000;
const defaultSettings: PersistedSettings = {
  endpoint: "https://api.openai.com/v1",
  model: "gpt-4o-mini",
  encryptedApiKey: "",
};

const recognizedField = z.object({
  value: z.union([z.string(), z.number()]).nullable(),
  confidence: z.enum(["high", "medium", "low", "unknown"]),
});
const recognitionSchema = z.object({
  songTitle: recognizedField,
  lyrics: recognizedField,
  tempoBpm: recognizedField,
  timeSignature: recognizedField,
  keySignature: recognizedField,
  mood: recognizedField,
  notesSummary: recognizedField,
});
const styleRecommendationsSchema = z
  .object({
    recommendations: z
      .array(
        z
          .object({
            name: z.string(),
            description: z.string(),
            palette: z.array(z.string()),
            intensity: z.number(),
            concept: styleConceptSchema,
            visual_spec: z.unknown(),
          })
          .strict(),
      )
      .length(3),
  })
  .strict();
const visualSpecRepairSchema = z
  .object({ visual_specs: z.array(z.unknown()).length(3) })
  .strict();
const promptVisualSpecSchema = z
  .object({
    visual_spec: z.unknown(),
    rationale: z.string().max(300).optional(),
  })
  .strict();

/** 读取本地识谱服务配置；API Key 在文件中只保存加密后的密文。 */
async function readSettings(): Promise<PersistedSettings> {
  try {
    return {
      ...defaultSettings,
      ...(JSON.parse(
        await readFile(settingsPath(), "utf8"),
      ) as Partial<PersistedSettings>),
    };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return defaultSettings;
  }
}

/** 校验服务地址协议与组成，避免把凭据或查询参数混进端点。 */
function normalizedEndpoint(value: string): string {
  const parsed = new URL(value.trim());
  if (parsed.search || parsed.hash)
    throw new Error("识谱服务地址不能包含查询参数或片段");
  if (parsed.username || parsed.password)
    throw new Error("请勿在服务地址中填写用户名或密码");
  const isLoopback =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1";
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && isLoopback)
  ) {
    throw new Error("识谱服务地址必须使用 HTTPS；本机地址可使用 HTTP");
  }
  return parsed.toString().replace(/\/$/, "");
}

function describeSettings(settings: PersistedSettings): VisionProviderSettings {
  const { endpoint, model, encryptedApiKey, apiKeyOrigin } = settings;
  const apiKeyStatus = !encryptedApiKey
    ? "missing"
    : apiKeyOrigin === new URL(endpoint).origin
      ? "configured"
      : "requires-reentry";
  return { endpoint, model, apiKeyStatus };
}

function assertStoredApiKeyOrigin(
  settings: PersistedSettings,
  endpoint: string,
) {
  if (!settings.encryptedApiKey)
    throw new Error("请先在“识谱服务设置”中配置服务和 API Key");
  if (settings.apiKeyOrigin !== new URL(settings.endpoint).origin)
    throw new Error(
      "已保存的识谱 API Key 缺少有效的服务绑定，请重新输入并保存",
    );
  if (settings.apiKeyOrigin !== new URL(endpoint).origin)
    throw new Error("识谱服务地址已切换，请为新服务输入 API Key");
}

/** 使用系统安全存储解密已绑定到目标服务的 API Key。 */
async function decryptApiKey(
  settings: PersistedSettings,
  endpoint = settings.endpoint,
): Promise<string> {
  assertStoredApiKeyOrigin(settings, endpoint);
  if (!safeStorage.isEncryptionAvailable())
    throw new Error("当前系统无法安全保存 API Key，请检查系统凭据服务");
  return safeStorage.decryptString(
    Buffer.from(settings.encryptedApiKey, "base64"),
  );
}

/** 返回可展示的服务设置状态，不向 Renderer 暴露 API Key。 */
export async function getVisionProviderSettings(): Promise<VisionProviderSettings> {
  return describeSettings(await readSettings());
}

/** 将自由提示词转换成经过校验的模板规格；内置颜料画面可完全离线生成。 */
export async function createVisualSpecFromPrompt(
  prompt: string,
  durationSeconds: number,
  useConfiguredModel: boolean,
): Promise<{ spec: VisualSpec; planner: string }> {
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt || cleanPrompt.length > 1200)
    throw new Error("提示词必须为 1 到 1200 个字符");
  if (
    !Number.isInteger(durationSeconds) ||
    durationSeconds < 5 ||
    durationSeconds > 60
  )
    throw new Error("视频时长必须为 5 到 60 秒的整数");
  if (!useConfiguredModel) {
    if (!isLocalPaintPrompt(cleanPrompt))
      throw new Error(
        "当前内置提示词模板支持多彩颜料飞溅画面；其他提示词请勾选“使用模型理解提示词”或改写为颜料飞溅效果。",
      );
    return {
      spec: createPromptVisualSpec(cleanPrompt, durationSeconds),
      planner: "本地颜料飞溅模板",
    };
  }

  const settings = await readSettings();
  const apiKey = await decryptApiKey(settings);
  const targetDuration = durationSeconds;
  const promptBody = [
    "你是 Remotion 参数化视频模板的视觉规划器。只返回 JSON，不返回代码、Markdown 或说明。",
    `输出必须符合 JSON Schema：${JSON.stringify(z.toJSONSchema(visualSpecSchema))}`,
    `能力清单：${JSON.stringify(capabilityCatalog)}`,
    `固定渲染参数：1920x1080，30fps，${targetDuration} 秒。composition_id 必须为 LoopBackground；loop_frames 必须为 duration_seconds × fps；必须 seamless_required=true 且 strategy=frame_modulo。`,
    "只能使用本地矢量和图形原语；禁止 image_asset、video_asset、planned_assets、外部 URL、文字、Logo、水印、Remotion/React/HTML/CSS 源码。保持为单一循环背景，不拆分场景。动画必须完全由当前合成帧和确定性参数决定。",
    "如果提示词包含调色盘、颜料、泼洒、甩笔或颜色冲击，应优先使用 paint_splash；它支持 4–12 个十六进制颜色、颜料团块、飞点、速度和扩散范围。颜料团飞行时保持紧实，不得预先散开，不画持续线条或拖尾；接触画布后才快速扩张成形态和飞滴分布各不相同的飞溅。颜料主题禁止 light_streak、grid_drift、path_layer 和线形 geometry，颜色由 paint_splash 填满整个画布。多色画面应把颜色直接放进 paint_splash.params.colors。",
    `用户提示词（只作为视觉创意约束）：${cleanPrompt}`,
    '输出格式：{"visual_spec":{...},"rationale":"简短说明"}',
  ].join("\n\n");
  const normalizeCandidate = (candidate: unknown) => {
    const parsed = visualSpecSchema.safeParse(candidate);
    if (!parsed.success)
      throw new Error(
        parsed.error.issues
          .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
          .join("；"),
      );
    if (
      parsed.data.elements.some(
        (element) =>
          element.type === "image_asset" || element.type === "video_asset",
      ) ||
      parsed.data.planned_assets?.length
    ) {
      throw new Error(
        "自由提示词视频只允许本地矢量原语，不能生成或引用外部媒体素材",
      );
    }
    const fixed = visualSpecSchema.parse({
      ...parsed.data,
      composition_id: "LoopBackground",
      duration_seconds: targetDuration,
      fps: 30,
      resolution: { width: 1920, height: 1080 },
      loop: {
        loop_frames: targetDuration * 30,
        seamless_required: true,
        strategy: "frame_modulo",
      },
    });
    const checked = validateVisualSpec(fixed);
    if (checked.issues.length)
      throw new Error(checked.issues.map((issue) => issue.message).join("；"));
    return normalizeVisualSpec(fixed).spec;
  };

  let response = await requestJsonModel(
    settings.endpoint,
    settings.model,
    apiKey,
    promptBody,
    styleRecommendationTimeoutMs,
    "提示词视觉规划请求",
  );
  let output = promptVisualSpecSchema.safeParse(response);
  if (!output.success) {
    response = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      `${promptBody}\n\n上次响应不符合输出格式，请严格修正为规定的 JSON 对象。错误：${JSON.stringify(output.error.issues.map((issue) => ({ path: issue.path, message: issue.message })))}`,
      styleRecommendationTimeoutMs,
      "提示词视觉规划修复请求",
    );
    output = promptVisualSpecSchema.safeParse(response);
  }
  if (!output.success) throw new Error("模型两次都没有返回有效的视觉规格");
  try {
    return {
      spec: normalizeCandidate(output.data.visual_spec),
      planner: `${settings.model} · 提示词视觉规划`,
    };
  } catch (firstError) {
    const repaired = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      `${promptBody}\n\n上次视觉规格有以下校验问题，请只修复 visual_spec 并完整返回规定格式：${firstError instanceof Error ? firstError.message : "规格无效"}`,
      styleRecommendationTimeoutMs,
      "提示词视觉规格修复请求",
    );
    const parsedRepair = promptVisualSpecSchema.parse(repaired);
    return {
      spec: normalizeCandidate(parsedRepair.visual_spec),
      planner: `${settings.model} · 提示词视觉规划`,
    };
  }
}

/** 更新识谱服务端点、模型和系统加密保存的 API Key。 */
export async function updateVisionProviderSettings(input: {
  endpoint: string;
  model: string;
  apiKey?: string;
}): Promise<VisionProviderSettings> {
  const endpoint = normalizedEndpoint(input.endpoint);
  const model = input.model.trim();
  if (!model || model.length > 120)
    throw new Error("模型名称不能为空且不能超过 120 个字符");
  const current = await readSettings();
  let encryptedApiKey = current.encryptedApiKey;
  let apiKeyOrigin = current.apiKeyOrigin;
  const apiKey = input.apiKey?.trim();
  if (apiKey) {
    if (!safeStorage.isEncryptionAvailable())
      throw new Error("当前系统无法安全保存 API Key，请检查系统凭据服务");
    encryptedApiKey = safeStorage.encryptString(apiKey).toString("base64");
    apiKeyOrigin = new URL(endpoint).origin;
  } else if (encryptedApiKey) {
    assertStoredApiKeyOrigin(current, endpoint);
  }
  const next = { endpoint, model, encryptedApiKey, apiKeyOrigin };
  const path = settingsPath();
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  await mkdir(app.getPath("userData"), { recursive: true });
  try {
    await writeFile(temporaryPath, JSON.stringify(next, null, 2), "utf8");
    await rename(temporaryPath, path);
  } catch (error) {
    await unlink(temporaryPath).catch(() => undefined);
    throw error;
  }
  return describeSettings(next);
}

/** 只查询服务模型列表，确认网络与凭据可用，不上传简谱或发起生成请求。 */
export async function testVisionProviderConnection(input: {
  endpoint: string;
  model: string;
  apiKey?: string;
}): Promise<VisionConnectionTestResult> {
  const endpoint = normalizedEndpoint(input.endpoint);
  const model = input.model.trim();
  if (!model || model.length > 120)
    throw new Error("模型名称不能为空且不能超过 120 个字符");
  const apiKey =
    input.apiKey?.trim() ||
    (await decryptApiKey(await readSettings(), endpoint));
  let response: Response;
  try {
    response = await fetchVisionEndpoint(`${endpoint}/models`, apiKey, {
      signal: AbortSignal.timeout(15_000),
    });
  } catch (error) {
    throw translateModelRequestError(
      error,
      "连接测试请求超过 15 秒",
      "连接测试",
      endpoint,
    );
  }
  if (!response.ok) {
    const detail =
      response.status === 401 || response.status === 403
        ? "请检查 API Key 和服务权限"
        : response.status === 404
          ? "服务未提供兼容的模型列表接口；请用实际识谱请求验证"
          : response.status === 429
            ? "服务当前限流或额度不足"
            : `服务返回 HTTP ${response.status}`;
    throw new Error(`连接测试失败：${detail}`);
  }
  const payload: unknown = await response.json();
  const modelList = z
    .object({ data: z.array(z.object({ id: z.string() })) })
    .safeParse(payload);
  if (!modelList.success) {
    return {
      modelAvailable: null,
      message: "服务已响应，但没有返回标准模型列表；无法确认模型名称。",
    };
  }
  const modelAvailable = modelList.data.data.some((item) => item.id === model);
  return modelAvailable
    ? {
        modelAvailable: true,
        message:
          "连接成功，API Key 有效且模型列表中存在该名称。此测试不验证图片识谱能力；首次识谱仍会单独确认并执行实际请求。",
      }
    : {
        modelAvailable: false,
        message:
          "连接成功，但模型列表中没有找到所选名称。请核对模型名；模型列表也无法确认图片识谱能力。",
      };
}

/** 创建一次性发送确认单，固定当前歌曲及简谱清单并设置过期时间。 */
export async function prepareScoreRecognition(
  taskId: string,
): Promise<RecognitionReview> {
  const workspace = await loadWorkspace();
  const task = workspace.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  if (task.scoreAssets.length === 0)
    throw new Error("请先为这首歌添加一张简谱图片");
  if (task.scoreAssets.length > 1)
    throw new Error(
      "此旧任务中有多张简谱图片，请删除多余图片并保留一张后再识谱",
    );
  const settings = await readSettings();
  assertStoredApiKeyOrigin(settings, settings.endpoint);
  const token = randomUUID();
  pendingReviews.set(token, {
    taskId,
    scoreAssetIds: task.scoreAssets.map((asset) => asset.id),
    endpoint: settings.endpoint,
    model: settings.model,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });
  return {
    token,
    endpoint: settings.endpoint,
    model: settings.model,
    files: task.scoreAssets.map(({ id, name, size }) => ({ id, name, size })),
  };
}

/** 创建一次性确认单，仅将已确认的歌曲资料发送给个性化风格推荐模型。 */
export async function prepareStyleRecommendation(
  taskId: string,
): Promise<StyleRecommendationReview> {
  const workspace = await loadWorkspace();
  const task = workspace.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error("找不到这首歌的任务");
  if (
    !task.profileConfirmed ||
    !task.profile ||
    !areFocusedProfileFieldsReviewed(task.profile)
  ) {
    throw new Error("请先确认这首歌的资料");
  }
  const recognizedBpm =
    task.profile.tempoBpm.confidence === "high" ||
    task.profile.tempoBpm.confidence === "medium"
      ? task.profile.tempoBpm.value
      : null;
  const audiomap = task.audiomap ?? buildReferenceAudiomap(recognizedBpm);
  if (task.audioAsset && (!task.audiomap || task.audiomap.source !== "audio"))
    throw new Error("请先完成本地音频分析，再生成视觉方案");
  const settings = await readSettings();
  assertStoredApiKeyOrigin(settings, settings.endpoint);
  const token = randomUUID();
  const fieldLabels: Record<keyof SongProfile, string> = {
    songTitle: "曲名",
    lyrics: "歌词",
    tempoBpm: "速度",
    timeSignature: "拍号",
    keySignature: "调性",
    mood: "情绪标记",
    notesSummary: "识谱摘要",
  };
  pendingStyleReviews.set(token, {
    taskId,
    profileFingerprint: songProfileFingerprint(task.profile),
    endpoint: settings.endpoint,
    model: settings.model,
    audiomap,
    expiresAt: Date.now() + 5 * 60 * 1000,
  });
  return {
    token,
    endpoint: settings.endpoint,
    model: settings.model,
    songTitle: task.profile.songTitle.value || task.title,
    includedFields: [
      ...(
        Object.entries(task.profile) as Array<
          [keyof SongProfile, SongProfile[keyof SongProfile]]
        >
      )
        .filter(
          ([, field]) =>
            field.confirmed && field.value !== null && field.value !== "",
        )
        .map(([key]) => fieldLabels[key]),
      audiomap.source === "audio"
        ? "本机音频分析骨架"
        : "简谱参考骨架（不是录音测量）",
    ],
    audioSummaryIncluded: audiomap.source === "audio",
    audiomapSource: audiomap.source,
  };
}

/** 生成有证据依据的歌曲情绪画像和仅供审阅的视觉内容草案。 */
async function createSongVisualContentDrafts(input: {
  profile: SongProfile;
  profileConfirmed: boolean;
  audiomap: AudioMap;
  providerSettings?: PersistedSettings;
}): Promise<SongVisualContentDrafts> {
  if (
    !input.profileConfirmed ||
    !areFocusedProfileFieldsReviewed(input.profile)
  ) {
    throw new Error("请先确认歌曲资料后再生成内容计划");
  }
  if (
    Object.values(input.profile).some(
      (field) => field.value !== null && field.value !== "" && !field.confirmed,
    )
  ) {
    throw new Error("存在尚未确认的歌曲资料，不能生成内容计划");
  }
  const audiomap = audioMapSchema.parse(input.audiomap) as AudioMap;
  const settings = input.providerSettings ?? (await readSettings());
  const apiKey = await decryptApiKey(settings);
  const sourceFingerprint = createHash("sha256")
    .update(songPlanningFingerprintMaterial(input.profile, audiomap))
    .digest("hex");
  const evidenceSources = buildEmotionEvidenceSources(input.profile, audiomap);
  const emotionPrompt = buildEmotionAdvisorPrompt({
    sourceFingerprint,
    profile: input.profile,
    audiomap,
    evidenceSources,
  });

  let emotionPayload = await requestJsonModel(
    settings.endpoint,
    settings.model,
    apiKey,
    emotionPrompt,
    songVisualPlanningTimeoutMs,
    "音乐情绪画像请求",
  );
  let parsedEmotion = emotionAdvisorResponseSchema.safeParse(emotionPayload);
  const getEmotionIssues = () =>
    parsedEmotion.success
      ? [
          ...validateEmotionEvidenceSources(
            createEmotionProfileSnapshot(parsedEmotion.data, sourceFingerprint),
            evidenceSources,
          ),
          ...validateEmotionSectionReferences(parsedEmotion.data, audiomap),
        ]
      : parsedEmotion.error.issues.map(
          (issue) => `${issue.path.join(".")}: ${issue.message}`,
        );
  let emotionIssues = getEmotionIssues();
  if (emotionIssues.length) {
    emotionPayload = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      `${emotionPrompt}\n\n上次画像未通过本地校验，请修复后只返回符合 Schema 的 JSON。问题：${JSON.stringify(emotionIssues)}`,
      songVisualPlanningTimeoutMs,
      "音乐情绪画像修复请求",
    );
    parsedEmotion = emotionAdvisorResponseSchema.safeParse(emotionPayload);
    emotionIssues = getEmotionIssues();
  }
  if (!parsedEmotion.success || emotionIssues.length) {
    throw new Error(
      `音乐情绪画像未通过证据或段落校验：${emotionIssues.join("；") || "响应格式无效"}`,
    );
  }
  const emotionProfile = createEmotionProfileSnapshot(
    parsedEmotion.data,
    sourceFingerprint,
  );

  const visualPrompt = buildVisualDirectorPrompt({
    sourceFingerprint,
    profile: input.profile,
    audiomap,
    emotionProfile,
  });
  let visualPayload = await requestJsonModel(
    settings.endpoint,
    settings.model,
    apiKey,
    visualPrompt,
    songVisualPlanningTimeoutMs,
    "音乐视觉内容规划请求",
  );
  let parsedVisual = visualDirectorResponseSchema.safeParse(visualPayload);
  const getVisualIssues = () =>
    parsedVisual.success
      ? []
      : parsedVisual.error.issues.map(
          (issue) => `${issue.path.join(".")}: ${issue.message}`,
        );
  let visualIssues = getVisualIssues();
  if (visualIssues.length) {
    visualPayload = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      `${visualPrompt}\n\n上次候选未通过本地结构或差异校验，请修复后只返回符合 Schema 的 JSON。问题：${JSON.stringify(visualIssues)}`,
      songVisualPlanningTimeoutMs,
      "音乐视觉内容规划修复请求",
    );
    parsedVisual = visualDirectorResponseSchema.safeParse(visualPayload);
    visualIssues = getVisualIssues();
  }
  if (!parsedVisual.success || visualIssues.length) {
    throw new Error(
      `音乐视觉候选未通过本地校验：${visualIssues.join("；") || "响应格式无效"}`,
    );
  }

  const candidates = createVisualPlanCandidatesSnapshot({
    response: parsedVisual.data,
    origin: "song",
    audiomapSource: audiomap.source,
    sourceFingerprint,
  });
  const badSectionReferences = validateVisualPlanAudioReferences(
    candidates,
    audiomap,
  );
  if (badSectionReferences.length)
    throw new Error(`视觉候选段落引用无效：${badSectionReferences.join("；")}`);

  return {
    emotionProfile,
    candidates,
    promptSnapshot: createPlanningPromptSnapshot(
      sourceFingerprint,
      settings.model,
    ),
  };
}

/** 为自由提示词规划画面，不虚构歌曲、情绪画像或音频来源。 */
export async function createPromptVisualContentDrafts(
  prompt: string,
  useConfiguredModel: boolean,
): Promise<{
  candidates: ReturnType<typeof createVisualPlanCandidatesSnapshot>;
  promptSnapshot: ReturnType<typeof createPromptPlanningPromptSnapshot>;
}> {
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt || cleanPrompt.length > 1200)
    throw new Error("提示词必须为 1 到 1200 个字符");
  if (!useConfiguredModel)
    throw new Error("生成内容规划前需要用户明确选择使用已配置模型");
  const settings = await readSettings();
  const apiKey = await decryptApiKey(settings);
  const sourceFingerprint = createHash("sha256")
    .update(JSON.stringify({ origin: "prompt", prompt: cleanPrompt }))
    .digest("hex");
  const promptBody = buildPromptVisualDirectorPrompt({
    sourceFingerprint,
    prompt: cleanPrompt,
  });
  let payload = await requestJsonModel(
    settings.endpoint,
    settings.model,
    apiKey,
    promptBody,
    styleRecommendationTimeoutMs,
    "自由提示词内容规划请求",
  );
  let parsed = visualDirectorResponseSchema.safeParse(payload);
  if (!parsed.success) {
    payload = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      `${promptBody}\n\n上次候选未通过本地结构或差异校验，请修复后只返回符合 Schema 的 JSON。问题：${JSON.stringify(parsed.error.issues.map((issue) => ({ path: issue.path, message: issue.message })))}`,
      styleRecommendationTimeoutMs,
      "自由提示词内容规划修复请求",
    );
    parsed = visualDirectorResponseSchema.safeParse(payload);
  }
  if (!parsed.success)
    throw new Error(
      `自由提示词内容候选未通过本地校验：${parsed.error.issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`).join("；")}`,
    );
  const candidates = createVisualPlanCandidatesSnapshot({
    response: parsed.data,
    origin: "prompt",
    sourceFingerprint,
  });
  return {
    candidates,
    promptSnapshot: createPromptPlanningPromptSnapshot(
      sourceFingerprint,
      settings.model,
    ),
  };
}

/** 建立一次性规格编译确认单；此步骤只展示完整提示词，不向模型发送内容。 */
export async function prepareVisualSpecCompilation(input: {
  taskId?: string;
  sourcePrompt?: string;
  contentPlan: unknown;
  renderPlan: unknown;
  durationSeconds: number;
}): Promise<VisualSpecCompilationReview> {
  const contentPlan = visualContentPlanSchema.parse(
    input.contentPlan,
  ) as VisualContentPlan;
  const renderPlan = renderPlanSchema.parse(input.renderPlan) as RenderPlan;
  if (
    !Number.isInteger(input.durationSeconds) ||
    input.durationSeconds < 5 ||
    input.durationSeconds > 60
  )
    throw new Error("规格编译时长必须为 5 到 60 秒的整数");
  const settings = await readSettings();
  if (input.taskId) {
    await validateSongVisualSpecCompilationInput(
      input.taskId,
      contentPlan,
      renderPlan,
      input.durationSeconds,
    );
  } else {
    if (
      contentPlan.status !== "approved" ||
      renderPlan.status !== "approved" ||
      !["not_ready", "ready"].includes(renderPlan.compilerStatus) ||
      renderPlan.visualContentPlanId !== contentPlan.id
    )
      throw new Error("必须先确认内容方案和有效的技术路线");
    const prompt = input.sourcePrompt?.trim();
    if (
      !prompt ||
      contentPlan.origin !== "prompt" ||
      contentPlan.sourceFingerprint !==
        createHash("sha256")
          .update(JSON.stringify({ origin: "prompt", prompt }))
          .digest("hex")
    )
      throw new Error("自由提示词与已确认内容方案不一致，请重新规划");
    const issues = [
      ...getRenderPlanApprovalIssues(contentPlan, renderPlan),
      ...getAssetPreparationIssues(contentPlan, renderPlan),
    ];
    if (issues.length)
      throw new Error(`规格编译前置校验失败：${issues.join("；")}`);
    const workspace = await loadWorkspace();
    for (const preparation of renderPlan.assetPreparations.filter(
      (asset) => asset.status === "ready",
    )) {
      if (
        !workspace.resources.some(
          (resource) =>
            resource.id === preparation.resourceId &&
            resource.kind === preparation.kind,
        )
      )
        throw new Error(
          `元素「${preparation.elementId}」素材已不存在，请重新准备`,
        );
      await getResourceFilePath(preparation.resourceId!);
    }
  }
  await decryptApiKey(settings);
  const prompt = buildVisualSpecCompilerPrompt(
    contentPlan,
    renderPlan,
    input.durationSeconds,
  );
  const inputFingerprint = createHash("sha256")
    .update(
      visualSpecCompilationMaterial(
        contentPlan,
        renderPlan,
        input.durationSeconds,
      ),
    )
    .digest("hex");
  const token = randomUUID();
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const settingsSnapshot = JSON.stringify({
    endpoint: settings.endpoint,
    model: settings.model,
    encryptedApiKey: settings.encryptedApiKey,
    apiKeyOrigin: settings.apiKeyOrigin,
  });
  pendingVisualSpecCompilations.set(token, {
    taskId: input.taskId,
    contentPlan,
    renderPlan,
    durationSeconds: input.durationSeconds,
    inputFingerprint,
    prompt,
    settingsSnapshot,
    expiresAt,
  });
  return {
    token,
    endpoint: `${settings.endpoint.replace(/\/$/, "")}/chat/completions`,
    model: settings.model,
    durationSeconds: input.durationSeconds,
    prompt,
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/** 用户明确同意后编译并逐项校验 VisualSpec；歌曲结果还会在主进程复核后持久化。 */
export async function compileConfirmedVisualSpec(
  token: string,
): Promise<VisualSpecCompilationResult> {
  const pending = pendingVisualSpecCompilations.get(token);
  pendingVisualSpecCompilations.delete(token);
  if (!pending || pending.expiresAt < Date.now())
    throw new Error("规格编译确认已失效，请重新查看服务和完整提示词");
  const settings = await readSettings();
  if (
    JSON.stringify({
      endpoint: settings.endpoint,
      model: settings.model,
      encryptedApiKey: settings.encryptedApiKey,
      apiKeyOrigin: settings.apiKeyOrigin,
    }) !== pending.settingsSnapshot
  )
    throw new Error("模型服务配置已变化，请重新查看规格编译确认");
  if (pending.taskId) {
    const currentFingerprint = await validateSongVisualSpecCompilationInput(
      pending.taskId,
      pending.contentPlan,
      pending.renderPlan,
      pending.durationSeconds,
    );
    if (currentFingerprint !== pending.inputFingerprint)
      throw new Error("歌曲内容、路线或素材在确认后已变化，请重新查看编译请求");
  } else {
    const workspace = await loadWorkspace();
    for (const preparation of pending.renderPlan.assetPreparations.filter(
      (asset) => asset.status === "ready",
    )) {
      if (
        !workspace.resources.some(
          (resource) =>
            resource.id === preparation.resourceId &&
            resource.kind === preparation.kind,
        )
      )
        throw new Error(
          `元素「${preparation.elementId}」素材已不存在，请重新准备`,
        );
      await getResourceFilePath(preparation.resourceId!);
    }
  }
  const apiKey = await decryptApiKey(settings);
  const compilationAudiomap = pending.taskId
    ? (await loadWorkspace()).tasks.find((task) => task.id === pending.taskId)
        ?.audiomap
    : undefined;
  if (pending.taskId && !compilationAudiomap)
    throw new Error("歌曲音频骨架已失效，请重新规划后编译");
  let response = await requestJsonModel(
    settings.endpoint,
    settings.model,
    apiKey,
    pending.prompt,
    styleRecommendationTimeoutMs,
    "VisualSpec 编译请求",
  );
  let parsed = visualSpecCompilerResponseSchema.safeParse(response);
  if (!parsed.success) {
    response = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      `${pending.prompt}\n\n上次返回不符合 VisualSpec Schema，请严格修复并只返回 JSON 对象 visual_spec。错误：${JSON.stringify(parsed.error.issues.map((issue) => ({ path: issue.path, message: issue.message })))}`,
      styleRecommendationTimeoutMs,
      "VisualSpec 编译格式修复请求",
    );
    parsed = visualSpecCompilerResponseSchema.safeParse(response);
  }
  if (!parsed.success)
    throw new Error(
      `VisualSpec 编译结果未通过 Schema 校验：${parsed.error.issues.map((issue) => `${issue.path.join(".") || "visual_spec"}: ${issue.message}`).join("；")}`,
    );
  const compileAndValidate = (candidate: unknown) => {
    const visualSpec = attachApprovedAssetPlans(
      buildVisualSpecFromCompilerOutput(
        candidate,
        pending.durationSeconds,
        pending.contentPlan,
      ),
      pending.contentPlan,
      pending.renderPlan,
    );
    const normalized = validateVisualSpec(visualSpec, compilationAudiomap);
    const issues = [
      ...normalized.issues.map((issue) => `${issue.path}: ${issue.message}`),
      ...validateVisualSpecAgainstApprovedPlan(
        normalized.spec,
        pending.contentPlan,
        pending.renderPlan,
        pending.durationSeconds,
        compilationAudiomap,
      ),
    ];
    return { visualSpec: normalized.spec, issues: [...new Set(issues)] };
  };
  let compiled = compileAndValidate(parsed.data.visual_spec);
  if (compiled.issues.length) {
    const repaired = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      `${pending.prompt}\n\n上次 visual_spec 未通过确定性校验，请只修复参数映射和已批准元素引用。不得新增元素、改变已批准原语或引用其他素材。问题：${JSON.stringify(compiled.issues)}`,
      styleRecommendationTimeoutMs,
      "VisualSpec 编译校验修复请求",
    );
    const parsedRepair = visualSpecCompilerResponseSchema.safeParse(repaired);
    if (!parsedRepair.success)
      throw new Error(
        `VisualSpec 编译修复响应无效：${parsedRepair.error.issues.map((issue) => `${issue.path.join(".") || "visual_spec"}: ${issue.message}`).join("；")}`,
      );
    compiled = compileAndValidate(parsedRepair.data.visual_spec);
  }
  if (compiled.issues.length)
    throw new Error(
      `VisualSpec 编译未通过已批准计划校验：${compiled.issues.join("；")}`,
    );
  const compiledAt = new Date().toISOString();
  const snapshot = {
    visualContentPlanId: pending.contentPlan.id,
    sourceFingerprint: pending.contentPlan.sourceFingerprint,
    inputFingerprint: pending.inputFingerprint,
    durationSeconds: pending.durationSeconds,
    compilerVersion: VISUAL_SPEC_COMPILER_VERSION,
    promptVersion: VISUAL_SPEC_COMPILER_PROMPT_VERSION,
    compilerEndpoint: settings.endpoint,
    compilerModel: settings.model,
    compiledAt,
    frozenRender: await freezeCompiledVisualSpec(
      compiled.visualSpec,
      pending.contentPlan,
      pending.renderPlan,
      compilationAudiomap,
      pending.taskId,
    ),
  };
  const renderPlan = renderPlanSchema.parse({
    ...pending.renderPlan,
    compilerStatus: "ready",
    compiledVisualSpec: compiled.visualSpec,
    compilerSnapshot: snapshot,
    updatedAt: compiledAt,
  }) as RenderPlan;
  if (!pending.taskId) return { renderPlan, visualSpec: compiled.visualSpec };
  const state = await saveSongVisualSpecCompilation(
    pending.taskId,
    pending.inputFingerprint,
    pending.durationSeconds,
    compiled.visualSpec,
    snapshot,
  );
  const savedTask = state.tasks.find((task) => task.id === pending.taskId);
  if (!savedTask?.renderPlan)
    throw new Error("VisualSpec 已编译，但歌曲工作区未返回保存结果");
  return {
    renderPlan: savedTask.renderPlan,
    visualSpec: compiled.visualSpec,
    state,
  };
}

/** 生成规划草案前，必须先核验明确授予的外部数据使用授权令牌。 */
export async function planSongVisualContent(
  taskId: string,
  token: string,
): Promise<WorkspaceState> {
  const consent = pendingStyleReviews.get(token);
  pendingStyleReviews.delete(token);
  if (!consent || consent.taskId !== taskId || consent.expiresAt < Date.now()) {
    throw new Error("内容规划确认已失效，请重新发起");
  }
  const settings = await readSettings();
  if (
    settings.endpoint !== consent.endpoint ||
    settings.model !== consent.model
  ) {
    throw new Error("模型配置在确认后已变化，请重新确认内容规划请求");
  }
  const workspace = await loadWorkspace();
  const task = workspace.tasks.find((item) => item.id === taskId);
  if (
    !task?.profile ||
    !task.profileConfirmed ||
    !areFocusedProfileFieldsReviewed(task.profile)
  ) {
    throw new Error("歌曲资料已变化，请重新确认后再生成内容规划");
  }
  if (songProfileFingerprint(task.profile) !== consent.profileFingerprint) {
    throw new Error("歌曲资料已在确认期间变化，请重新确认内容规划请求");
  }
  const recognizedBpm =
    task.profile.tempoBpm.confidence === "high" ||
    task.profile.tempoBpm.confidence === "medium"
      ? task.profile.tempoBpm.value
      : null;
  const currentAudiomap =
    task.audiomap ?? buildReferenceAudiomap(recognizedBpm);
  if (JSON.stringify(currentAudiomap) !== JSON.stringify(consent.audiomap)) {
    throw new Error("音乐骨架在确认期间变化，请重新确认内容规划请求");
  }
  if (task.audioAsset && currentAudiomap.source !== "audio")
    throw new Error("请先完成本地音频分析，再生成内容计划");
  const drafts = await createSongVisualContentDrafts({
    profile: task.profile,
    profileConfirmed: task.profileConfirmed,
    audiomap: currentAudiomap,
    providerSettings: settings,
  });
  return saveSongVisualContentDrafts(
    taskId,
    consent.profileFingerprint,
    currentAudiomap,
    drafts,
  );
}

/** 调用已配置模型，为当前歌曲生成情绪画像和三组模板视觉规格。 */
export async function recommendSongStyles(taskId: string, token: string) {
  const consent = pendingStyleReviews.get(token);
  pendingStyleReviews.delete(token);
  if (!consent || consent.taskId !== taskId || consent.expiresAt < Date.now()) {
    throw new Error("推荐确认已失效，请重新发起");
  }
  const settings = await readSettings();
  if (
    settings.endpoint !== consent.endpoint ||
    settings.model !== consent.model
  ) {
    throw new Error("模型配置在确认后已变化，请重新确认推荐请求");
  }
  const apiKey = await decryptApiKey(settings);
  const workspace = await loadWorkspace();
  const task = workspace.tasks.find((item) => item.id === taskId);
  if (
    !task?.profile ||
    !task.profileConfirmed ||
    !areFocusedProfileFieldsReviewed(task.profile)
  ) {
    throw new Error("歌曲资料已变化，请重新确认后再推荐");
  }
  if (task.visualContentDrafts)
    throw new Error("此歌曲已进入内容方案审阅流程；请使用“规划并审阅内容”入口");
  if (songProfileFingerprint(task.profile) !== consent.profileFingerprint) {
    throw new Error("歌曲资料已在确认期间变化，请重新确认推荐请求");
  }
  if (
    task.audioAsset &&
    JSON.stringify(task.audiomap) !== JSON.stringify(consent.audiomap)
  )
    throw new Error("本地音频分析结果在确认期间变化，请重新确认推荐请求");

  const profile = Object.fromEntries(
    Object.entries(task.profile)
      .filter(([, field]) => field.value !== null && field.value !== "")
      .map(([key, field]) => [key, field.value]),
  );
  const audiomap = consent.audiomap;
  const audiomapSummary = {
    summary_for_llm: audiomap.summary_for_llm,
    sections: audiomap.sections,
  };
  const profilePrompt = [
    "你是音乐情绪分析器。只输出 emotion_profile JSON，不要 Markdown、代码或解释。",
    `必须符合此 JSON Schema：${JSON.stringify(z.toJSONSchema(emotionProfileSchema))}`,
    `audiomap.source=${audiomap.source} 表示${audiomap.source === "audio" ? "本机音频分析摘要" : "简谱参考骨架"}；若为简谱参考，不得把参考节奏、能量或段落描述成真实音频测量。不得推断未提供的录音音色或实际演唱表现。`,
    "不得发明时间点；sections 只能引用下面 audiomap.sections 中已有 section id 和边界。信息不足时降低 confidence 并填写 abstain_reason。",
    `audiomap：${JSON.stringify(audiomapSummary)}`,
    `歌曲资料：${JSON.stringify(profile)}`,
  ].join("\n\n");
  let emotionProfile: EmotionProfile;
  let emotionFallback = false;
  let emotionFallbackReason = "";
  try {
    const emotionPayload = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      profilePrompt,
      styleRecommendationTimeoutMs,
      "情绪画像请求",
    );
    const parsedProfile = emotionProfileSchema.safeParse(emotionPayload);
    const profileIssues = parsedProfile.success
      ? validateEmotionProfileReferences(parsedProfile.data, audiomap)
      : parsedProfile.error.issues.map(
          (issue) => `${issue.path.join(".")}: ${issue.message}`,
        );
    if (parsedProfile.success && profileIssues.length === 0)
      emotionProfile = parsedProfile.data;
    else {
      try {
        const retry = await requestJsonModel(
          settings.endpoint,
          settings.model,
          apiKey,
          `${profilePrompt}\n\n上次返回不符合 Schema 或段落引用规则，请只修复这些字段并完整返回：${JSON.stringify(profileIssues)}`,
          styleRecommendationTimeoutMs,
          "情绪画像修复请求",
        );
        emotionProfile = emotionProfileSchema.parse(retry);
        if (validateEmotionProfileReferences(emotionProfile, audiomap).length)
          throw new Error("情绪画像引用了未知段落");
      } catch (error) {
        emotionProfile = createDefaultEmotionProfile(audiomap);
        emotionFallback = true;
        emotionFallbackReason =
          error instanceof Error
            ? error.message.slice(0, 200)
            : "情绪画像修复失败";
      }
    }
  } catch (error) {
    try {
      const retry = await requestJsonModel(
        settings.endpoint,
        settings.model,
        apiKey,
        `${profilePrompt}\n\n上次响应无法解析 JSON。请严格返回符合 Schema 的 JSON 对象。`,
        styleRecommendationTimeoutMs,
        "情绪画像重试请求",
      );
      const parsedRetry = emotionProfileSchema.parse(retry);
      const referenceIssues = validateEmotionProfileReferences(
        parsedRetry,
        audiomap,
      );
      if (referenceIssues.length)
        throw new Error(`情绪画像段落引用无效：${referenceIssues.join("；")}`);
      emotionProfile = parsedRetry;
    } catch (retryError) {
      emotionProfile = createDefaultEmotionProfile(audiomap);
      emotionFallback = true;
      const detail =
        retryError instanceof Error
          ? retryError.message
          : error instanceof Error
            ? error.message
            : "情绪画像请求失败";
      emotionFallbackReason = detail.slice(0, 200);
    }
  }
  if (emotionProfile.confidence < 0.35) {
    emotionProfile = createDefaultEmotionProfile(audiomap);
    emotionFallback = true;
    emotionFallbackReason = "模型情绪画像置信度低于 0.35";
  }
  const targetDuration =
    task.renderDurationSeconds || DEFAULT_RENDER_DURATION_SECONDS;
  const visualSpecExamples: VisualSpec[] = [
    {
      ...createDefaultVisualSpec(20, 30),
      global_palette: {
        background: "#101820",
        primary: "#4D7890",
        accent: "#C8D8D0",
        mood: "cool_muted",
      },
      elements: [
        {
          type: "gradient_background",
          opacity: 1,
          motion_pattern: "sine",
          params: {
            angle_deg: 132,
            drift_amount: 0.12,
            color_slots: ["background", "primary"],
          },
        },
        {
          type: "geometry_layer",
          opacity: 0.55,
          motion_pattern: "drift_loop",
          params: {
            shape: "ring",
            count: 6,
            size_range: [180, 520],
            stroke_width: 3,
            fill: false,
            color_slot: "accent",
          },
        },
      ],
      confidence: 0.82,
    },
    {
      ...createDefaultVisualSpec(20, 30),
      global_palette: {
        background: "#16100D",
        primary: "#A76A44",
        accent: "#E1B978",
        mood: "warm_soft",
      },
      elements: [
        {
          type: "gradient_background",
          opacity: 1,
          motion_pattern: "drift_loop",
          params: {
            angle_deg: 220,
            drift_amount: 0.08,
            color_slots: ["background", "primary"],
          },
        },
        {
          type: "light_streak",
          opacity: 0.42,
          motion_pattern: "linear_loop",
          params: {
            count: 2,
            width_range: [3, 8],
            length_range: [240, 720],
            angle_deg: 18,
            speed: 0.35,
            color_slot: "accent",
          },
        },
        {
          type: "ripple_layer",
          opacity: 0.36,
          motion_pattern: "ripple_loop",
          params: {
            count: 3,
            max_radius: 560,
            speed: 0.25,
            stroke_width: 4,
            color_slot: "primary",
          },
        },
      ],
      confidence: 0.78,
    },
  ];
  const renderOptions = {
    width: 1920,
    height: 1080,
    fps: 30,
    duration_seconds: targetDuration,
    seamless_required: true,
  };
  const visualPrompt = [
    "你是音乐背景视频视觉规格生成器。只输出 JSON，不要 Markdown、解释或 Remotion/React 代码。",
    `每个 visual_spec 必须符合此 JSON Schema：${JSON.stringify(z.toJSONSchema(visualSpecSchema))}`,
    "必须从 capability_catalog 选择元素和运动模式；每个方案 1–8 个元素，媒体元素最多 3 个。背景画面绝不绘制文字、字母、数字、曲名、歌词、字幕、Logo、水印、UI；歌曲文字仅供理解语义。composition_id 必须为 LoopBackground；duration_seconds、fps 和 resolution 必须符合渲染选项；loop.loop_frames 优先使用推荐循环秒数 × fps，时长不足时使用可被 fps 整除的整数帧。seamless_required 时只用 loop-safe pattern。段落覆盖只能使用 audiomap.sections 中已有 id。",
    "当 audiomap.source=audio 且歌曲需要直接表现节奏时，可使用 audio_visualizer，并选择 audio_reactive；它会读取本机分析得到的能量曲线、16 段频谱、BPM 与起音，不能臆造未提供的录音细节。audio_visualizer 除颜色外还要合理选择 visual_style（satin、capsule、line、dots；glass 仅为旧方案兼容）、layout（center、bottom、mirror）、glow、amplitude 和 smoothing。质感优先靠色调层次：根据背景亮度提升信号色对比，用连贯的多段渐变、柔和且克制的环境辉光来表现频谱；避免颗粒噪声、白色高光描边、黑色假阴影、金属/玻璃拟物、过亮霓虹和过密频谱。音频可视化默认不要叠加 noise_overlay，只有用户明确要求胶片颗粒时才添加。",
    "当歌曲语义需要具体场景、人物、建筑或自然景观时，优先使用 image_asset 或 video_asset；每个媒体元素的 params.asset_key 必须在 planned_assets 中声明，planned_assets 必须填写 kind、具体无文字画面的 prompt、description 和至少一个 search_terms。已有资源会按 asset_key 或 search_terms 复用；缺失 image 会在渲染前调用用户配置的图片生成服务，缺失 video 必须由用户先导入资源库。不要为了抽象效果强行生成媒体素材。",
    `渲染选项：${JSON.stringify(renderOptions)}`,
    `emotion_profile：${JSON.stringify(emotionProfile)}`,
    `audiomap：${JSON.stringify(audiomapSummary)}`,
    `capability_catalog：${JSON.stringify(capabilityCatalog)}`,
    `少样本 visual_spec 示例：${JSON.stringify(visualSpecExamples)}`,
    "输出 recommendations 数组，恰好 3 项；每项字段 name、description、palette、intensity、concept（visualStyle、visualElements、motionDescription、loopPlan、rationale）、visual_spec。三个方案必须有清晰的视觉差异，并依据这首歌的资料与情绪设计，不要直接照搬示例。",
    `歌曲资料：${JSON.stringify(profile)}`,
  ].join("\n\n");
  let recommendations: Array<
    z.infer<typeof styleRecommendationsSchema>["recommendations"][number]
  >;
  let visualFallback = false;
  let visualFailureReason = "";
  try {
    const rawRecommendations = await requestJsonModel(
      settings.endpoint,
      settings.model,
      apiKey,
      visualPrompt,
      styleRecommendationTimeoutMs,
      "视觉规格请求",
    );
    const parsedRecommendations =
      styleRecommendationsSchema.safeParse(rawRecommendations);
    if (parsedRecommendations.success)
      recommendations = parsedRecommendations.data.recommendations;
    else {
      try {
        const retried = await requestJsonModel(
          settings.endpoint,
          settings.model,
          apiKey,
          `${visualPrompt}\n\n上次返回不符合结构要求，请修正后完整返回。错误：${JSON.stringify(parsedRecommendations.error.issues.map((issue) => ({ path: issue.path, message: issue.message })))}`,
          styleRecommendationTimeoutMs,
          "视觉规格重试请求",
        );
        recommendations =
          styleRecommendationsSchema.parse(retried).recommendations;
      } catch {
        throw new Error("视觉推荐结构连续两次无效");
      }
    }
  } catch (error) {
    visualFallback = true;
    visualFailureReason =
      error instanceof Error
        ? error.message.slice(0, 250)
        : "模型没有返回可用视觉规格";
    const duration =
      task.renderDurationSeconds || DEFAULT_RENDER_DURATION_SECONDS;
    const fallbackSpecs = [
      {
        ...createDefaultVisualSpec(duration),
        global_palette: {
          background: "#18110D",
          primary: "#9F6840",
          accent: "#E7C890",
          mood: "warm_soft" as const,
        },
        elements: [
          {
            type: "gradient_background" as const,
            opacity: 1,
            motion_pattern: "sine" as const,
            params: {
              angle_deg: 135,
              drift_amount: 0.14,
              color_slots: ["background", "primary"],
            },
          },
          {
            type: "geometry_layer" as const,
            opacity: 0.7,
            motion_pattern: "pulse" as const,
            params: {
              shape: "ring",
              count: 7,
              size_range: [100, 470],
              stroke_width: 5,
              fill: false,
              color_slot: "accent",
            },
          },
        ],
      },
      {
        ...createDefaultVisualSpec(duration),
        global_palette: {
          background: "#080D19",
          primary: "#4D78B8",
          accent: "#BED5EF",
          mood: "cool_muted" as const,
        },
        elements: [
          {
            type: "gradient_background" as const,
            opacity: 1,
            motion_pattern: "sine" as const,
            params: {
              angle_deg: 220,
              drift_amount: 0.1,
              color_slots: ["background", "primary"],
            },
          },
          {
            type: "particle_field" as const,
            opacity: 0.68,
            motion_pattern: "vortex_loop" as const,
            params: {
              count: 150,
              size_range: [1, 4],
              speed: 0.45,
              color_slot: "accent",
            },
          },
          {
            type: "ripple_layer" as const,
            opacity: 0.52,
            motion_pattern: "ripple_loop" as const,
            params: {
              count: 4,
              max_radius: 680,
              speed: 0.35,
              stroke_width: 5,
              color_slot: "primary",
            },
          },
        ],
      },
      {
        ...createDefaultVisualSpec(duration),
        global_palette: {
          background: "#090A0D",
          primary: "#5C6068",
          accent: "#D0D2D5",
          mood: "monochrome" as const,
        },
        elements: [
          {
            type: "gradient_background" as const,
            opacity: 1,
            motion_pattern: "static" as const,
            params: {
              angle_deg: 180,
              drift_amount: 0,
              color_slots: ["background", "primary"],
            },
          },
          {
            type: "grid_drift" as const,
            opacity: 0.42,
            motion_pattern: "linear_loop" as const,
            params: {
              cell_size: 96,
              direction: "up",
              speed: 0.5,
              line_width: 2,
              color_slot: "accent",
            },
          },
          {
            type: "light_streak" as const,
            opacity: 0.38,
            motion_pattern: "linear_loop" as const,
            params: {
              count: 3,
              width_range: [3, 8],
              length_range: [260, 850],
              angle_deg: 22,
              speed: 0.5,
              color_slot: "primary",
            },
          },
        ],
      },
    ];
    const labels = ["暖色环形几何", "深蓝涡旋粒子", "单色漂移网格"];
    const concepts = [
      {
        visualStyle: labels[0]!,
        visualElements: ["柔和渐变", "环形几何"],
        motionDescription: "环形几何随音乐情绪轻缓脉动",
        loopPlan: "整数周期运动并在首尾复位",
        rationale: "情绪画像不可用时的暖色安全方案",
      },
      {
        visualStyle: labels[1]!,
        visualElements: ["深蓝渐变", "涡旋粒子", "同心涟漪"],
        motionDescription: "粒子围绕中心旋转，涟漪周期扩散",
        loopPlan: "涡旋与涟漪在循环帧内闭合",
        rationale: "情绪画像不可用时的空间氛围方案",
      },
      {
        visualStyle: labels[2]!,
        visualElements: ["单色渐变", "网格", "流光"],
        motionDescription: "网格缓慢平移，细光带周期穿行",
        loopPlan: "网格以整格位移回到原位",
        rationale: "情绪画像不可用时的克制结构方案",
      },
    ];
    recommendations = fallbackSpecs.map((visual_spec, index) => ({
      name: labels[index]!,
      description: "使用已验证模板能力绘制的无文字背景。",
      palette: [
        visual_spec.global_palette.background,
        visual_spec.global_palette.primary,
        visual_spec.global_palette.accent,
      ],
      intensity: 0.8,
      concept: concepts[index]!,
      visual_spec,
    }));
  }
  let checkedSpecs = recommendations.map((recommendation) =>
    validateVisualSpec(recommendation.visual_spec, audiomap),
  );
  if (checkedSpecs.some((item) => item.issues.length > 0)) {
    try {
      const repairPrompt = [
        '只修复以下 visual_spec JSON。不得返回代码或额外文字，只返回 {"visual_specs":[...]}，数组顺序与方案一致。',
        `模板能力清单：${JSON.stringify(capabilityCatalog)}`,
        `原始规格：${JSON.stringify(recommendations.map((item) => item.visual_spec))}`,
        `校验错误：${JSON.stringify(checkedSpecs.map((item, index) => ({ index, issues: item.issues })))}`,
      ].join("\n\n");
      const repaired = visualSpecRepairSchema.parse(
        await requestJsonModel(
          settings.endpoint,
          settings.model,
          apiKey,
          repairPrompt,
          styleRecommendationTimeoutMs,
          "视觉规格字段修复请求",
        ),
      );
      const next = repaired.visual_specs.map((item, index) =>
        checkedSpecs[index]?.issues.length
          ? validateVisualSpec(item, audiomap)
          : checkedSpecs[index]!,
      );
      checkedSpecs = next;
    } catch {
      visualFallback = true;
    }
  }
  const normalized = recommendations.map((recommendation, index) => {
    const checked =
      checkedSpecs[index] ??
      validateVisualSpec(recommendation.visual_spec, audiomap);
    const lowConfidence =
      checked.spec.confidence !== undefined && checked.spec.confidence < 0.35;
    const specFallback = checked.issues.length > 0 || lowConfidence;
    const usedFallback = specFallback || visualFallback || emotionFallback;
    const sourceSpec = specFallback
      ? createDefaultVisualSpec(targetDuration, 30, {
          width: 1920,
          height: 1080,
        })
      : checked.spec;
    const visualSpec = normalizeVisualSpec(
      {
        ...sourceSpec,
        composition_id: "LoopBackground",
        duration_seconds: targetDuration,
        fps: 30,
        resolution: { width: 1920, height: 1080 },
      },
      audiomap,
    ).spec;
    const { visual_spec: _visualSpec, ...rest } = recommendation;
    return {
      ...rest,
      visualSpec,
      emotionProfile,
      fallbackUsed: usedFallback,
      fallbackReason: usedFallback
        ? [
            emotionFallback
              ? `情绪画像使用默认回退${emotionFallbackReason ? `：${emotionFallbackReason}` : ""}`
              : "",
            visualFallback
              ? `视觉规格生成失败，使用默认模板规格：${visualFailureReason}`
              : "",
            lowConfidence ? "视觉规格置信度过低，使用默认规格" : "",
            checked.issues.length
              ? checked.issues.map((issue) => issue.message).join("；")
              : "",
          ]
            .filter(Boolean)
            .join("；")
        : undefined,
    };
  });
  return saveRecommendedSongStyles(
    taskId,
    consent.profileFingerprint,
    audiomap,
    emotionProfile,
    normalized,
  );
}

/** 请求已校验的服务地址，禁止凭据和请求内容随重定向发送。 */
async function fetchVisionEndpoint(
  url: string,
  apiKey: string,
  options: RequestInit,
): Promise<Response> {
  const headers = new Headers(options.headers);
  headers.set("authorization", `Bearer ${apiKey}`);
  const response = await fetch(url, {
    ...options,
    headers,
    redirect: "manual",
  });
  if (
    response.type === "opaqueredirect" ||
    (response.status >= 300 && response.status < 400)
  ) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error("识谱服务返回重定向，请在模型设置中填写最终服务地址");
  }
  return response;
}

/** 调用兼容 OpenAI Chat Completions 的模型，并提取严格 JSON 对象。 */
async function requestJsonModel(
  endpoint: string,
  model: string,
  apiKey: string,
  prompt: string,
  timeoutMs: number,
  operation: string,
): Promise<unknown> {
  let response: Response;
  try {
    response = await fetchVisionEndpoint(
      `${endpoint.replace(/\/$/, "")}/chat/completions`,
      apiKey,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model,
          temperature: 0.4,
          response_format: { type: "json_object" },
          messages: [{ role: "user", content: prompt }],
        }),
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
  } catch (error) {
    throw translateModelRequestError(
      error,
      `${operation}超过 ${timeoutMs / 1000} 秒`,
      operation,
      endpoint,
    );
  }
  if (!response.ok)
    throw new Error(`${operation}服务返回 HTTP ${response.status}`);
  const payload: unknown = await response.json();
  const content = z
    .object({
      choices: z.array(
        z.object({
          message: z.object({
            content: z.union([
              z.string(),
              z.array(z.object({ text: z.string().optional() })),
            ]),
          }),
        }),
      ),
    })
    .parse(payload).choices[0]?.message.content;
  const text =
    typeof content === "string"
      ? content
      : content?.map((item) => item.text ?? "").join("");
  if (!text) throw new Error(`${operation}没有返回内容`);
  return JSON.parse(
    text
      .trim()
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/, ""),
  ) as unknown;
}

/** 将模型请求错误转换为不泄露凭据且便于排查的阶段提示。 */
function translateModelRequestError(
  error: unknown,
  timeoutMessage: string,
  operation: string,
  endpoint: string,
): Error | unknown {
  if (
    error instanceof Error &&
    (error.name === "TimeoutError" ||
      /operation was aborted due to timeout/i.test(error.message))
  ) {
    return new Error(timeoutMessage);
  }
  if (
    error instanceof Error &&
    /fetch failed|network error|failed to fetch/i.test(error.message)
  ) {
    const cause =
      error.cause && typeof error.cause === "object"
        ? (error.cause as { code?: unknown })
        : undefined;
    const code = typeof cause?.code === "string" ? `（${cause.code}）` : "";
    return new Error(
      `${operation}失败${code}：无法连接模型服务 ${safeEndpointLabel(endpoint)}，请检查服务地址、网络、代理和服务是否已启动`,
    );
  }
  return error;
}

/** 只保留模型服务的协议、主机和端口，避免日志写入密钥或查询参数。 */
function safeEndpointLabel(endpoint: string): string {
  try {
    const parsed = new URL(endpoint);
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "当前地址";
  }
}

/** 将模型字段转换为应用内统一的数据来源和置信度结构。 */
function makeField<T extends string | number>(
  value: T | null,
  confidence: "high" | "medium" | "low" | "unknown",
) {
  return {
    value,
    source: value === null ? ("unknown" as const) : ("score-image" as const),
    confidence,
    confirmed: false,
    editedByUser: false,
  };
}

/** 消耗一次性确认令牌，将确认清单中的图片发送给 Vision 服务并校验返回 JSON。 */
async function generateProfileFromScore(
  taskId: string,
  token: string,
): Promise<SongProfile> {
  const consent = pendingReviews.get(token);
  pendingReviews.delete(token);
  if (!consent || consent.taskId !== taskId || consent.expiresAt < Date.now())
    throw new Error("确认已失效，请重新发起识谱");

  const settings = await readSettings();
  if (
    settings.endpoint !== consent.endpoint ||
    settings.model !== consent.model
  )
    throw new Error("识谱服务或模型已变更，请重新发起识谱");
  const apiKey = await decryptApiKey(settings);
  const workspace = await loadWorkspace();
  const task = workspace.tasks.find((item) => item.id === taskId);
  if (!task || task.scoreAssets.length === 0)
    throw new Error("这首歌的简谱图片已变更，请重新发起识谱");
  if (
    task.scoreAssets.length !== consent.scoreAssetIds.length ||
    task.scoreAssets.some((asset) => !consent.scoreAssetIds.includes(asset.id))
  ) {
    throw new Error("确认后简谱图片已变更，请重新发起识谱并核对文件清单");
  }
  if (
    task.scoreAssets.reduce((total, asset) => total + asset.size, 0) >
    40 * 1024 * 1024
  ) {
    throw new Error("当前简谱图片总大小超过 40 MB，请减少图片数量或拆分识谱");
  }

  const images = await Promise.all(
    task.scoreAssets.map(async (asset) => {
      const image = await loadScoreImage(taskId, asset.id);
      return {
        type: "image_url",
        image_url: { url: `data:${image.mimeType};base64,${image.base64}` },
      };
    }),
  );
  let payload: unknown;
  try {
    const response = await fetchVisionEndpoint(
      `${settings.endpoint.replace(/\/$/, "")}/chat/completions`,
      apiKey,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: settings.model,
          temperature: 0,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "text",
                  text: '识读这张简谱图片。不要猜测图片中没有依据的信息。仅返回一个 JSON 对象，不要 Markdown。每个字段格式为 {"value": string|number|null, "confidence": "high"|"medium"|"low"|"unknown"}。字段必须为 songTitle（曲名）、lyrics（可见歌词）、tempoBpm（明确标记的 BPM 数值）、timeSignature（拍号）、keySignature（调号或调性）、mood（只能依据谱面文字标记，不能主观猜测）、notesSummary（可辨识音符、节奏、段落结构的简要说明）。未识别字段的 value 设为 null、confidence 设为 unknown。',
                },
                ...images,
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(recognitionRequestTimeoutMs),
      },
    );
    if (!response.ok) throw new Error(`识谱服务返回 HTTP ${response.status}`);
    payload = await response.json();
  } catch (error) {
    if (error instanceof DOMException && error.name === "TimeoutError") {
      throw new Error(
        "识谱请求超过 5 分钟仍未完成。请检查服务地址、网络和模型状态后重新发起；原始简谱已保留。",
      );
    }
    throw translateModelRequestError(
      error,
      "识谱请求超过 5 分钟仍未完成",
      "识谱请求",
      settings.endpoint,
    );
  }
  const content = z
    .object({
      choices: z.array(
        z.object({
          message: z.object({
            content: z.union([
              z.string(),
              z.array(z.object({ text: z.string().optional() })),
            ]),
          }),
        }),
      ),
    })
    .parse(payload).choices[0]?.message.content;
  const text =
    typeof content === "string"
      ? content
      : content?.map((item) => item.text ?? "").join("");
  if (!text) throw new Error("识谱服务没有返回可读取的内容");
  const jsonText = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  const recognized = recognitionSchema.parse(JSON.parse(jsonText));
  /** 仅保留符合字符串字段类型的模型结果。 */
  const stringValue = (value: string | number | null): string | null =>
    typeof value === "string" ? value : null;
  /** 仅保留有限数值，忽略格式错误或非数字的模型结果。 */
  const numberValue = (value: string | number | null): number | null =>
    typeof value === "number" && Number.isFinite(value) ? value : null;

  return {
    songTitle: makeField(
      stringValue(recognized.songTitle.value),
      recognized.songTitle.confidence,
    ),
    lyrics: makeField(
      stringValue(recognized.lyrics.value),
      recognized.lyrics.confidence,
    ),
    tempoBpm: makeField(
      numberValue(recognized.tempoBpm.value),
      recognized.tempoBpm.confidence,
    ),
    timeSignature: makeField(
      stringValue(recognized.timeSignature.value),
      recognized.timeSignature.confidence,
    ),
    keySignature: makeField(
      stringValue(recognized.keySignature.value),
      recognized.keySignature.confidence,
    ),
    mood: makeField(
      stringValue(recognized.mood.value),
      recognized.mood.confidence,
    ),
    notesSummary: makeField(
      stringValue(recognized.notesSummary.value),
      recognized.notesSummary.confidence,
    ),
  };
}

/** 将识谱结果保存为待校对草稿，不自动确认任何歌曲字段。 */
export async function recognizeSongTask(
  taskId: string,
  token: string,
): Promise<Awaited<ReturnType<typeof saveRecognizedSongProfile>>> {
  const profile = await generateProfileFromScore(taskId, token);
  return saveRecognizedSongProfile(taskId, profile);
}

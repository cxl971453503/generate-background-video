import { app, safeStorage } from "electron";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import type {
  ImageAssetGenerationReview,
  ImageProviderConfigInput,
  ImageProviderKind,
  ImageProviderSettings,
  ResourceAsset,
} from "../shared/domain";
import type { VisualSpec } from "../shared/visual-spec";
import type { RenderTiming } from "../shared/loop-timing";
import { fingerprintFile } from "./frozen-render";
import {
  assetKeyForElement,
  getRenderPlanApprovalIssues,
  renderPlanSchema,
  visualContentPlanSchema,
} from "../shared/visual-content-plan";
import type {
  RenderPlan,
  VisualContentPlan,
} from "../shared/visual-content-plan";
import {
  findResourceByAssetKey,
  findResourceBySearchTerms,
  getPinnedResource,
  getResourceFilePath,
  loadWorkspace,
  saveGeneratedImage,
} from "./workspace-store";
import { getResourceUrl } from "./asset-server";

type PersistedProvider = Omit<
  ImageProviderConfigInput,
  "apiKey" | "clearApiKey"
> & { encryptedApiKey: string };
type PersistedImageSettings = { providers: PersistedProvider[] };
type ImageGenerationLog = (message: string) => Promise<void> | void;
const settingsPath = () => join(app.getPath("userData"), "image-provider.json");
const defaultSettings: PersistedImageSettings = { providers: [] };
const generationInFlight = new Map<string, Promise<ResourceAsset>>();
const pendingAssetReviews = new Map<
  string,
  {
    elementId: string;
    assetKey: string;
    prompt: string;
    description: string;
    providersSnapshot: string;
    taskId?: string;
    contentPlanId: string;
    contentPlanSnapshot: string;
    renderPlanId: string;
    renderPlanSnapshot: string;
    expiresAt: number;
  }
>();
const imagePolicy =
  "\n\n请使用 16:9 横向构图，适合作为音乐背景视频素材；只生成无文字、无字母、无数字、无 Logo 或水印的画面。";

function endpointFor(provider: PersistedProvider): string {
  return provider.provider === "openai"
    ? `${provider.baseUrl}/images/generations`
    : `${provider.baseUrl}/${provider.model
        .split("/")
        .map((part) => encodeURIComponent(part).replaceAll("%40", "@"))
        .join("/")}`;
}

function publicProviderSnapshot(provider: PersistedProvider) {
  return {
    provider: provider.provider,
    endpoint: endpointFor(provider),
    model: provider.model,
    priority: provider.priority,
    maxAttempts: provider.maxAttempts,
  };
}

/** 读取本地图片生成服务配置，API Key 只保存系统加密后的密文。 */
async function readSettings(): Promise<PersistedImageSettings> {
  try {
    const parsed = JSON.parse(
      await readFile(settingsPath(), "utf8"),
    ) as Partial<PersistedImageSettings>;
    if (!Array.isArray(parsed.providers)) return defaultSettings;
    return { providers: parsed.providers };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return defaultSettings;
  }
}

/** 校验图片生成服务地址，拒绝把凭据混入 URL。 */
function normalizedBaseUrl(value: string): string {
  if (!value.trim()) throw new Error("请填写图片生成服务 Base URL");
  let parsed: URL;
  try {
    parsed = new URL(value.trim());
  } catch {
    throw new Error("图片生成服务 Base URL 格式无效");
  }
  const isLoopback =
    parsed.hostname === "localhost" ||
    parsed.hostname === "127.0.0.1" ||
    parsed.hostname === "::1";
  if (
    parsed.protocol !== "https:" &&
    !(parsed.protocol === "http:" && isLoopback)
  )
    throw new Error("图片生成服务地址必须使用 HTTPS；本机服务可使用 HTTP");
  if (parsed.search || parsed.hash || parsed.username || parsed.password)
    throw new Error("图片生成服务地址不能包含查询参数、片段或用户名密码");
  return parsed.toString().replace(/\/$/, "");
}

/** 解密图片生成服务 API Key，明文只在请求期间存在。 */
function decryptApiKey(provider: PersistedProvider): string {
  if (!provider.encryptedApiKey) throw new Error("该图片服务尚未配置 API Key");
  if (!safeStorage.isEncryptionAvailable())
    throw new Error("当前系统无法安全读取图片生成 API Key");
  return safeStorage.decryptString(
    Buffer.from(provider.encryptedApiKey, "base64"),
  );
}

/** 返回图片生成服务的非敏感配置状态。 */
export async function getImageProviderSettings(): Promise<ImageProviderSettings> {
  const settings = await readSettings();
  return {
    providers: settings.providers
      .map(
        ({
          id,
          provider,
          baseUrl,
          model,
          priority,
          maxAttempts,
          encryptedApiKey,
        }) => ({
          id,
          provider,
          baseUrl,
          model,
          priority,
          maxAttempts,
          apiKeyConfigured: Boolean(encryptedApiKey),
        }),
      )
      .sort((left, right) => left.priority - right.priority),
  };
}

/** 保存多组图片生成配置、失败重试次数和优先级，并加密保留 API Key。 */
export async function updateImageProviderSettings(
  input: ImageProviderConfigInput[],
): Promise<ImageProviderSettings> {
  if (!Array.isArray(input) || input.length > 10)
    throw new Error("图片生成服务最多配置 10 个");
  const current = await readSettings();
  const existing = new Map(
    current.providers.map((provider) => [provider.id, provider]),
  );
  const ids = new Set<string>();
  const providers = input
    .map((entry) => {
      if (
        !entry ||
        typeof entry.id !== "string" ||
        !/^[a-zA-Z0-9_-]{8,80}$/.test(entry.id) ||
        ids.has(entry.id)
      )
        throw new Error("图片生成服务 ID 无效或重复");
      ids.add(entry.id);
      if (entry.provider !== "openai" && entry.provider !== "cloudflare")
        throw new Error("图片生成服务类型无效");
      const baseUrl = normalizedBaseUrl(entry.baseUrl);
      const model = entry.model.trim();
      if (!model || model.length > 180)
        throw new Error("图片模型名称不能为空且不能超过 180 个字符");
      if (
        !Number.isInteger(entry.priority) ||
        entry.priority < 1 ||
        entry.priority > 1000
      )
        throw new Error("图片生成服务优先级需为 1 到 1000 的整数");
      if (
        !Number.isInteger(entry.maxAttempts) ||
        entry.maxAttempts < 1 ||
        entry.maxAttempts > 10
      )
        throw new Error("每个图片服务的失败尝试次数需为 1 到 10 次");
      if (
        entry.provider === "cloudflare" &&
        !new URL(baseUrl).pathname.toLowerCase().endsWith("/ai/run")
      )
        throw new Error("Cloudflare Base URL 必须填写到 /ai/run 路径");
      const priority = entry.priority;
      const previous = existing.get(entry.id);
      let encryptedApiKey = entry.clearApiKey
        ? ""
        : (previous?.encryptedApiKey ?? "");
      const apiKey = entry.apiKey?.trim();
      if (apiKey) {
        if (!safeStorage.isEncryptionAvailable())
          throw new Error("当前系统无法安全保存图片生成 API Key");
        encryptedApiKey = safeStorage.encryptString(apiKey).toString("base64");
      }
      if (!encryptedApiKey && !entry.clearApiKey)
        throw new Error(
          `${entry.provider === "openai" ? "OpenAI" : "Cloudflare"} 图片服务请填写 API Key`,
        );
      return {
        id: entry.id,
        provider: entry.provider,
        baseUrl,
        model,
        priority,
        maxAttempts: entry.maxAttempts,
        encryptedApiKey,
      };
    })
    .sort((left, right) => left.priority - right.priority);
  const priorities = new Set<number>();
  for (const provider of providers) {
    if (priorities.has(provider.priority))
      throw new Error("图片生成服务优先级不能重复");
    priorities.add(provider.priority);
  }
  const next = { providers };
  await mkdir(app.getPath("userData"), { recursive: true });
  await writeFile(settingsPath(), JSON.stringify(next, null, 2), "utf8");
  return {
    providers: providers.map(
      ({
        id,
        provider,
        baseUrl,
        model,
        priority,
        maxAttempts,
        encryptedApiKey,
      }) => ({
        id,
        provider,
        baseUrl,
        model,
        priority,
        maxAttempts,
        apiKeyConfigured: Boolean(encryptedApiKey),
      }),
    ),
  };
}

/** 通过 HTTPS 下载图片地址，避免将 API Key 转发给图片托管站点。 */
async function downloadImage(url: string): Promise<Buffer> {
  if (new URL(url).protocol !== "https:")
    throw new Error("图片生成服务返回了不安全的图片下载地址");
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`图片下载失败：HTTP ${response.status}`);
  return Buffer.from(await response.arrayBuffer());
}

/** 确认服务返回的是 PNG、JPEG 或 WebP 图片内容。 */
function assertSupportedImage(bytes: Buffer): Buffer {
  const isPng =
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  const isJpeg =
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;
  const isWebp =
    bytes.length >= 12 &&
    bytes.toString("ascii", 0, 4) === "RIFF" &&
    bytes.toString("ascii", 8, 12) === "WEBP";
  if (!isPng && !isJpeg && !isWebp)
    throw new Error("图片生成服务未返回有效的 PNG、JPG 或 WebP 图片");
  return bytes;
}

/** 从 OpenAI 或 Cloudflare 响应中提取图片二进制数据。 */
async function readGeneratedImage(
  response: Response,
  provider: ImageProviderKind,
): Promise<Buffer> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("json"))
    return assertSupportedImage(Buffer.from(await response.arrayBuffer()));
  const payload: unknown = await response.json();
  if (provider === "openai") {
    const parsed = z
      .object({
        data: z
          .array(
            z
              .object({
                b64_json: z.string().optional(),
                url: z.string().url().optional(),
              })
              .passthrough(),
          )
          .min(1),
      })
      .safeParse(payload);
    if (!parsed.success)
      throw new Error("OpenAI 图片生成服务返回的数据格式无法识别");
    const item = parsed.data.data[0]!;
    if (item.b64_json)
      return assertSupportedImage(Buffer.from(item.b64_json, "base64"));
    if (item.url) return assertSupportedImage(await downloadImage(item.url));
    throw new Error("OpenAI 图片生成服务未返回图片内容");
  }
  const parsed = z
    .object({
      result: z
        .object({
          image: z.string().optional(),
          url: z.string().url().optional(),
        })
        .passthrough()
        .optional(),
      success: z.boolean().optional(),
      errors: z
        .array(z.object({ message: z.string() }).passthrough())
        .optional(),
    })
    .passthrough()
    .safeParse(payload);
  if (!parsed.success)
    throw new Error("Cloudflare 图片生成服务返回的数据格式无法识别");
  if (parsed.data.success === false)
    throw new Error(
      parsed.data.errors?.map((item) => item.message).join("；") ||
        "Cloudflare 图片生成失败",
    );
  const result = parsed.data.result;
  if (result?.image) {
    const base64 = result.image.replace(
      /^data:image\/[a-zA-Z0-9.+-]+;base64,/,
      "",
    );
    return assertSupportedImage(Buffer.from(base64, "base64"));
  }
  if (result?.url) return assertSupportedImage(await downloadImage(result.url));
  throw new Error("Cloudflare 图片生成服务未返回图片内容");
}

/** 根据服务类型构造图片请求，并将服务端错误限制为不含凭据的短文本。 */
async function requestGeneratedImage(
  provider: PersistedProvider,
  prompt: string,
): Promise<Buffer> {
  const apiKey = decryptApiKey(provider);
  const endpoint = endpointFor(provider);
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(
        provider.provider === "openai"
          ? { model: provider.model, prompt, n: 1 }
          : { prompt },
      ),
      signal: AbortSignal.timeout(180_000),
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.name === "TimeoutError" || error.name === "AbortError")
    )
      throw new Error("图片生成请求超过 3 分钟或已中止");
    const message =
      error instanceof Error
        ? error.message.replaceAll(apiKey, "[已隐藏]")
        : "网络错误";
    throw new Error(`图片生成请求失败：${message}`);
  }
  if (!response.ok) {
    const detail = (await response.text().catch(() => ""))
      .replaceAll(apiKey, "[已隐藏]")
      .slice(0, 260);
    throw new Error(
      `${provider.provider === "openai" ? "OpenAI" : "Cloudflare"} 图片服务返回 HTTP ${response.status}${detail ? `：${detail}` : ""}`,
    );
  }
  try {
    return await readGeneratedImage(response, provider.provider);
  } catch (error) {
    const message =
      error instanceof Error
        ? error.message.replaceAll(apiKey, "[已隐藏]")
        : "图片响应无法识别";
    throw new Error(message);
  }
}

/** 按优先级依次尝试图片服务，单个服务达到失败上限后切换到下一个。 */
async function generateWithFallback(
  assetKey: string,
  prompt: string,
  description: string,
  log: ImageGenerationLog,
  promptIncludesPolicy = false,
): Promise<ResourceAsset> {
  const existing = await findResourceByAssetKey(assetKey, "image");
  if (existing) return existing;
  const settings = await readSettings();
  const configured = settings.providers
    .filter((provider) => provider.encryptedApiKey)
    .sort((left, right) => left.priority - right.priority);
  if (configured.length === 0)
    throw new Error(
      "没有可用的图片生成服务，请在模型设置中配置 OpenAI 或 Cloudflare API Key，或导入匹配的本地图片",
    );
  const submittedPrompt = promptIncludesPolicy
    ? prompt
    : `${prompt}${imagePolicy}`;
  const failures: string[] = [];
  for (
    let providerIndex = 0;
    providerIndex < configured.length;
    providerIndex++
  ) {
    const provider = configured[providerIndex]!;
    let bytes: Buffer | null = null;
    for (let attempt = 1; attempt <= provider.maxAttempts; attempt++) {
      await log(
        `${provider.provider === "openai" ? "OpenAI" : "Cloudflare"}（优先级 ${provider.priority}）：第 ${attempt}/${provider.maxAttempts} 次尝试生成图片`,
      );
      try {
        bytes = await requestGeneratedImage(provider, submittedPrompt);
        await log(
          `${provider.provider === "openai" ? "OpenAI" : "Cloudflare"} 图片生成成功`,
        );
        break;
      } catch (error) {
        const message = error instanceof Error ? error.message : "未知错误";
        failures.push(
          `${provider.provider === "openai" ? "OpenAI" : "Cloudflare"} 第 ${attempt} 次：${message}`,
        );
        await log(
          `${provider.provider === "openai" ? "OpenAI" : "Cloudflare"} 第 ${attempt}/${provider.maxAttempts} 次失败：${message}`,
        );
      }
    }
    if (bytes) {
      const safeDescription =
        description.slice(0, 30).replace(/[^\p{L}\p{N}_-]+/gu, "_") ||
        "generated";
      return saveGeneratedImage(
        `${assetKey}_${safeDescription}.png`,
        bytes,
        assetKey,
        submittedPrompt,
      );
    }
    if (providerIndex < configured.length - 1) {
      const next = configured[providerIndex + 1]!;
      await log(
        `${provider.provider === "openai" ? "OpenAI" : "Cloudflare"} 已连续失败 ${provider.maxAttempts} 次，切换到优先级 ${next.priority} 的${next.provider === "openai" ? " OpenAI" : " Cloudflare"} 服务`,
      );
    }
  }
  throw new Error(`所有图片生成服务均已失败：${failures.join("；")}`);
}

/** 建立绑定元素、素材键、完整提示词和服务配置的一次性图片外发确认单。 */
export async function prepareImageAssetGeneration(input: {
  elementId: string;
  taskId?: string;
  contentPlan: unknown;
  renderPlan: unknown;
}): Promise<ImageAssetGenerationReview> {
  if (!input || !/^[a-zA-Z0-9_-]{1,120}$/.test(input.elementId))
    throw new Error("画面元素 ID 无效");
  const contentPlan = visualContentPlanSchema.parse(
    input.contentPlan,
  ) as VisualContentPlan;
  const renderPlan = renderPlanSchema.parse(input.renderPlan) as RenderPlan;
  if (
    contentPlan.status !== "approved" ||
    renderPlan.status !== "approved" ||
    !["not_ready", "ready"].includes(renderPlan.compilerStatus) ||
    renderPlan.visualContentPlanId !== contentPlan.id
  )
    throw new Error("必须先确认当前内容方案和技术路线");
  const routeIssues = getRenderPlanApprovalIssues(contentPlan, renderPlan);
  if (routeIssues.length)
    throw new Error(`技术路线尚未通过校验：${routeIssues.join("；")}`);
  const element = contentPlan.elements.find(
    (item) => item.elementId === input.elementId && item.enabled,
  );
  const route = renderPlan.elementRoutes.find(
    (item) => item.elementId === input.elementId,
  );
  const preparation = renderPlan.assetPreparations.find(
    (item) => item.elementId === input.elementId,
  );
  if (
    !element ||
    route?.elementType !== "image_asset" ||
    preparation?.kind !== "image" ||
    element.staticTreatment?.preparation !== "generated_image"
  )
    throw new Error("所选元素没有已批准的图片生成路线");
  const prompt = preparation.prompt?.trim() ?? "";
  const description =
    element.staticTreatment?.description ?? element.contentDescription;
  if (
    preparation.assetKey !== assetKeyForElement(element) ||
    prompt !==
      (
        element.staticTreatment?.imagePrompt ??
        element.staticTreatment?.description
      )?.trim()
  ) {
    throw new Error(
      "图片提示词或素材键与当前已确认内容不一致，请重新审阅内容方案",
    );
  }
  if (prompt.length < 8 || prompt.length > 1200)
    throw new Error("图片提示词不完整，请先编辑素材说明");
  let savedPlan = "";
  if (input.taskId) {
    const workspace = await loadWorkspace();
    const task = workspace.tasks.find((item) => item.id === input.taskId);
    const selectedPlan = task?.visualContentDrafts?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId ===
          task.visualContentDrafts?.candidates.selectedCandidateId &&
        candidate.plan.status === "approved",
    )?.plan;
    if (
      !task ||
      !selectedPlan ||
      !task.renderPlan ||
      JSON.stringify(selectedPlan) !== JSON.stringify(contentPlan) ||
      JSON.stringify(task.renderPlan) !== JSON.stringify(renderPlan)
    )
      throw new Error("歌曲任务中的已确认计划已经变化，请重新审阅后再准备素材");
    savedPlan = JSON.stringify(task.renderPlan);
  }
  const settings = await readSettings();
  const configured = settings.providers
    .filter((provider) => provider.encryptedApiKey)
    .sort((left, right) => left.priority - right.priority);
  if (!configured.length)
    throw new Error("请先在模型设置中配置图片生成服务，或导入本地素材");
  const token = randomUUID();
  const expiresAt = Date.now() + 5 * 60 * 1000;
  const submittedPrompt = `${prompt}${imagePolicy}`;
  pendingAssetReviews.set(token, {
    elementId: input.elementId,
    assetKey: preparation.assetKey,
    prompt: submittedPrompt,
    description,
    providersSnapshot: JSON.stringify(configured),
    taskId: input.taskId,
    contentPlanId: contentPlan.id,
    contentPlanSnapshot: JSON.stringify(contentPlan),
    renderPlanId: renderPlan.id,
    renderPlanSnapshot: savedPlan || JSON.stringify(renderPlan),
    expiresAt,
  });
  return {
    token,
    elementId: input.elementId,
    assetKey: preparation.assetKey,
    prompt: submittedPrompt,
    providers: configured.map(publicProviderSnapshot),
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/** 仅在用户确认确认单后发送图片提示词，并将生成结果保存为新的本地资源。 */
export async function generateConfirmedImageAsset(
  token: string,
): Promise<ResourceAsset> {
  const consent = pendingAssetReviews.get(token);
  pendingAssetReviews.delete(token);
  if (!consent || consent.expiresAt < Date.now())
    throw new Error("图片生成确认已失效，请重新查看服务和提示词");
  const settings = await readSettings();
  const configured = settings.providers
    .filter((provider) => provider.encryptedApiKey)
    .sort((left, right) => left.priority - right.priority);
  if (JSON.stringify(configured) !== consent.providersSnapshot)
    throw new Error("图片生成服务配置已变化，请重新查看确认内容");
  if (consent.taskId) {
    const workspace = await loadWorkspace();
    const task = workspace.tasks.find((item) => item.id === consent.taskId);
    const selectedPlan = task?.visualContentDrafts?.candidates.candidates.find(
      (candidate) =>
        candidate.candidateId ===
          task.visualContentDrafts?.candidates.selectedCandidateId &&
        candidate.plan.status === "approved",
    )?.plan;
    if (
      !selectedPlan ||
      selectedPlan.id !== consent.contentPlanId ||
      JSON.stringify(selectedPlan) !== consent.contentPlanSnapshot ||
      !task?.renderPlan ||
      task.renderPlan.id !== consent.renderPlanId ||
      JSON.stringify(task.renderPlan) !== consent.renderPlanSnapshot
    )
      throw new Error("歌曲计划在确认后已变化，请重新查看图片生成请求");
  }
  const storageKey = `${consent.assetKey.slice(0, 48)}_${randomUUID().slice(0, 12)}`;
  return generateWithFallback(
    storageKey,
    consent.prompt,
    consent.description,
    () => undefined,
    true,
  );
}

/** 为素材计划生成图片并合并并发请求，避免同一素材重复扣费。 */
async function generateImage(
  assetKey: string,
  prompt: string,
  description: string,
  log: ImageGenerationLog,
): Promise<ResourceAsset> {
  const current = generationInFlight.get(assetKey);
  if (current) return current;
  const request = generateWithFallback(
    assetKey,
    prompt,
    description,
    log,
  ).finally(() => generationInFlight.delete(assetKey));
  generationInFlight.set(assetKey, request);
  return request;
}

/** 在渲染前解析媒体素材；缺失图片会在已配置服务时自动生成，缺失视频会明确提示导入。 */
export async function materializeVisualAssets(
  spec: VisualSpec,
  log: ImageGenerationLog = () => undefined,
  allowRemoteImageGeneration = false,
  approvedResourceIds?: Record<string, string>,
  frozenAssets?: RenderTiming["assets"],
): Promise<{
  sources: Record<string, string>;
  durations: Record<string, number>;
  generatedKeys: string[];
  skippedKeys: string[];
}> {
  const plans = new Map(
    (spec.planned_assets ?? []).map((plan) => [plan.asset_key, plan]),
  );
  const keys = new Set(
    spec.elements
      .filter(
        (element) =>
          element.type === "image_asset" || element.type === "video_asset",
      )
      .map((element) => String(element.params.asset_key ?? "")),
  );
  const sources: Record<string, string> = {};
  const durations: Record<string, number> = {};
  const generatedKeys: string[] = [];
  const skippedKeys: string[] = [];
  for (const assetKey of keys) {
    const element = spec.elements.find(
      (item) =>
        (item.type === "image_asset" || item.type === "video_asset") &&
        item.params.asset_key === assetKey,
    )!;
    const kind = element.type === "image_asset" ? "image" : "video";
    const plan = plans.get(assetKey);
    if (!plan || plan.kind !== kind)
      throw new Error(`素材计划 ${assetKey} 不完整，请重新生成视觉方案`);
    const pinnedResourceId = approvedResourceIds?.[assetKey];
    if (approvedResourceIds && !pinnedResourceId)
      throw new Error(`素材「${assetKey}」没有冻结的资源库绑定`);
    let resource = pinnedResourceId
      ? await getPinnedResource(pinnedResourceId, kind)
      : await findResourceByAssetKey(assetKey, kind);
    if (!pinnedResourceId && !resource)
      resource = await findResourceBySearchTerms(plan.search_terms, kind);
    if (!resource && kind === "image") {
      const settings = await readSettings();
      if (
        allowRemoteImageGeneration &&
        settings.providers.some((provider) => provider.encryptedApiKey)
      ) {
        resource = await generateImage(
          assetKey,
          plan.prompt,
          plan.description,
          log,
        );
        generatedKeys.push(assetKey);
      } else if (plan.required !== false) {
        const reason = settings.providers.some(
          (provider) => provider.encryptedApiKey,
        )
          ? "请在导出确认中允许图片服务生成缺失素材，或导入匹配的本地图片"
          : "请配置图片生成服务，或导入匹配的本地图片";
        throw new Error(`风格需要图片素材“${plan.description}”，${reason}`);
      }
    }
    if (!resource && kind === "video")
      throw new Error(
        `风格需要视频素材“${plan.description}”，请先将匹配该素材的 MP4、MOV 或 WebM 文件导入资源库`,
      );
    if (!resource) {
      skippedKeys.push(assetKey);
      continue;
    }
    if (frozenAssets) {
      const approved = frozenAssets[assetKey];
      const { path } = await getResourceFilePath(resource.id);
      if (
        !approved ||
        approved.resourceId !== resource.id ||
        approved.fingerprint !== (await fingerprintFile(path))
      )
        throw new Error(
          `素材「${assetKey}」与已确认快照不一致，请重新编译并确认`,
        );
    }
    sources[assetKey] = await getResourceUrl(resource.id);
    if (resource.durationSeconds)
      durations[assetKey] = resource.durationSeconds;
  }
  return { sources, durations, generatedKeys, skippedKeys };
}

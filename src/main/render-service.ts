import { app } from "electron";
import { bundle } from "@remotion/bundler";
import {
  makeCancelSignal,
  openBrowser,
  renderMedia,
  renderStill,
  selectComposition,
} from "@remotion/renderer";
import { PNG } from "pngjs";
import { access, mkdir, readFile, readdir, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type {
  PromptVideoJob,
  RenderJob,
  RenderRecoveryIssue,
  WorkspaceState,
} from "../shared/domain";
import {
  createApprovedPromptPlanJob,
  createPromptVideoJob,
  createRenderJobs,
  createVisualPlanRenderJob,
  getRenderContext,
  loadWorkspace,
  commitRenderedExport,
  updatePromptVideoJob,
  updateRenderJob,
} from "./workspace-store";
import { normalizeVisualSpec, validateVisualSpec } from "../shared/visual-spec";
import { createPromptVisualSpec } from "../shared/prompt-spec";
import { createVisualSpecFromPrompt } from "./vision-provider";
import { materializeVisualAssets } from "./image-provider";
import { validateFrozenRender } from "./frozen-render";
import {
  getVideoPlayback,
  resolveAudioTiming,
  resolveVideoTiming,
} from "../shared/loop-timing";
import type { LoopBackgroundProps } from "../video/lib/types";
import { renderScheduler } from "./render-scheduler";
import {
  finishEncoding,
  inspectExport,
  prepareExport,
  publishExport,
  statIfPresent,
  writeAtomicJson,
  type ExportTarget,
  type PublishedExport,
} from "./render-export";
import {
  inspectUnmarkedVideo,
  validateEncodedVideo,
} from "./render-export-media";

type Queue = { jobIds: string[]; running: boolean };
const queues = new Map<string, Queue>();
const promptQueue: Queue = { jobIds: [], running: false };
const cancelers = new Map<string, () => void>();
const cancelledJobs = new Set<string>();
const activeJobs = new Set<string>();
const publishingJobs = new Set<string>();
let publishWorkspace:
  ((state: Awaited<ReturnType<typeof loadWorkspace>>) => void) | null = null;
let browserExecutablePromise: Promise<string | undefined> | null = null;
const remotionRenderTimeoutMs = 10 * 60 * 1000;
let templateBundlePromise: Promise<string> | null = null;

/** 注册渲染进度发布回调，将主进程状态变化推送给当前窗口。 */
export function setWorkspacePublisher(publish: typeof publishWorkspace) {
  publishWorkspace = publish;
}

const exportRoot = () => resolve(app.getPath("videos"), "Loop Studio");

function resolveExportParent(relativeParent: string, target: ExportTarget) {
  const root = exportRoot();
  const path = resolve(root, relativeParent);
  const segments = relative(root, path).split(sep);
  if (
    isAbsolute(relativeParent) ||
    (target.taskId
      ? segments.length !== 2 ||
        segments[0] === ".." ||
        segments[1] !== target.taskId
      : segments.length !== 1 || segments[0] !== "Prompt Videos")
  )
    throw new Error(`导出目录无效：${relativeParent}`);
  return path;
}

class ExportPendingError extends Error {}

async function recordPublishedExport(result: PublishedExport) {
  const state = await commitRenderedExport(result);
  publishWorkspace?.(state);
}

async function finalizeEncoding(
  target: ExportTarget,
  parent: string,
  checkCancelled: () => void,
) {
  try {
    const encoded = await finishEncoding(parent, target, validateEncodedVideo);
    const published = await publishExport(parent, encoded, () => {
      checkCancelled();
      publishingJobs.add(target.jobId);
    });
    await recordPublishedExport(published);
  } catch (error) {
    if (cancelledJobs.has(target.jobId)) throw error;
    throw new ExportPendingError(formatError(error), { cause: error });
  }
}

/** 只打包仓库内固定模板库入口，所有歌曲之间复用同一份代码。 */
async function getTemplateBundle() {
  if (!templateBundlePromise) {
    const packagedBundle = resolve(app.getAppPath(), "out/remotion-template");
    const packagedBundleReady = app.isPackaged
      ? access(join(packagedBundle, "index.html")).then(() => packagedBundle)
      : Promise.reject(new Error("开发环境使用实时模板源码"));
    templateBundlePromise = packagedBundleReady
      .catch(async () => {
        const cacheDirectory = resolve(
          app.getPath("userData"),
          "render-cache",
          "template-library",
        );
        await mkdir(cacheDirectory, { recursive: true });
        return bundle({
          entryPoint: resolve(app.getAppPath(), "src/video/entry.tsx"),
          outDir: join(cacheDirectory, "bundle"),
          rootDir: app.getAppPath(),
          enableCaching: false,
          onProgress: () => undefined,
          webpackOverride: (configuration) => ({
            ...configuration,
            resolve: {
              ...configuration.resolve,
              modules: [
                ...(configuration.resolve?.modules ?? []),
                join(app.getAppPath(), "node_modules"),
              ],
            },
          }),
        });
      })
      .catch((error) => {
        templateBundlePromise = null;
        throw error;
      });
  }
  return templateBundlePromise;
}

/** 优先寻找已安装的 Chrome/Edge，避免无谓下载 Remotion Headless Shell。 */
async function getBrowserExecutable(): Promise<string | undefined> {
  if (!browserExecutablePromise) {
    const candidates = [
      process.env.PROGRAMFILES &&
        join(
          process.env.PROGRAMFILES,
          "Google",
          "Chrome",
          "Application",
          "chrome.exe",
        ),
      process.env["PROGRAMFILES(X86)"] &&
        join(
          process.env["PROGRAMFILES(X86)"],
          "Google",
          "Chrome",
          "Application",
          "chrome.exe",
        ),
      process.env.LOCALAPPDATA &&
        join(
          process.env.LOCALAPPDATA,
          "Google",
          "Chrome",
          "Application",
          "chrome.exe",
        ),
      process.env.PROGRAMFILES &&
        join(
          process.env.PROGRAMFILES,
          "Microsoft",
          "Edge",
          "Application",
          "msedge.exe",
        ),
      process.env["PROGRAMFILES(X86)"] &&
        join(
          process.env["PROGRAMFILES(X86)"],
          "Microsoft",
          "Edge",
          "Application",
          "msedge.exe",
        ),
    ].filter((path): path is string => Boolean(path));
    browserExecutablePromise = (async () => {
      for (const path of candidates) {
        try {
          await access(path);
          return path;
        } catch {
          /* 当前路径不可用时继续检查下一个浏览器位置。 */
        }
      }
      return undefined;
    })();
  }
  return browserExecutablePromise;
}

/** 持久化作业状态并广播最新工作区。 */
async function publishState(
  taskId: string,
  jobId: string,
  update: Parameters<typeof updateRenderJob>[2],
) {
  const state = await updateRenderJob(taskId, jobId, update);
  publishWorkspace?.(state);
  return state;
}

/** 持久化提示词视频作业状态并广播到 Renderer。 */
async function publishPromptState(
  jobId: string,
  update: Parameters<typeof updatePromptVideoJob>[1],
) {
  const state = await updatePromptVideoJob(jobId, update);
  publishWorkspace?.(state);
  return state;
}

function compareBoundaryFrames(firstImage: PNG, lastImage: PNG) {
  if (
    firstImage.width !== lastImage.width ||
    firstImage.height !== lastImage.height
  )
    throw new Error("视频循环接缝帧尺寸不一致");
  let difference = 0;
  let changedPixels = 0;
  const pixelCount = firstImage.width * firstImage.height;
  for (let offset = 0; offset < firstImage.data.length; offset += 4) {
    let maximumChannelDifference = 0;
    for (let channel = 0; channel < 3; channel += 1) {
      const channelDifference = Math.abs(
        firstImage.data[offset + channel]! - lastImage.data[offset + channel]!,
      );
      difference += channelDifference;
      maximumChannelDifference = Math.max(
        maximumChannelDifference,
        channelDifference,
      );
    }
    if (maximumChannelDifference > 40) changedPixels += 1;
  }
  return {
    average: difference / (pixelCount * 3),
    ratio: changedPixels / pixelCount,
  };
}

/** 在一个画面周期内检查每个素材回绕和混合窗口边界，并检查成片的首尾接点。 */
async function validateLoopBoundary(
  serveUrl: string,
  composition: Awaited<ReturnType<typeof selectComposition>>,
  inputProps: LoopBackgroundProps,
  browserExecutable: string | undefined,
  checkCancelled: () => void,
) {
  const { spec, timing, assetDurations, audiomap } = inputProps;
  const totalFrames = composition.durationInFrames;
  const loopFrames = spec.loop.loop_frames;
  const boundaries = new Set([0]);
  for (const element of spec.elements) {
    if (element.type !== "video_asset") continue;
    const key = String(element.params.asset_key);
    const asset = timing?.assets[key];
    const duration = assetDurations?.[key];
    const video =
      asset?.kind === "video"
        ? asset.timing
        : duration
          ? resolveVideoTiming(loopFrames, spec.fps, duration)
          : undefined;
    if (!video) continue;
    const { overlapOutputFrames } = getVideoPlayback(video);
    if (!overlapOutputFrames) continue;
    for (let frame = 0; frame < loopFrames; frame += video.periodFrames) {
      boundaries.add(frame);
      boundaries.add(frame + overlapOutputFrames);
    }
  }
  if (spec.elements.some(({ type }) => type === "audio_visualizer")) {
    const { seamFrames } = timing?.audio ?? resolveAudioTiming(spec, audiomap);
    boundaries.add(seamFrames);
    boundaries.add(loopFrames - seamFrames);
  }
  if (loopFrames < totalFrames) boundaries.add(loopFrames);
  const browser = await openBrowser("chrome", { browserExecutable });
  try {
    const readFrame = async (frame: number) => {
      checkCancelled();
      const still = await renderStill({
        serveUrl,
        composition,
        inputProps: { ...inputProps },
        frame: (frame + totalFrames) % totalFrames,
        imageFormat: "png",
        output: null,
        puppeteerInstance: browser,
      });
      if (!still.buffer) throw new Error("无法读取视频循环接缝帧");
      return PNG.sync.read(still.buffer);
    };
    for (const boundary of [...boundaries].sort((a, b) => a - b)) {
      const [before, left, right, after] = await Promise.all(
        [-2, -1, 0, 1].map((offset) => readFrame(boundary + offset)),
      );
      const seam = compareBoundaryFrames(left!, right!);
      const incoming = compareBoundaryFrames(before!, left!);
      const outgoing = compareBoundaryFrames(right!, after!);
      if (
        seam.average >=
          Math.max(2, 2 * Math.max(incoming.average, outgoing.average) + 0.5) ||
        seam.ratio >
          Math.max(0.16, 2 * Math.max(incoming.ratio, outgoing.ratio) + 0.02)
      ) {
        throw new Error(
          `第 ${boundary} 帧处循环接缝变化过大（平均像素差 ${seam.average.toFixed(2)}/255），请调整动画或素材后重试`,
        );
      }
    }
  } finally {
    await browser.close({ silent: true });
  }
}

/** 执行单个作业：Remotion 渲染 MP4、检查媒体规格并保存输出路径。 */
async function renderJob(taskId: string, jobId: string) {
  const context = await getRenderContext(taskId, jobId);
  if (context.job.status === "cancelled") return;
  /** 在渲染阶段边界检查取消状态，及时中止后续昂贵步骤。 */
  const checkCancelled = () => {
    if (cancelledJobs.has(jobId)) throw new Error("视频生成已取消");
  };
  const style = context.style;
  let currentStatus: RenderJob["status"] = "planning";
  const log = (message: string) =>
    publishState(taskId, jobId, { status: currentStatus, log: message }).then(
      () => undefined,
    );
  const safeSongName =
    (context.task.profile?.songTitle.value || context.task.title)
      .replace(/[^\p{L}\p{N}_-]+/gu, "_")
      .slice(0, 70) || "song";
  const safeStyleName =
    style.name.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 40) || "style";
  const target = { taskId, jobId };
  const exportParent = context.job.exportParent ?? join(safeSongName, taskId);
  const parent = resolveExportParent(exportParent, target);
  const videoName = `${safeSongName}_${safeStyleName}_${jobId}.mp4`;
  await publishState(taskId, jobId, {
    status: "planning",
    progress: 0,
    exportParent,
  });
  await log(`作业开始：固定模板库渲染，时长 ${context.job.durationSeconds} 秒`);
  if (!context.job.visualSpec)
    throw new Error("渲染作业缺少视觉规格，请重新生成视觉方案");
  let spec = context.job.visualSpec;
  let usedRenderFallback = false;
  const timing = context.job.sourceRenderPlanId
    ? validateFrozenRender(
        context.job.frozenRender,
        spec,
        context.job.audiomap,
        context.job.assetResourceIds,
      ).timing
    : undefined;
  if (!timing) {
    const normalized = normalizeVisualSpec(spec, context.job.audiomap);
    if (normalized.issues.length)
      await log(
        `视觉规格发现 ${normalized.issues.length} 项问题，已使用默认安全规格`,
      );
    spec = normalized.spec;
    usedRenderFallback = normalized.fallback;
  }
  const specCheck = validateVisualSpec(spec, context.job.audiomap);
  if (specCheck.issues.length)
    throw new Error(`视觉规格校验失败：${specCheck.issues[0]?.message}`);
  const materializedAssets = await materializeVisualAssets(
    spec,
    log,
    context.job.allowRemoteImageGeneration === true,
    context.job.assetResourceIds,
    timing?.assets,
  );
  if (materializedAssets.generatedKeys.length)
    await log(
      `已生成并保存 ${materializedAssets.generatedKeys.length} 个缺失图片素材`,
    );
  if (materializedAssets.skippedKeys.length)
    await log(
      `缺少 ${materializedAssets.skippedKeys.length} 个图片或视频素材，未匹配到本地文件的媒体层将跳过`,
    );
  const serveUrl = await getTemplateBundle();
  const inputProps = {
    spec,
    audiomap: context.job.audiomap,
    assetSources: materializedAssets.sources,
    assetDurations: materializedAssets.durations,
    timing,
  };
  let cancellation: ReturnType<typeof makeCancelSignal> | undefined;
  try {
    checkCancelled();
    const browserExecutable = await getBrowserExecutable();
    await log(
      `渲染运行时已准备：${browserExecutable ? "使用本机浏览器" : "使用 Remotion Headless Shell"}`,
    );
    currentStatus = "rendering";
    await publishState(taskId, jobId, { status: "rendering", progress: 3 });
    await log("开始读取合成规格");
    const composition = await selectComposition({
      serveUrl,
      id: "LoopBackground",
      inputProps,
      browserExecutable,
    });
    if (
      composition.durationInFrames !==
        Math.round(context.job.durationSeconds * spec.fps) ||
      composition.fps !== spec.fps ||
      composition.width !== spec.resolution.width ||
      composition.height !== spec.resolution.height
    )
      throw new Error("模板规格与渲染作业参数不一致");
    checkCancelled();
    await log("开始检查画面周期与素材混合接缝");
    await validateLoopBoundary(
      serveUrl,
      composition,
      inputProps,
      browserExecutable,
      checkCancelled,
    );
    checkCancelled();
    await log("循环接缝检查通过，开始导出 H.264 视频");
    const outputPath = await prepareExport(
      parent,
      {
        ...target,
        videoName,
        resourceName: videoName,
        tags: [safeSongName, safeStyleName],
        media: {
          ...spec.resolution,
          fps: spec.fps,
          durationSeconds: context.job.durationSeconds,
        },
      },
      (finalPath) => {
        const artifactRoot = finalPath.slice(0, -4);
        const { job } = context;
        return {
          "visual_spec.json": spec,
          "audiomap.json": job.audiomap,
          "emotion_profile.json": job.emotionProfile,
          "meta.json": {
            jobId,
            specPath: `${artifactRoot}.visual_spec.json`,
            audiomapPath: job.audiomap ? `${artifactRoot}.audiomap.json` : null,
            emotionProfilePath: job.emotionProfile
              ? `${artifactRoot}.emotion_profile.json`
              : null,
            durationSeconds: job.durationSeconds,
            fps: spec.fps,
            loopFrames: spec.loop.loop_frames,
            sourceRenderPlanId: job.sourceRenderPlanId ?? null,
            sourceCompilerFingerprint: job.sourceCompilerFingerprint ?? null,
            frozenRender: job.frozenRender ?? null,
            renderStatus: "success",
            fallbackUsed: Boolean(job.fallbackUsed || usedRenderFallback),
            fallbackReason: job.fallbackReason ?? null,
          },
        };
      },
    );
    checkCancelled();
    cancellation = makeCancelSignal();
    cancelers.set(jobId, cancellation.cancel);
    let lastPublished = 0;
    let pendingProgress = Promise.resolve();
    await renderMedia({
      serveUrl,
      composition,
      inputProps,
      codec: "h264",
      outputLocation: outputPath,
      crf: 19,
      x264Preset: "medium",
      concurrency: 2,
      browserExecutable,
      overwrite: false,
      cancelSignal: cancellation.cancelSignal,
      timeoutInMilliseconds: remotionRenderTimeoutMs,
      onProgress: ({ progress }) => {
        const current = Math.floor(progress * 100);
        if (current === 100 || current - lastPublished >= 2) {
          lastPublished = current;
          pendingProgress = pendingProgress
            .then(() =>
              publishState(taskId, jobId, {
                status: "rendering",
                progress: current,
              }),
            )
            .then(() => undefined)
            .catch((error) => console.error("保存渲染进度失败", jobId, error));
        }
      },
    }).finally(() => pendingProgress);
    checkCancelled();
    await announceValidation(target);
    await finalizeEncoding(target, parent, checkCancelled);
  } catch (error) {
    if (
      !(error instanceof ExportPendingError) &&
      error instanceof Error &&
      (error.name === "TimeoutError" ||
        /operation was aborted due to timeout|timed out/i.test(error.message))
    ) {
      throw new Error(
        `Remotion 视频导出超过 ${remotionRenderTimeoutMs / 60_000} 分钟，已停止本次作业`,
      );
    }
    throw error;
  } finally {
    cancelers.delete(jobId);
  }
}

/** 根据提示词规划本地视觉规格，渲染并保存为可预览的循环 MP4。 */
async function renderPromptVideoJob(jobId: string) {
  const state = await loadWorkspace();
  const initialJob = state.promptVideoJobs.find((item) => item.id === jobId);
  if (!initialJob) throw new Error("找不到提示词视频作业");
  if (initialJob.status === "cancelled") return;
  const checkCancelled = () => {
    if (cancelledJobs.has(jobId)) throw new Error("视频生成已取消");
  };
  const target = { jobId };
  const exportParent = initialJob.exportParent ?? "Prompt Videos";
  const parent = resolveExportParent(exportParent, target);
  let cancellation: ReturnType<typeof makeCancelSignal> | undefined;
  try {
    await publishPromptState(jobId, {
      status: "planning",
      progress: 1,
      exportParent,
    });
    let spec = initialJob.visualSpec;
    let planner = initialJob.planner;
    if (initialJob.useConfiguredModel && !initialJob.sourceRenderPlanId) {
      await publishPromptState(jobId, { status: "planning", progress: 2 });
      const planned = await createVisualSpecFromPrompt(
        initialJob.prompt,
        initialJob.durationSeconds,
        true,
      );
      checkCancelled();
      spec = planned.spec;
      planner = planned.planner;
    }
    checkCancelled();
    const checked = validateVisualSpec(spec);
    if (checked.issues.length)
      throw new Error(`视觉规格校验失败：${checked.issues[0]?.message}`);
    const timing = initialJob.sourceRenderPlanId
      ? validateFrozenRender(
          initialJob.frozenRender,
          spec,
          undefined,
          initialJob.assetResourceIds,
        ).timing
      : undefined;
    const materializedAssets = await materializeVisualAssets(
      spec,
      () => undefined,
      false,
      initialJob.assetResourceIds,
      timing?.assets,
    );
    await publishPromptState(jobId, {
      status: "planning",
      progress: 3,
      visualSpec: spec,
      planner,
    });
    const serveUrl = await getTemplateBundle();
    const inputProps = {
      spec,
      assetSources: materializedAssets.sources,
      assetDurations: materializedAssets.durations,
      timing,
    };
    const browserExecutable = await getBrowserExecutable();
    checkCancelled();
    const composition = await selectComposition({
      serveUrl,
      id: "LoopBackground",
      inputProps,
      browserExecutable,
    });
    if (
      composition.durationInFrames !==
        Math.round(initialJob.durationSeconds * spec.fps) ||
      composition.fps !== spec.fps ||
      composition.width !== spec.resolution.width ||
      composition.height !== spec.resolution.height
    ) {
      throw new Error("模板规格与提示词视频参数不一致");
    }
    await publishPromptState(jobId, { status: "rendering", progress: 4 });
    await validateLoopBoundary(
      serveUrl,
      composition,
      inputProps,
      browserExecutable,
      checkCancelled,
    );
    checkCancelled();
    const outputPath = await prepareExport(
      parent,
      {
        ...target,
        videoName: `prompt_${jobId}.mp4`,
        resourceName: `prompt_${jobId.slice(0, 8)}.mp4`,
        tags: ["提示词生成", "循环背景"],
        prompt: initialJob.prompt,
        media: {
          ...spec.resolution,
          fps: spec.fps,
          durationSeconds: initialJob.durationSeconds,
        },
      },
      () => ({}),
    );
    checkCancelled();
    cancellation = makeCancelSignal();
    cancelers.set(jobId, cancellation.cancel);
    let lastPublished = 4;
    let pendingProgress: Promise<unknown> = Promise.resolve();
    await renderMedia({
      serveUrl,
      composition,
      inputProps,
      codec: "h264",
      outputLocation: outputPath,
      crf: 19,
      x264Preset: "medium",
      concurrency: 2,
      browserExecutable,
      overwrite: false,
      cancelSignal: cancellation.cancelSignal,
      timeoutInMilliseconds: remotionRenderTimeoutMs,
      onProgress: ({ progress }) => {
        const current = Math.min(95, 4 + Math.floor(progress * 91));
        if (current === 95 || current - lastPublished >= 2) {
          lastPublished = current;
          pendingProgress = pendingProgress
            .then(() =>
              publishPromptState(jobId, {
                status: "rendering",
                progress: current,
              }),
            )
            .catch((error) => console.error("保存渲染进度失败", jobId, error));
        }
      },
    }).finally(() => pendingProgress);
    checkCancelled();
    await announceValidation(target);
    await finalizeEncoding(target, parent, checkCancelled);
  } finally {
    cancelers.delete(jobId);
  }
}

/** 顺序处理一首歌的渲染队列，并隔离每个作业的失败。 */
async function processQueue(taskId: string, queue: Queue) {
  try {
    while (queue.jobIds.length > 0) {
      const jobId = queue.jobIds.shift()!;
      await executeQueuedJob({ taskId, jobId }, () => renderJob(taskId, jobId));
    }
  } finally {
    queue.running = false;
    if (queue.jobIds.length > 0) {
      queue.running = true;
      void processQueue(taskId, queue);
    } else {
      queues.delete(taskId);
    }
  }
}

/** 按风格创建独立作业并放入该歌曲任务的渲染队列。 */
export async function enqueueSongRenderJobs(
  taskId: string,
  styleOptionIds: string[],
  durationSeconds: number,
  allowRemoteImageGeneration: boolean,
) {
  const result = await createRenderJobs(
    taskId,
    styleOptionIds,
    durationSeconds,
    allowRemoteImageGeneration,
  );
  publishWorkspace?.(result.state);
  const queue = queues.get(taskId) ?? { jobIds: [], running: false };
  queue.jobIds.push(...result.jobs.map((job) => job.id));
  queues.set(taskId, queue);
  if (!queue.running) {
    queue.running = true;
    void processQueue(taskId, queue);
  }
  return result.state;
}

/** 将已确认内容计划的渲染作业加入既有 Remotion 队列。 */
export async function enqueueSongVisualPlanRenderJob(
  taskId: string,
  durationSeconds: number,
) {
  const result = await createVisualPlanRenderJob(
    taskId,
    durationSeconds,
    false,
  );
  publishWorkspace?.(result.state);
  const queue = queues.get(taskId) ?? { jobIds: [], running: false };
  queue.jobIds.push(result.job.id);
  queues.set(taskId, queue);
  if (!queue.running) {
    queue.running = true;
    void processQueue(taskId, queue);
  }
  return result.state;
}

/** 创建提示词视频作业并放入独立的本地渲染队列。 */
export async function enqueuePromptVideoJob(
  prompt: string,
  durationSeconds: number,
  useConfiguredModel: boolean,
) {
  const planned = useConfiguredModel
    ? {
        spec: createPromptVisualSpec(prompt, durationSeconds),
        planner: "等待模型规划",
      }
    : await createVisualSpecFromPrompt(prompt, durationSeconds, false);
  const result = await createPromptVideoJob(
    prompt,
    durationSeconds,
    planned.spec,
    planned.planner,
    useConfiguredModel,
  );
  publishWorkspace?.(result.state);
  promptQueue.jobIds.push(result.job.id);
  if (!promptQueue.running) {
    promptQueue.running = true;
    void processPromptQueue();
  }
  return result.state;
}

/** 将已编译的自由提示词方案加入既有提示词 Remotion 渲染队列。 */
export async function enqueueApprovedPromptPlanJob(
  prompt: string,
  durationSeconds: number,
  contentPlan: unknown,
  renderPlan: unknown,
) {
  const result = await createApprovedPromptPlanJob(
    prompt,
    durationSeconds,
    contentPlan,
    renderPlan,
  );
  publishWorkspace?.(result.state);
  promptQueue.jobIds.push(result.job.id);
  if (!promptQueue.running) {
    promptQueue.running = true;
    void processPromptQueue();
  }
  return result.state;
}

/** 逐个执行独立提示词渲染作业，单项失败不会阻断后续任务。 */
async function processPromptQueue() {
  try {
    while (promptQueue.jobIds.length > 0) {
      const jobId = promptQueue.jobIds.shift()!;
      await executeQueuedJob({ jobId }, () => renderPromptVideoJob(jobId));
    }
  } finally {
    promptQueue.running = false;
    if (promptQueue.jobIds.length > 0) {
      promptQueue.running = true;
      void processPromptQueue();
    }
  }
}

const terminalSchema = z.object({
  status: z.enum(["failed", "cancelled"]),
  error: z.string().optional(),
});
type TerminalRecord = z.infer<typeof terminalSchema>;
const pendingTerminals = new Map<string, TerminalRecord>();
const cancellationWrites = new Map<string, Promise<void>>();
const recoveryIssues = new Map<string | null, RenderRecoveryIssue>();
const runningRecoveries = new Map<string, Promise<void>>();
const retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
const retryDelays = [1000, 3000, 10_000];
const retryCounts = new Map<string, number>();
let publishRecovery: ((issues: RenderRecoveryIssue[]) => void) | undefined;

export function setRenderRecoveryPublisher(publish: typeof publishRecovery) {
  publishRecovery = publish;
}

export function getRenderRecoveryIssues() {
  return [...recoveryIssues.values()];
}

function reportRecovery(jobId: string | null, message: string) {
  console.error(message);
  recoveryIssues.set(jobId, { jobId, message });
  publishRecovery?.(getRenderRecoveryIssues());
}

function clearRecovery(jobId: string | null) {
  if (jobId) {
    clearTimeout(retryTimers.get(jobId));
    retryTimers.delete(jobId);
    retryCounts.delete(jobId);
  }
  if (recoveryIssues.delete(jobId))
    publishRecovery?.(getRenderRecoveryIssues());
}

function formatError(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

function findJob(state: WorkspaceState, target: ExportTarget) {
  return target.taskId
    ? state.tasks
        .find((task) => task.id === target.taskId)
        ?.renderJobs.find((job) => job.id === target.jobId)
    : state.promptVideoJobs.find((job) => job.id === target.jobId);
}

function findTarget(state: WorkspaceState, jobId: string): ExportTarget {
  const task = state.tasks.find(({ renderJobs }) =>
    renderJobs.some((job) => job.id === jobId),
  );
  if (task) return { taskId: task.id, jobId };
  if (state.promptVideoJobs.some((job) => job.id === jobId)) return { jobId };
  throw new Error("找不到视频生成作业");
}

function isTerminal(job: RenderJob | PromptVideoJob) {
  return ["completed", "failed", "cancelled"].includes(job.status);
}

const terminalDirectory = () =>
  join(app.getPath("userData"), "workspace", "recovery");

function terminalRecordPath(jobId: string) {
  return join(terminalDirectory(), z.uuid().parse(jobId) + ".json");
}

async function applyTerminal(
  target: ExportTarget,
  terminal: TerminalRecord,
  path: string,
) {
  const state = await loadWorkspace();
  const job = findJob(state, target);
  if (
    job &&
    job.status !== "completed" &&
    (job.status !== terminal.status || job.error !== terminal.error)
  ) {
    if (target.taskId) {
      await publishState(target.taskId, target.jobId, {
        ...terminal,
        log: terminal.error ? `作业终止：${terminal.error}` : "作业已取消",
      });
    } else {
      await publishPromptState(target.jobId, terminal);
    }
  }
  await rm(path, { force: true });
  pendingTerminals.delete(target.jobId);
}

async function persistTerminal(target: ExportTarget, terminal: TerminalRecord) {
  const path = terminalRecordPath(target.jobId);
  pendingTerminals.set(target.jobId, terminal);
  let journalError: unknown;
  try {
    const cancellationWrite = cancellationWrites.get(target.jobId);
    if (cancellationWrite) await cancellationWrite;
    else await writeTerminalRecord(path, terminal);
  } catch (error) {
    journalError = error;
    console.error("写入作业恢复记录失败", path, error);
  }
  try {
    await applyTerminal(target, terminal, path);
  } catch (error) {
    const journalDetails = journalError
      ? `；恢复记录写入失败：${formatError(journalError)}`
      : "";
    throw new Error(
      `保存或清理${terminal.status === "failed" ? "失败" : "取消"}终态失败：${formatError(error)}${journalDetails}`,
      { cause: error },
    );
  }
}

async function writeTerminalRecord(path: string, terminal: TerminalRecord) {
  await mkdir(dirname(path), { recursive: true });
  await writeAtomicJson(path, terminal);
}

async function announceValidation(target: ExportTarget) {
  try {
    if (target.taskId)
      await publishState(target.taskId, target.jobId, {
        status: "validating",
        progress: 99,
      });
    else
      await publishPromptState(target.jobId, {
        status: "validating",
        progress: 98,
      });
  } catch (error) {
    console.error("保存视频校验进度失败", target.jobId, error);
  }
}

function scheduleRecovery(target: ExportTarget) {
  if (retryTimers.has(target.jobId)) return;
  const attempt = retryCounts.get(target.jobId) ?? 0;
  const delay = retryDelays[attempt];
  if (delay === undefined) return;
  retryCounts.set(target.jobId, attempt + 1);
  retryTimers.set(
    target.jobId,
    setTimeout(() => {
      retryTimers.delete(target.jobId);
      void recoverJob(target, false);
    }, delay),
  );
}

function finishActiveJob(jobId: string) {
  activeJobs.delete(jobId);
  cancelledJobs.delete(jobId);
  publishingJobs.delete(jobId);
  cancellationWrites.delete(jobId);
}

async function executeQueuedJob(
  target: ExportTarget,
  render: () => Promise<void>,
) {
  const { jobId } = target;
  if (activeJobs.has(jobId) || recoveryIssues.has(jobId)) return;
  activeJobs.add(jobId);
  try {
    const job = findJob(await loadWorkspace(), target);
    if (!job || isTerminal(job)) return;
    await renderScheduler.run(jobId, () => {
      if (cancelledJobs.has(jobId)) throw new Error("视频生成已取消");
      return render();
    });
    clearRecovery(jobId);
  } catch (error) {
    if (error instanceof ExportPendingError) {
      reportRecovery(jobId, `导出待恢复（${jobId}）：${error.message}`);
      scheduleRecovery(target);
    } else {
      const cancelled = cancelledJobs.has(jobId);
      try {
        await persistTerminal(target, {
          status: cancelled ? "cancelled" : "failed",
          error: cancelled ? undefined : formatError(error).slice(0, 500),
        });
        clearRecovery(jobId);
      } catch (saveError) {
        reportRecovery(
          jobId,
          `作业终态待保存（${jobId}）：${formatError(saveError)}。作业结果：${formatError(error)}`,
        );
        scheduleRecovery(target);
      }
    }
  } finally {
    finishActiveJob(jobId);
  }
}

function enqueueRecoveredJob({ taskId, jobId }: ExportTarget) {
  const queue = taskId
    ? (queues.get(taskId) ?? { jobIds: [], running: false })
    : promptQueue;
  if (queue.jobIds.includes(jobId)) return;
  queue.jobIds.push(jobId);
  if (taskId) queues.set(taskId, queue);
  if (queue.running) return;
  queue.running = true;
  if (taskId) void processQueue(taskId, queue);
  else void processPromptQueue();
}

/** 优先回放已知终态，其次按磁盘上的产物阶段继续导出。 */
function recoverJob(target: ExportTarget, explicitRetry: boolean) {
  const current = runningRecoveries.get(target.jobId);
  if (current) return current;
  const operation = checkJobRecovery(target, explicitRetry).finally(() => {
    runningRecoveries.delete(target.jobId);
  });
  runningRecoveries.set(target.jobId, operation);
  return operation;
}

async function checkJobRecovery(target: ExportTarget, explicitRetry: boolean) {
  const { taskId, jobId } = target;
  if (activeJobs.has(jobId)) return;
  activeJobs.add(jobId);
  let enqueue = false;
  try {
    const state = await loadWorkspace();
    const job = findJob(state, target);
    const recordPath = terminalRecordPath(jobId);
    const pending = pendingTerminals.get(jobId);
    if (pending) {
      await persistTerminal(target, pending);
    } else if (await statIfPresent(recordPath)) {
      const record = terminalSchema.parse(
        JSON.parse(await readFile(recordPath, "utf8")),
      );
      await applyTerminal(target, record, recordPath);
    } else if (job && !isTerminal(job)) {
      if (job.exportParent) {
        const parent = resolveExportParent(job.exportParent, target);
        const inspection = await inspectExport(
          parent,
          target,
          inspectUnmarkedVideo,
        );
        if (inspection.stage === "published") {
          await recordPublishedExport(inspection.result);
        } else if (inspection.stage === "encoded") {
          const published = await publishExport(parent, inspection, () =>
            publishingJobs.add(jobId),
          );
          await recordPublishedExport(published);
        } else if (
          job.status === "queued" ||
          explicitRetry ||
          (inspection.stage === "incomplete" && inspection.truncated)
        ) {
          if (inspection.stage === "incomplete") {
            // 保留已确认不完整的尝试，给同一作业的新编码让出暂存路径。
            await rename(
              inspection.staged,
              `${inspection.staged}.incomplete-${randomUUID()}`,
            );
          }
          enqueue = true;
        } else {
          reportRecovery(
            jobId,
            `作业在编码凭据生成前退出（${jobId}）。可手动重试导出`,
          );
          return;
        }
      } else {
        if (job.status === "queued" || explicitRetry) {
          enqueue = true;
        } else {
          reportRecovery(
            jobId,
            `作业缺少当前导出提交信息（${jobId}）。无法判断是否存在已编码未提交的产物，请手动重试导出`,
          );
          return;
        }
      }
    }
    if (enqueue) {
      if (taskId)
        await publishState(taskId, jobId, { status: "queued", progress: 0 });
      else await publishPromptState(jobId, { status: "queued", progress: 0 });
    }
    clearRecovery(jobId);
  } catch (error) {
    reportRecovery(
      jobId,
      `视频作业恢复受阻（${jobId}）：${formatError(error)}`,
    );
    scheduleRecovery(target);
    enqueue = false;
  } finally {
    finishActiveJob(jobId);
  }
  if (enqueue) enqueueRecoveredJob(target);
}

async function cancelJob(target: ExportTarget) {
  const { jobId } = target;
  const state = await loadWorkspace();
  const job = findJob(state, target);
  if (!job) throw new Error("找不到视频生成作业");
  if (isTerminal(job)) return state;
  if (
    publishingJobs.has(jobId) ||
    runningRecoveries.has(jobId) ||
    recoveryIssues.has(jobId)
  )
    throw new Error("作业正在提交或等待恢复，请先处理导出结果");
  if (pendingTerminals.has(jobId)) return state;
  if (activeJobs.has(jobId)) {
    if (cancelledJobs.has(jobId)) return state;
    cancelledJobs.add(jobId);
    const recordPath = terminalRecordPath(jobId);
    const terminal = { status: "cancelled" } as const;
    const write = writeTerminalRecord(recordPath, terminal);
    cancellationWrites.set(jobId, write);
    cancelers.get(jobId)?.();
    try {
      await write;
    } catch (error) {
      console.error("无法预写作业取消记录", recordPath, error);
    }
    return state;
  }
  if (job.status !== "queued") throw new Error("作业正在检查恢复状态");
  activeJobs.add(jobId);
  try {
    await persistTerminal(target, { status: "cancelled" });
    return await loadWorkspace();
  } catch (error) {
    reportRecovery(
      jobId,
      `作业取消终态待保存（${jobId}）：${formatError(error)}`,
    );
    scheduleRecovery(target);
    return state;
  } finally {
    finishActiveJob(jobId);
  }
}

export const cancelSongRenderJob = (taskId: string, jobId: string) =>
  cancelJob({ taskId, jobId });
export const cancelPromptVideoJob = (jobId: string) => cancelJob({ jobId });

export async function retryRenderRecovery(jobId: string | null) {
  if (!recoveryIssues.has(jobId)) return;
  if (jobId === null) return resumeQueuedRenderJobs();
  const target = findTarget(await loadWorkspace(), jobId);
  clearTimeout(retryTimers.get(jobId));
  retryTimers.delete(jobId);
  retryCounts.delete(jobId);
  await recoverJob(target, true);
}

export async function resumeQueuedRenderJobs() {
  try {
    const state = await loadWorkspace();
    const directory = terminalDirectory();
    const records = new Set(
      (await statIfPresent(directory)) ? await readdir(directory) : [],
    );
    const needsRecovery = (job: RenderJob | PromptVideoJob) =>
      !isTerminal(job) ||
      records.has(job.id + ".json") ||
      pendingTerminals.has(job.id);
    for (const task of state.tasks) {
      for (const job of task.renderJobs)
        if (needsRecovery(job))
          await recoverJob({ taskId: task.id, jobId: job.id }, false);
    }
    for (const job of state.promptVideoJobs)
      if (needsRecovery(job)) await recoverJob({ jobId: job.id }, false);
    clearRecovery(null);
  } catch (error) {
    reportRecovery(null, `读取工作区以恢复视频作业失败：${formatError(error)}`);
  }
}

import { app } from "electron";
import { bundle } from "@remotion/bundler";
import {
  getVideoMetadata,
  makeCancelSignal,
  openBrowser,
  renderMedia,
  renderStill,
  selectComposition,
} from "@remotion/renderer";
import { PNG } from "pngjs";
import { access, mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { PromptVideoJob, RenderJob } from "../shared/domain";
import {
  createApprovedPromptPlanJob,
  createPromptVideoJob,
  createRenderJobs,
  createVisualPlanRenderJob,
  getRenderContext,
  loadWorkspace,
  saveRenderedVideo,
  saveRenderedVideoWithResource,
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

type Queue = { jobIds: string[]; running: boolean };
const queues = new Map<string, Queue>();
const promptQueue: Queue = { jobIds: [], running: false };
const cancelers = new Map<string, () => void>();
const cancelledJobs = new Set<string>();
const activeJobs = new Set<string>();
let publishWorkspace:
  ((state: Awaited<ReturnType<typeof loadWorkspace>>) => void) | null = null;
let browserExecutablePromise: Promise<string | undefined> | null = null;
const remotionRenderTimeoutMs = 10 * 60 * 1000;
let templateBundlePromise: Promise<string> | null = null;

/** 注册渲染进度发布回调，将主进程状态变化推送给当前窗口。 */
export function setWorkspacePublisher(publish: typeof publishWorkspace) {
  publishWorkspace = publish;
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
  const outputDirectory = join(
    app.getPath("videos"),
    "Loop Studio",
    safeSongName,
    taskId,
  );
  const outputPath = join(
    outputDirectory,
    `${safeSongName}_${safeStyleName}_${jobId}.mp4`,
  );
  await mkdir(outputDirectory, { recursive: true });
  await publishState(taskId, jobId, { status: "planning", progress: 0 });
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
    audiomapSummary: context.job.audiomap?.summary_for_llm,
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
      overwrite: true,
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
            .then(() => undefined);
        }
      },
    });
    await pendingProgress;
    checkCancelled();
    currentStatus = "validating";
    await publishState(taskId, jobId, { status: "validating", progress: 99 });
    await log("视频导出完成，开始检查媒体规格");
    const outputStats = await stat(outputPath);
    if (!outputStats.isFile() || outputStats.size < 1024)
      throw new Error("导出文件为空或不完整");
    const metadata = await getVideoMetadata(outputPath, { logLevel: "error" });
    checkCancelled();
    const expectedDuration = context.job.durationSeconds;
    const durationIsValid =
      metadata.durationInSeconds !== null &&
      Math.abs(metadata.durationInSeconds - expectedDuration) <=
        1 / spec.fps + 0.001;
    if (
      metadata.codec !== "h264" ||
      metadata.width !== spec.resolution.width ||
      metadata.height !== spec.resolution.height ||
      metadata.fps !== spec.fps ||
      !durationIsValid
    ) {
      throw new Error(
        `视频规格校验失败：${metadata.codec} ${metadata.width}×${metadata.height} ${metadata.fps}fps`,
      );
    }
    const resourceState = await saveRenderedVideo(
      outputPath,
      `${safeSongName}_${safeStyleName}_${jobId}.mp4`,
      [safeSongName, safeStyleName],
    );
    publishWorkspace?.(resourceState);
    await log("已将导出视频保存到资源库");
    const artifactRoot = outputPath.replace(/\.mp4$/i, "");
    const specPath = `${artifactRoot}.visual_spec.json`;
    const audiomapPath = `${artifactRoot}.audiomap.json`;
    const emotionProfilePath = `${artifactRoot}.emotion_profile.json`;
    const metadataPath = `${artifactRoot}.meta.json`;
    await Promise.all([
      writeFile(specPath, JSON.stringify(spec, null, 2), "utf8"),
      ...(context.job.audiomap
        ? [
            writeFile(
              audiomapPath,
              JSON.stringify(context.job.audiomap, null, 2),
              "utf8",
            ),
          ]
        : []),
      ...(context.job.emotionProfile
        ? [
            writeFile(
              emotionProfilePath,
              JSON.stringify(context.job.emotionProfile, null, 2),
              "utf8",
            ),
          ]
        : []),
      writeFile(
        metadataPath,
        JSON.stringify(
          {
            jobId,
            specPath,
            audiomapPath: context.job.audiomap ? audiomapPath : null,
            emotionProfilePath: context.job.emotionProfile
              ? emotionProfilePath
              : null,
            durationSeconds: context.job.durationSeconds,
            fps: spec.fps,
            loopFrames: spec.loop.loop_frames,
            sourceRenderPlanId: context.job.sourceRenderPlanId ?? null,
            sourceCompilerFingerprint:
              context.job.sourceCompilerFingerprint ?? null,
            frozenRender: context.job.frozenRender ?? null,
            renderStatus: "success",
            fallbackUsed: Boolean(
              context.job.fallbackUsed || usedRenderFallback,
            ),
            fallbackReason: context.job.fallbackReason ?? null,
          },
          null,
          2,
        ),
        "utf8",
      ),
    ]);
    await log("媒体规格检查通过，作业完成");
    await publishState(taskId, jobId, {
      status: "completed",
      progress: 100,
      outputPath,
    });
  } catch (error) {
    await rm(outputPath, { force: true }).catch(() => undefined);
    await log(
      `作业失败：${error instanceof Error ? error.message : "未知错误"}`,
    ).catch(() => undefined);
    if (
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
  let outputPath = "";
  let cancellation: ReturnType<typeof makeCancelSignal> | undefined;
  try {
    await publishPromptState(jobId, { status: "planning", progress: 1 });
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
    const outputDirectory = join(
      app.getPath("videos"),
      "Loop Studio",
      "Prompt Videos",
    );
    outputPath = join(outputDirectory, `prompt_${jobId}.mp4`);
    await mkdir(outputDirectory, { recursive: true });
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
      overwrite: true,
      cancelSignal: cancellation.cancelSignal,
      timeoutInMilliseconds: remotionRenderTimeoutMs,
      onProgress: ({ progress }) => {
        const current = Math.min(95, 4 + Math.floor(progress * 91));
        if (current === 95 || current - lastPublished >= 2) {
          lastPublished = current;
          pendingProgress = pendingProgress.then(() =>
            publishPromptState(jobId, {
              status: "rendering",
              progress: current,
            }),
          );
        }
      },
    });
    await pendingProgress;
    checkCancelled();
    await publishPromptState(jobId, { status: "validating", progress: 98 });
    const outputStats = await stat(outputPath);
    if (!outputStats.isFile() || outputStats.size < 1024)
      throw new Error("导出文件为空或不完整");
    const metadata = await getVideoMetadata(outputPath, { logLevel: "error" });
    const durationIsValid =
      metadata.durationInSeconds !== null &&
      Math.abs(metadata.durationInSeconds - initialJob.durationSeconds) <=
        1 / spec.fps + 0.001;
    if (
      metadata.codec !== "h264" ||
      metadata.width !== spec.resolution.width ||
      metadata.height !== spec.resolution.height ||
      metadata.fps !== spec.fps ||
      !durationIsValid
    ) {
      throw new Error(
        `视频规格校验失败：${metadata.codec} ${metadata.width}×${metadata.height} ${metadata.fps}fps`,
      );
    }
    checkCancelled();
    const saved = await saveRenderedVideoWithResource(
      outputPath,
      `prompt_${jobId.slice(0, 8)}.mp4`,
      ["提示词生成", "循环背景"],
      initialJob.prompt,
    );
    publishWorkspace?.(saved.state);
    await publishPromptState(jobId, {
      status: "completed",
      progress: 100,
      outputPath,
      resourceId: saved.resource.id,
    });
  } catch (error) {
    if (outputPath)
      await rm(outputPath, { force: true }).catch(() => undefined);
    throw error;
  } finally {
    cancelers.delete(jobId);
  }
}

/** 顺序处理一首歌的渲染队列，并隔离每个作业的失败。 */
async function processQueue(taskId: string, queue: Queue) {
  try {
    while (queue.jobIds.length > 0) {
      const jobId = queue.jobIds.shift()!;
      activeJobs.add(jobId);
      try {
        await renderScheduler.run(jobId, () => renderJob(taskId, jobId));
      } catch (error) {
        const status: RenderJob["status"] = cancelledJobs.has(jobId)
          ? "cancelled"
          : "failed";
        cancelledJobs.delete(jobId);
        const message = error instanceof Error ? error.message : "视频渲染失败";
        await publishState(taskId, jobId, {
          status,
          error: message,
          log: `作业终止：${message}`,
        }).catch(() => undefined);
      } finally {
        activeJobs.delete(jobId);
      }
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
      activeJobs.add(jobId);
      try {
        await renderScheduler.run(jobId, () => renderPromptVideoJob(jobId));
      } catch (error) {
        const status: PromptVideoJob["status"] = cancelledJobs.has(jobId)
          ? "cancelled"
          : "failed";
        cancelledJobs.delete(jobId);
        const message = error instanceof Error ? error.message : "视频生成失败";
        await publishPromptState(jobId, { status, error: message }).catch(
          () => undefined,
        );
      } finally {
        activeJobs.delete(jobId);
      }
    }
  } finally {
    promptQueue.running = false;
    if (promptQueue.jobIds.length > 0) {
      promptQueue.running = true;
      void processPromptQueue();
    }
  }
}

/** 取消正在渲染的作业，或将尚未开始的排队作业标记为取消。 */
export async function cancelSongRenderJob(taskId: string, jobId: string) {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const job = task?.renderJobs.find((item) => item.id === jobId);
  if (!job) throw new Error("找不到视频生成作业");
  const cancel = cancelers.get(jobId);
  if (cancel) {
    cancelledJobs.add(jobId);
    cancel();
    return state;
  }
  if (activeJobs.has(jobId)) {
    cancelledJobs.add(jobId);
    return state;
  }
  const updated = await updateRenderJob(taskId, jobId, { status: "cancelled" });
  publishWorkspace?.(updated);
  return updated;
}

/** 取消排队或正在渲染的提示词视频作业。 */
export async function cancelPromptVideoJob(jobId: string) {
  const state = await loadWorkspace();
  const job = state.promptVideoJobs.find((item) => item.id === jobId);
  if (!job) throw new Error("找不到提示词视频作业");
  const cancel = cancelers.get(jobId);
  if (cancel || activeJobs.has(jobId)) {
    cancelledJobs.add(jobId);
    cancel?.();
    return state;
  }
  const updated = await updatePromptVideoJob(jobId, { status: "cancelled" });
  publishWorkspace?.(updated);
  return updated;
}

/** 启动时恢复上次退出前仍处于活动状态的渲染作业。 */
export async function resumeQueuedRenderJobs() {
  const state = await loadWorkspace();
  for (const task of state.tasks) {
    const queuedJobs = task.renderJobs.filter(
      (job) =>
        job.status === "planning" ||
        job.status === "queued" ||
        job.status === "rendering" ||
        job.status === "validating",
    );
    if (queuedJobs.length) {
      for (const job of queuedJobs)
        await updateRenderJob(task.id, job.id, { status: "queued" });
      const queue = queues.get(task.id) ?? { jobIds: [], running: false };
      queue.jobIds.push(...queuedJobs.map((job) => job.id));
      queues.set(task.id, queue);
      if (!queue.running) {
        queue.running = true;
        void processQueue(task.id, queue);
      }
    }
  }
  const queuedPromptJobs = state.promptVideoJobs.filter(
    (job) =>
      job.status === "planning" ||
      job.status === "queued" ||
      job.status === "rendering" ||
      job.status === "validating",
  );
  for (const job of queuedPromptJobs)
    await updatePromptVideoJob(job.id, { status: "queued", progress: 0 });
  promptQueue.jobIds.push(...queuedPromptJobs.map((job) => job.id));
  if (promptQueue.jobIds.length && !promptQueue.running) {
    promptQueue.running = true;
    void processPromptQueue();
  }
  publishWorkspace?.(await loadWorkspace());
}

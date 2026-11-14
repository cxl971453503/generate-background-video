import {app} from 'electron';
import {bundle} from '@remotion/bundler';
import {getVideoMetadata, makeCancelSignal, renderMedia, selectComposition} from '@remotion/renderer';
import {access, mkdir, rm, stat} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import type {RenderJob} from '../shared/domain';
import {createRenderJobs, getRenderContext, loadWorkspace, updateRenderJob} from './workspace-store';

type Queue = {jobIds: string[]; running: boolean};
const queues = new Map<string, Queue>();
const cancelers = new Map<string, () => void>();
const cancelledJobs = new Set<string>();
const activeJobs = new Set<string>();
let bundlePromise: Promise<string> | null = null;
let publishWorkspace: ((state: Awaited<ReturnType<typeof loadWorkspace>>) => void) | null = null;
let browserExecutablePromise: Promise<string | undefined> | null = null;

/** 注册渲染进度发布回调，将主进程状态变化推送给当前窗口。 */
export function setWorkspacePublisher(publish: typeof publishWorkspace) {
  publishWorkspace = publish;
}

/** 惰性构建 Remotion 合成项目并缓存 bundle 地址供后续作业复用。 */
async function getServeUrl(): Promise<string> {
  if (!bundlePromise) {
    const entryPoint = resolve(app.getAppPath(), 'src/video/entry.tsx');
    bundlePromise = bundle({
      entryPoint,
      outDir: join(app.getPath('userData'), 'render-cache', 'bundle'),
      rootDir: app.getAppPath(),
      enableCaching: true,
      onProgress: () => undefined,
    });
  }
  try {
    return await bundlePromise;
  } catch (error) {
    bundlePromise = null;
    throw error;
  }
}

/** 优先寻找已安装的 Chrome/Edge，避免无谓下载 Remotion Headless Shell。 */
async function getBrowserExecutable(): Promise<string | undefined> {
  if (!browserExecutablePromise) {
    const candidates = [
      process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, 'Google', 'Chrome', 'Application', 'chrome.exe'),
      process.env.PROGRAMFILES && join(process.env.PROGRAMFILES, 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      process.env['PROGRAMFILES(X86)'] && join(process.env['PROGRAMFILES(X86)'], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    ].filter((path): path is string => Boolean(path));
    browserExecutablePromise = (async () => {
      for (const path of candidates) {
        try { await access(path); return path; } catch { /* Try the next standard browser location. */ }
      }
      return undefined;
    })();
  }
  return browserExecutablePromise;
}

/** 持久化作业状态并广播最新工作区。 */
async function publishState(taskId: string, jobId: string, update: Parameters<typeof updateRenderJob>[2]) {
  const state = await updateRenderJob(taskId, jobId, update);
  publishWorkspace?.(state);
  return state;
}

/** 执行单个作业：Remotion 渲染 MP4、检查媒体规格并保存输出路径。 */
async function renderJob(taskId: string, jobId: string) {
  const context = await getRenderContext(taskId, jobId);
  if (context.job.status === 'cancelled') return;
  /** 在渲染阶段边界检查取消状态，及时中止后续昂贵步骤。 */
  const checkCancelled = () => {
    if (cancelledJobs.has(jobId)) throw new Error('视频生成已取消');
  };
  const style = context.style;
  const safeSongName = (context.task.profile?.songTitle.value || context.task.title).replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 70) || 'song';
  const safeStyleName = style.name.replace(/[^\p{L}\p{N}_-]+/gu, '_').slice(0, 40) || 'style';
  const outputDirectory = join(app.getPath('videos'), 'Loop Studio', safeSongName, taskId);
  const outputPath = join(outputDirectory, `${safeSongName}_${safeStyleName}_${jobId}.mp4`);
  await mkdir(outputDirectory, {recursive: true});
  await publishState(taskId, jobId, {status: 'rendering', progress: 0});

  const serveUrl = await getServeUrl();
  checkCancelled();
  const browserExecutable = await getBrowserExecutable();
  const inputProps = {templateId: style.templateId, palette: style.palette, intensity: style.intensity};
  const composition = await selectComposition({serveUrl, id: 'SongBackgroundLoop', inputProps, browserExecutable});
  checkCancelled();
  const cancellation = makeCancelSignal();
  cancelers.set(jobId, cancellation.cancel);
  let lastPublished = 0;
  let pendingProgress = Promise.resolve();
  try {
    await renderMedia({
      serveUrl,
      composition,
      inputProps,
      codec: 'h264',
      outputLocation: outputPath,
      crf: 19,
      x264Preset: 'medium',
      concurrency: 4,
      browserExecutable,
      overwrite: true,
      cancelSignal: cancellation.cancelSignal,
      onProgress: ({progress}) => {
        const current = Math.floor(progress * 100);
        if (current === 100 || current - lastPublished >= 2) {
          lastPublished = current;
          pendingProgress = pendingProgress.then(() => publishState(taskId, jobId, {status: 'rendering', progress: current})).then(() => undefined);
        }
      },
    });
    await pendingProgress;
  } catch (error) {
    await rm(outputPath, {force: true}).catch(() => undefined);
    throw error;
  } finally {
    cancelers.delete(jobId);
  }

  try {
    checkCancelled();
    await publishState(taskId, jobId, {status: 'validating', progress: 99});
    const outputStats = await stat(outputPath);
    if (!outputStats.isFile() || outputStats.size < 1024) throw new Error('导出文件为空或不完整');
    const metadata = await getVideoMetadata(outputPath, {logLevel: 'error'});
    checkCancelled();
    const expectedDuration = 600 / 30;
    const durationIsValid = metadata.durationInSeconds !== null && Math.abs(metadata.durationInSeconds - expectedDuration) <= 1 / 30 + 0.001;
    if (metadata.codec !== 'h264' || metadata.width !== 1920 || metadata.height !== 1080 || metadata.fps !== 30 || !durationIsValid) {
      throw new Error(`视频规格校验失败：${metadata.codec} ${metadata.width}×${metadata.height} ${metadata.fps}fps`);
    }
    await publishState(taskId, jobId, {status: 'completed', progress: 100, outputPath});
  } catch (error) {
    await rm(outputPath, {force: true}).catch(() => undefined);
    throw error;
  }
}

/** 顺序处理一首歌的渲染队列，并隔离每个作业的失败。 */
async function processQueue(taskId: string, queue: Queue) {
  try {
    while (queue.jobIds.length > 0) {
      const jobId = queue.jobIds.shift()!;
      activeJobs.add(jobId);
      try {
        await renderJob(taskId, jobId);
      } catch (error) {
        const status: RenderJob['status'] = cancelledJobs.has(jobId) ? 'cancelled' : 'failed';
        cancelledJobs.delete(jobId);
        await publishState(taskId, jobId, {status, error: error instanceof Error ? error.message : '视频渲染失败'}).catch(() => undefined);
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
export async function enqueueSongRenderJobs(taskId: string, styleOptionIds: string[]) {
  const result = await createRenderJobs(taskId, styleOptionIds);
  publishWorkspace?.(result.state);
  const queue = queues.get(taskId) ?? {jobIds: [], running: false};
  queue.jobIds.push(...result.jobs.map((job) => job.id));
  queues.set(taskId, queue);
  if (!queue.running) {
    queue.running = true;
    void processQueue(taskId, queue);
  }
  return result.state;
}

/** 取消正在渲染的作业，或将尚未开始的排队作业标记为取消。 */
export async function cancelSongRenderJob(taskId: string, jobId: string) {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const job = task?.renderJobs.find((item) => item.id === jobId);
  if (!job) throw new Error('找不到视频生成作业');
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
  const updated = await updateRenderJob(taskId, jobId, {status: 'cancelled'});
  publishWorkspace?.(updated);
  return updated;
}

/** 启动时恢复上次退出前仍处于活动状态的渲染作业。 */
export async function resumeQueuedRenderJobs() {
  const state = await loadWorkspace();
  for (const task of state.tasks) {
    const queuedJobs = task.renderJobs.filter((job) => job.status === 'queued' || job.status === 'rendering' || job.status === 'validating');
    if (queuedJobs.length) {
      for (const job of queuedJobs) await updateRenderJob(task.id, job.id, {status: 'queued'});
      const queue = queues.get(task.id) ?? {jobIds: [], running: false};
      queue.jobIds.push(...queuedJobs.map((job) => job.id));
      queues.set(task.id, queue);
      if (!queue.running) {
        queue.running = true;
        void processQueue(task.id, queue);
      }
    }
  }
  publishWorkspace?.(await loadWorkspace());
}

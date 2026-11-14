import {app, nativeImage} from 'electron';
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {RenderJob, ScoreAsset, ScoreImportResult, SongProfile, SongTask, WorkspaceState} from '../shared/domain';

/** 返回当前用户的工作区数据目录。 */
const dataDirectory = () => join(app.getPath('userData'), 'workspace');
/** 返回工作区 JSON 文件的完整路径。 */
const statePath = () => join(dataDirectory(), 'workspace.json');
let mutationTail = Promise.resolve();

/** 串行执行工作区写操作，避免并发读写覆盖同一份 JSON 数据。 */
function serializeMutation<T>(action: () => Promise<T>): Promise<T> {
  const result = mutationTail.then(action, action);
  mutationTail = result.then(() => undefined, () => undefined);
  return result;
}
const maxImageBytes = 25 * 1024 * 1024;
const maxImageDimension = 30000;
const maxImagePixels = 60_000_000;
const maxTaskImageBytes = 100 * 1024 * 1024;
/** 为歌曲资料字段统一定义值、来源、置信度与人工确认状态。 */
const profileField = <T extends z.ZodType>(valueSchema: T) => z.object({
  value: valueSchema,
  source: z.enum(['user', 'score-image', 'model', 'unknown']),
  confidence: z.enum(['high', 'medium', 'low', 'unknown']),
  confirmed: z.boolean(),
  editedByUser: z.boolean(),
});
const songProfileSchema = z.object({
  songTitle: profileField(z.string().max(200).nullable()),
  lyrics: profileField(z.string().max(50000).nullable()),
  tempoBpm: profileField(z.number().min(1).max(400).nullable()),
  timeSignature: profileField(z.string().max(32).nullable()),
  keySignature: profileField(z.string().max(64).nullable()),
  mood: profileField(z.string().max(500).nullable()),
  notesSummary: profileField(z.string().max(5000).nullable()),
});

/** 根据文件签名识别图片格式，不依赖用户提供的文件扩展名。 */
function detectedImageType(bytes: Buffer): {mimeType: string; extension: string} | null {
  if (bytes.length >= 8 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return {mimeType: 'image/png', extension: '.png'};
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return {mimeType: 'image/jpeg', extension: '.jpg'};
  }
  if (
    bytes.length >= 12 &&
    bytes.toString('ascii', 0, 4) === 'RIFF' &&
    bytes.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return {mimeType: 'image/webp', extension: '.webp'};
  }
  return null;
}

/** 构造首次启动时使用的空歌曲任务工作区。 */
const initialState = (): WorkspaceState => ({
  schemaVersion: 1,
  workspaceId: randomUUID(),
  tasks: [],
  selectedTaskId: null,
  updatedAt: new Date().toISOString(),
});

/** 读取版本化工作区；仅在首次启动时创建一个空工作区。 */
async function loadWorkspaceOnce(): Promise<WorkspaceState> {
  await mkdir(dataDirectory(), {recursive: true});
  try {
    const parsed = JSON.parse(await readFile(statePath(), 'utf8')) as WorkspaceState;
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.tasks)) {
      throw new Error('工作区数据版本不受支持');
    }
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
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
export async function saveWorkspace(state: WorkspaceState): Promise<WorkspaceState> {
  await mkdir(dataDirectory(), {recursive: true});
  const next = {...state, updatedAt: new Date().toISOString()};
  const tempPath = statePath() + '.' + randomUUID() + '.tmp';
  await writeFile(tempPath, JSON.stringify(next, null, 2), 'utf8');
  await rename(tempPath, statePath());
  return next;
}

/** 新建一首歌的独立任务，并将其设为当前选中任务。 */
async function createSongTaskUnsafe(title: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const now = new Date().toISOString();
  const task: SongTask = {
    id: randomUUID(),
    title: title.trim() || '未命名歌曲',
    status: 'created',
    scoreAssets: [],
    profile: null,
    styleOptions: [],
    renderJobs: [],
    createdAt: now,
    updatedAt: now,
  };
  state.tasks.unshift(task);
  state.selectedTaskId = task.id;
  return saveWorkspace(state);
}

/** 更新指定歌曲任务的显示名称。 */
async function renameSongTaskUnsafe(taskId: string, title: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  task.title = title.trim() || '未命名歌曲';
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 切换当前歌曲任务；传入 null 时清除选中项。 */
async function selectSongTaskUnsafe(taskId: string | null): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  if (taskId && !state.tasks.some((task) => task.id === taskId)) throw new Error('找不到这首歌的任务');
  state.selectedTaskId = taskId;
  return saveWorkspace(state);
}

/** 删除歌曲任务；可选清理其简谱图片和位于应用视频目录内的导出文件。 */
async function deleteSongTaskUnsafe(taskId: string, deleteMedia: boolean): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (task?.status === 'recognizing' || task?.renderJobs.some((job) => job.status === 'queued' || job.status === 'rendering' || job.status === 'validating')) {
    throw new Error('这首歌还有识谱或视频作业正在运行，请等待结束后再删除');
  }
  if (deleteMedia && task) {
    const mediaRoot = resolve(dataDirectory());
    for (const asset of task.scoreAssets) {
      const imagePath = resolve(mediaRoot, asset.relativePath);
      if (imagePath.startsWith(mediaRoot + sep)) await rm(imagePath, {force: true});
    }
    const exportRoot = resolve(app.getPath('videos'), 'Loop Studio');
    for (const job of task.renderJobs) {
      if (!job.outputPath) continue;
      const outputPath = resolve(job.outputPath);
      if (outputPath.startsWith(exportRoot + sep)) await rm(outputPath, {force: true});
    }
  }
  state.tasks = state.tasks.filter((task) => task.id !== taskId);
  if (state.selectedTaskId === taskId) state.selectedTaskId = state.tasks[0]?.id ?? null;
  return saveWorkspace(state);
}

/** 验证图片格式、大小、像素数并复制到指定歌曲任务的本地目录。 */
async function importScoreImagesUnsafe(taskId: string, sourcePaths: string[]): Promise<ScoreImportResult> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  if (task.status === 'rendering' || task.status === 'recognizing') throw new Error('识谱或视频生成期间不能修改这首歌的简谱');

  const rejected: ScoreImportResult['rejected'] = [];
  const originalAssetCount = task.scoreAssets.length;
  let importedBytes = task.scoreAssets.reduce((sum, asset) => sum + asset.size, 0);
  const allowedPaths = sourcePaths.slice(0, Math.max(0, 20 - task.scoreAssets.length));
  for (const sourcePath of allowedPaths) {
    const name = basename(sourcePath);
    try {
      const fileStats = await stat(sourcePath);
      if (!fileStats.isFile()) throw new Error('不是普通文件');
      if (fileStats.size === 0 || fileStats.size > maxImageBytes) throw new Error('文件大小需在 1 字节至 25 MB 之间');
      if (importedBytes + fileStats.size > maxTaskImageBytes) throw new Error('单首歌曲的简谱图片总大小不能超过 100 MB');

      const sourceBytes = await readFile(sourcePath);
      const imageType = detectedImageType(sourceBytes);
      if (!imageType) throw new Error('文件内容不是支持的 PNG、JPG 或 WebP 图片');

      const decodedImage = nativeImage.createFromBuffer(sourceBytes);
      const {width, height} = decodedImage.getSize();
      if (decodedImage.isEmpty() || width < 1 || height < 1) throw new Error('图片无法解码');
      if (width > maxImageDimension || height > maxImageDimension) throw new Error('图片尺寸不能超过 30000 × 30000 像素');
      if (width * height > maxImagePixels) throw new Error('图片像素总数不能超过 6000 万');

      const id = randomUUID();
      const relativePath = join('songs', taskId, 'scores', id + imageType.extension);
      const destination = join(dataDirectory(), relativePath);
      await mkdir(dirname(destination), {recursive: true});
      await writeFile(destination, sourceBytes, {flag: 'wx'});

      const asset: ScoreAsset = {
        id,
        name,
        mimeType: imageType.mimeType,
        size: fileStats.size,
        width,
        height,
        relativePath,
        addedAt: new Date().toISOString(),
      };
      task.scoreAssets.push(asset);
      importedBytes += fileStats.size;
    } catch (error) {
      rejected.push({name, reason: error instanceof Error ? error.message : '导入失败'});
    }
  }
  const overLimit = sourcePaths.slice(allowedPaths.length).map((sourcePath) => ({name: basename(sourcePath), reason: '单首歌曲最多导入 20 张简谱图片'}));
  rejected.push(...overLimit);

  if (task.scoreAssets.length > originalAssetCount) {
    if (task.profile) {
      task.profile = Object.fromEntries(Object.entries(task.profile).map(([key, field]) => [key, {...field, confirmed: false}])) as SongProfile;
      task.styleOptions = task.styleOptions.map((style) => ({...style, stale: true, selected: false}));
      task.status = 'review-required';
    } else {
      task.status = 'images-added';
    }
  }
  task.updatedAt = new Date().toISOString();
  return {state: await saveWorkspace(state), rejected, cancelled: false};
}

/** 从任务媒体目录读取并校验一张简谱图片，供预览或识谱请求使用。 */
export async function loadScoreImage(taskId: string, assetId: string): Promise<{mimeType: string; base64: string}> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const asset = task?.scoreAssets.find((item) => item.id === assetId);
  if (!asset) throw new Error('找不到这张简谱图片');

  const root = resolve(dataDirectory());
  const imagePath = resolve(root, asset.relativePath);
  if (!imagePath.startsWith(root + sep)) throw new Error('图片路径无效');
  const bytes = await readFile(imagePath);
  const imageType = detectedImageType(bytes);
  if (!imageType || imageType.mimeType !== asset.mimeType) throw new Error('图片文件校验失败');
  return {mimeType: asset.mimeType, base64: bytes.toString('base64')};
}

/** 保存歌曲资料；整体确认前要求每个字段都已由用户逐项核对。 */
async function saveSongProfileUnsafe(taskId: string, profile: SongProfile, confirmed: boolean): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  if (task.status === 'rendering' || task.status === 'recognizing') throw new Error('识谱或视频生成期间不能修改歌曲资料');
  const validatedProfile = songProfileSchema.parse(profile) as SongProfile;
  if (confirmed && Object.values(validatedProfile).some((field) => !field.confirmed)) throw new Error('请先逐项核对并确认所有歌曲资料字段');
  if (confirmed && !Object.values(validatedProfile).some((field) => field.value !== null && field.value !== '')) throw new Error('至少填写一项歌曲资料后再确认');
  const changed = task.profile && JSON.stringify(Object.values(task.profile).map((field) => field.value)) !== JSON.stringify(Object.values(validatedProfile).map((field) => field.value));
  if (changed) task.styleOptions = task.styleOptions.map((style) => ({...style, stale: true, selected: false}));
  task.profile = Object.fromEntries(Object.entries(validatedProfile).map(([key, field]) => [key, {...field}])) as SongProfile;
  if (confirmed && task.title === '未命名歌曲' && task.profile.songTitle.value) task.title = task.profile.songTitle.value;
  task.status = confirmed ? 'profile-confirmed' : 'review-required';
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 根据已确认的速度与情绪，为当前歌曲创建三种受控模板风格。 */
async function recommendSongStylesUnsafe(taskId: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  if (task.status === 'rendering') throw new Error('视频生成期间不能重新推荐风格');
  if (!task.profile || Object.values(task.profile).some((field) => !field.confirmed)) throw new Error('请先确认这首歌的资料');
  const now = new Date().toISOString();
  const mood = task.profile.mood.value?.toLocaleLowerCase() ?? '';
  const tempo = task.profile.tempoBpm.value ?? 90;
  const calm = /抒情|温柔|安静|舒缓|柔和|calm|soft|gentle|slow/.test(mood) || tempo < 76;
  const energetic = /欢快|明快|活泼|激昂|热烈|快|upbeat|bright|energetic/.test(mood) || tempo > 118;
  const palettes = calm
    ? [['#9c8cff', '#72d4dc', '#182044'], ['#f3c58c', '#e77b9a', '#281b31'], ['#8ac8a5', '#a8b7ff', '#172b37']]
    : energetic
      ? [['#f7a46f', '#ec668a', '#2b1535'], ['#f5d56a', '#4dd0cf', '#112e40'], ['#c49bff', '#ff8e72', '#261b48']]
      : [['#75a7ff', '#7ae0d0', '#111d3b'], ['#e7aa75', '#cc83ce', '#291c3d'], ['#9daf74', '#65a7bb', '#162638']];
  const options = [
    {templateId: 'gradient-flow' as const, name: '流光渐变', description: '柔和色彩沿画面缓慢流动，适合作为主屏背景。', intensity: calm ? 0.55 : energetic ? 0.9 : 0.7},
    {templateId: 'particle-drift' as const, name: '星尘漂移', description: '细小光点按周期漂移，营造空间与层次感。', intensity: calm ? 0.4 : energetic ? 0.72 : 0.58},
    {templateId: 'geometric-pulse' as const, name: '几何脉冲', description: '抽象几何随音乐情绪轻柔呼吸，画面节奏更明确。', intensity: calm ? 0.35 : energetic ? 0.78 : 0.55},
  ];
  task.styleOptions = options.map((option, index) => ({
    id: randomUUID(),
    songTaskId: task.id,
    ...option,
    palette: palettes[index],
    selected: true,
    createdAt: now,
  }));
  task.status = 'styles-ready';
  task.updatedAt = now;
  return saveWorkspace(state);
}

/** 保存当前歌曲的风格勾选状态，拒绝其他歌曲或已过期的风格 ID。 */
async function selectSongStylesUnsafe(taskId: string, styleOptionIds: string[]): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  const selected = new Set(styleOptionIds);
  if (Array.from(selected).some((id) => !task.styleOptions.some((style) => style.id === id && !style.stale))) throw new Error('所选风格不属于这首歌，或已因歌曲资料变化而过期');
  task.styleOptions = task.styleOptions.map((style) => ({...style, selected: selected.has(style.id)}));
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 修改单个风格的动效强度，范围限定为 0 到 150%。 */
async function updateSongStyleIntensityUnsafe(taskId: string, styleOptionId: string, intensity: number): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const style = task?.styleOptions.find((item) => item.id === styleOptionId);
  if (!task || !style) throw new Error('找不到这首歌的风格方案');
  if (style.stale) throw new Error('此风格方案已过期，请先重新推荐');
  if (!Number.isFinite(intensity) || intensity < 0 || intensity > 1.5) throw new Error('动效强度需在 0% 到 150% 之间');
  style.intensity = Math.round(intensity * 100) / 100;
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 按选择创建独立渲染作业，并在作业中冻结风格参数快照。 */
async function createRenderJobsUnsafe(taskId: string, styleOptionIds: string[]): Promise<{state: WorkspaceState; jobs: RenderJob[]}> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  if (task.status !== 'styles-ready' && task.status !== 'rendering' && task.status !== 'completed' && task.status !== 'failed') {
    throw new Error('请先确认歌曲信息并生成风格方案');
  }
  const styleIds = Array.from(new Set(styleOptionIds));
  if (!styleIds.length) throw new Error('请至少选择一种风格');
  if (styleIds.some((id) => !task.styleOptions.some((style) => style.id === id && !style.stale))) throw new Error('所选风格不属于这首歌，或已因歌曲资料变化而过期');
  if (!task.profile || Object.values(task.profile).some((field) => !field.confirmed)) throw new Error('请先确认这首歌的资料');
  const now = new Date().toISOString();
  const jobs: RenderJob[] = styleIds.map((styleOptionId) => ({
    id: randomUUID(),
    songTaskId: task.id,
    styleOptionId,
    styleSnapshot: (() => {
      const style = task.styleOptions.find((item) => item.id === styleOptionId)!;
      return {templateId: style.templateId, palette: [...style.palette], intensity: style.intensity, name: style.name};
    })(),
    status: 'queued',
    progress: 0,
    createdAt: now,
    updatedAt: now,
  }));
  task.renderJobs.push(...jobs);
  task.status = 'rendering';
  task.updatedAt = now;
  return {state: await saveWorkspace(state), jobs};
}

/** 更新渲染作业状态、进度、错误或输出路径，并重算歌曲任务状态。 */
async function updateRenderJobUnsafe(
  taskId: string,
  jobId: string,
  update: {status: RenderJob['status']; progress?: number; outputPath?: string; error?: string},
): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const job = task?.renderJobs.find((item) => item.id === jobId);
  if (!task || !job) throw new Error('找不到视频生成作业');
  job.status = update.status;
  if (update.progress !== undefined) {
    const progress = Math.min(100, Math.round(update.progress));
    job.progress = update.status === 'queued' ? progress : Math.max(job.progress, progress);
  }
  if (update.outputPath !== undefined) job.outputPath = update.outputPath;
  if (update.error !== undefined) job.error = update.error;
  job.updatedAt = new Date().toISOString();
  const active = task.renderJobs.some((item) => item.status === 'queued' || item.status === 'rendering' || item.status === 'validating');
  if (active) task.status = 'rendering';
  else if (task.renderJobs.length && task.renderJobs.every((item) => item.status === 'completed')) task.status = 'completed';
  else if (task.renderJobs.some((item) => item.status === 'failed')) task.status = 'failed';
  else if (task.styleOptions.length) task.status = 'styles-ready';
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 读取并验证渲染作业上下文，确保歌曲资料与风格仍有效。 */
export async function getRenderContext(taskId: string, jobId: string) {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  const job = task?.renderJobs.find((item) => item.id === jobId);
  const style = task?.styleOptions.find((item) => item.id === job?.styleOptionId);
  if (!task || !job || !style) throw new Error('视频生成作业数据不完整');
  if (!task.profile || Object.values(task.profile).some((field) => !field.confirmed) || style.stale) throw new Error('请先确认歌曲资料并重新推荐有效风格');
  return {task, job, style: job.styleSnapshot ?? style};
}

/** 更新歌曲任务状态，用于标记识谱等正在执行的阶段。 */
async function setSongTaskStatusUnsafe(taskId: string, status: SongTask['status']): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  task.status = status;
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 以下公开写接口统一经串行队列执行，避免任务和作业的并发更新互相覆盖。 */
/** 新建歌曲任务并串行保存。 */
export const createSongTask = (title: string) => serializeMutation(() => createSongTaskUnsafe(title));
/** 重命名歌曲任务并串行保存。 */
export const renameSongTask = (taskId: string, title: string) => serializeMutation(() => renameSongTaskUnsafe(taskId, title));
/** 切换选中的歌曲任务并串行保存。 */
export const selectSongTask = (taskId: string | null) => serializeMutation(() => selectSongTaskUnsafe(taskId));
/** 删除歌曲任务并按需清理关联媒体。 */
export const deleteSongTask = (taskId: string, deleteMedia = false) => serializeMutation(() => deleteSongTaskUnsafe(taskId, deleteMedia));
/** 导入并校验简谱图片。 */
export const importScoreImages = (taskId: string, sourcePaths: string[]) => serializeMutation(() => importScoreImagesUnsafe(taskId, sourcePaths));
/** 保存识谱草稿或用户确认后的歌曲资料。 */
export const saveSongProfile = (taskId: string, profile: SongProfile, confirmed: boolean) => serializeMutation(() => saveSongProfileUnsafe(taskId, profile, confirmed));
/** 基于歌曲资料生成一组三风格候选。 */
export const recommendSongStyles = (taskId: string) => serializeMutation(() => recommendSongStylesUnsafe(taskId));
/** 更新歌曲任务中的风格勾选状态。 */
export const selectSongStyles = (taskId: string, styleOptionIds: string[]) => serializeMutation(() => selectSongStylesUnsafe(taskId, styleOptionIds));
/** 修改风格动效强度。 */
export const updateSongStyleIntensity = (taskId: string, styleOptionId: string, intensity: number) => serializeMutation(() => updateSongStyleIntensityUnsafe(taskId, styleOptionId, intensity));
/** 为选中的风格创建渲染作业及参数快照。 */
export const createRenderJobs = (taskId: string, styleOptionIds: string[]) => serializeMutation(() => createRenderJobsUnsafe(taskId, styleOptionIds));
/** 写入渲染作业状态、进度和输出信息。 */
export const updateRenderJob = (
  taskId: string,
  jobId: string,
  update: {status: RenderJob['status']; progress?: number; outputPath?: string; error?: string},
) => serializeMutation(() => updateRenderJobUnsafe(taskId, jobId, update));
/** 更新识谱等歌曲级操作的运行状态。 */
export const setSongTaskStatus = (taskId: string, status: SongTask['status']) => serializeMutation(() => setSongTaskStatusUnsafe(taskId, status));

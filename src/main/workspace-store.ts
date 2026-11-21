import {app, nativeImage} from 'electron';
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import {basename, dirname, join, resolve, sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {createHash} from 'node:crypto';
import {getVideoMetadata} from '@remotion/renderer';
import {z} from 'zod';
import {DEFAULT_RENDER_DURATION_SECONDS, MAX_RENDER_DURATION_SECONDS, MIN_RENDER_DURATION_SECONDS, areFocusedProfileFieldsReviewed, songProfileFingerprint, styleConceptSchema} from '../shared/domain';
import type {AudioImportResult, AudioAsset, PromptVideoJob, RenderJob, ResourceAsset, ResourceImportResult, ScoreAsset, ScoreImportResult, SongProfile, SongTask, StyleConcept, StyleOption, WorkspaceState} from '../shared/domain';
import {audioMapSchema, emotionProfileSchema, normalizeVisualSpec, validateEmotionProfileReferences, visualSpecSchema} from '../shared/visual-spec';
import type {AudioMap, EmotionProfile} from '../shared/visual-spec';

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
const maxAudioBytes = 50 * 1024 * 1024;
const maxResourceImageBytes = 50 * 1024 * 1024;
const maxResourceVideoBytes = 300 * 1024 * 1024;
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
const recommendationCandidateSchema = z.object({
  name: z.string().trim().min(2).max(80),
  description: z.string().trim().min(8).max(300),
  palette: z.array(z.string().regex(/^#[0-9a-fA-F]{6}$/)).min(2).max(5),
  intensity: z.number().min(0).max(1.5),
  concept: styleConceptSchema,
  visualSpec: visualSpecSchema,
  emotionProfile: emotionProfileSchema,
  fallbackUsed: z.boolean().optional(),
  fallbackReason: z.string().max(300).optional(),
}).strict();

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

/** 根据文件扩展名和容器头识别可进入资源库的视频格式。 */
function detectedVideoType(bytes: Buffer, sourcePath: string): {mimeType: string; extension: string} | null {
  const extension = sourcePath.toLowerCase().slice(sourcePath.lastIndexOf('.'));
  const hasFtyp = bytes.length >= 12 && bytes.toString('ascii', 4, 8) === 'ftyp';
  if (hasFtyp && extension === '.mp4') return {mimeType: 'video/mp4', extension: '.mp4'};
  if (hasFtyp && extension === '.mov') return {mimeType: 'video/quicktime', extension: '.mov'};
  if (bytes.length >= 4 && bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3 && extension === '.webm') return {mimeType: 'video/webm', extension: '.webm'};
  return null;
}

/** 返回资源库目录下的安全文件路径，拒绝任务数据中的路径逃逸。 */
function resolveResourcePath(asset: ResourceAsset): string {
  const root = resolve(dataDirectory());
  const assetPath = resolve(root, asset.relativePath);
  const resourceRoot = resolve(root, 'resources');
  if (!assetPath.startsWith(resourceRoot + sep)) throw new Error('资源文件路径无效');
  return assetPath;
}

/** 将资源字节写入资源库，并返回图片尺寸等可展示的元数据。 */
async function storeResourceBytesUnsafe(input: {name: string; bytes: Buffer; kind: 'image' | 'video'; mimeType?: string; source: ResourceAsset['source']; assetKey?: string; prompt?: string}): Promise<ResourceAsset> {
  const imageType = input.kind === 'image' ? detectedImageType(input.bytes) : null;
  const videoType = input.kind === 'video' ? detectedVideoType(input.bytes, input.name) : null;
  if (input.kind === 'image' && !imageType) throw new Error('生成结果不是支持的 PNG、JPG 或 WebP 图片');
  if (input.kind === 'video' && !videoType) throw new Error('视频必须是 MP4、MOV 或 WebM 文件');
  const mediaType = imageType ?? videoType;
  if (!mediaType) throw new Error('资源格式不受支持');
  const maxBytes = input.kind === 'image' ? maxResourceImageBytes : maxResourceVideoBytes;
  if (input.bytes.length < 1 || input.bytes.length > maxBytes) throw new Error(input.kind === 'image' ? '图片资源不能超过 50 MB' : '视频资源不能超过 300 MB');
  let width: number | undefined;
  let height: number | undefined;
  if (input.kind === 'image') {
    const image = nativeImage.createFromBuffer(input.bytes);
    const size = image.getSize();
    if (image.isEmpty() || size.width < 1 || size.height < 1) throw new Error('图片资源无法解码');
    if (size.width > maxImageDimension || size.height > maxImageDimension || size.width * size.height > maxImagePixels) throw new Error('图片资源尺寸过大');
    width = size.width;
    height = size.height;
  }
  const id = randomUUID();
  const extension = mediaType.extension;
  const relativePath = join('resources', id + extension);
  const destination = join(dataDirectory(), relativePath);
  await mkdir(dirname(destination), {recursive: true});
  await writeFile(destination, input.bytes, {flag: 'wx'});
  let durationSeconds: number | undefined;
  if (input.kind === 'video') {
    try {
      const metadata = await getVideoMetadata(destination, {logLevel: 'error'});
      if (!Number.isFinite(metadata.width) || !Number.isFinite(metadata.height) || metadata.durationInSeconds === null || !Number.isFinite(metadata.durationInSeconds) || metadata.durationInSeconds < 0.5) throw new Error('未能读取视频时长或画面尺寸');
      width = metadata.width;
      height = metadata.height;
      durationSeconds = metadata.durationInSeconds ?? undefined;
    } catch (error) {
      await rm(destination, {force: true});
      throw new Error(`无法解析视频素材：${error instanceof Error ? error.message : '格式或编码不受支持'}`);
    }
  }
  const promptFingerprint = input.prompt ? createHash('sha256').update(input.prompt.trim().toLocaleLowerCase()).digest('hex') : undefined;
  const name = input.source === 'generated' ? input.name.replace(/\.[^.]+$/, extension) : input.name;
  return {id, name, kind: input.kind, mimeType: input.mimeType ?? mediaType.mimeType, size: input.bytes.length, width, height, durationSeconds, relativePath, source: input.source, assetKey: input.assetKey, prompt: input.prompt, promptFingerprint, tags: [], createdAt: new Date().toISOString()};
}

/** 读取并检查真实图片内容、文件大小和解码后的像素规格。 */
async function readValidatedScoreSource(sourcePath: string) {
  const fileStats = await stat(sourcePath);
  if (!fileStats.isFile()) throw new Error('不是普通文件');
  // 先检查文件系统元数据，避免对明显超限的文件分配完整内存并读取内容。
  if (fileStats.size < 1 || fileStats.size > maxImageBytes) throw new Error('文件大小需在 1 字节至 25 MB 之间');
  const bytes = await readFile(sourcePath);
  if (bytes.length === 0 || bytes.length > maxImageBytes) throw new Error('文件大小需在 1 字节至 25 MB 之间');
  const imageType = detectedImageType(bytes);
  if (!imageType) throw new Error('文件内容不是支持的 PNG、JPG 或 WebP 图片');
  const decodedImage = nativeImage.createFromBuffer(bytes);
  const {width, height} = decodedImage.getSize();
  if (decodedImage.isEmpty() || width < 1 || height < 1) throw new Error('图片无法解码');
  if (width > maxImageDimension || height > maxImageDimension) throw new Error('图片尺寸不能超过 30000 × 30000 像素');
  if (width * height > maxImagePixels) throw new Error('图片像素总数不能超过 6000 万');
  return {bytes, imageType, width, height, name: basename(sourcePath)};
}

/** 将校验通过的简谱图片写入当前歌曲的隔离媒体目录。 */
async function storeValidatedScoreImage(taskId: string, image: Awaited<ReturnType<typeof readValidatedScoreSource>>): Promise<ScoreAsset> {
  const id = randomUUID();
  const relativePath = join('songs', taskId, 'scores', id + image.imageType.extension);
  const destination = join(dataDirectory(), relativePath);
  await mkdir(dirname(destination), {recursive: true});
  await writeFile(destination, image.bytes, {flag: 'wx'});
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
  const hasActiveRender = task.renderJobs.some((job) => job.status === 'planning' || job.status === 'queued' || job.status === 'rendering' || job.status === 'validating');
  if (task.status === 'rendering' || task.status === 'recognizing' || hasActiveRender) {
    throw new Error('识谱或视频生成期间不能修改这首歌的简谱');
  }
}

/** 简谱图片变化后，保留资料草稿但要求重新确认并刷新风格。 */
function invalidateScoreDerivedData(task: SongTask) {
  task.audiomap = undefined;
  if (task.profile) {
    task.profileConfirmed = false;
    task.profile = Object.fromEntries(Object.entries(task.profile).map(([key, field]) => [key, {...field, confirmed: false}])) as SongProfile;
    task.styleOptions = task.styleOptions.map((style) => ({...style, stale: true, selected: false}));
    task.status = 'review-required';
  } else {
    task.status = task.scoreAssets.length ? 'images-added' : 'created';
  }
}

/** 音频或简谱输入改变后，使依赖旧音乐资料的视觉方案过期。 */
function invalidateMusicDerivedData(task: SongTask) {
  task.audiomap = undefined;
  task.styleOptions = task.styleOptions.map((style) => ({...style, stale: true, selected: false}));
  task.status = task.profileConfirmed ? 'profile-confirmed' : task.profile ? 'review-required' : task.scoreAssets.length || task.audioAsset ? 'images-added' : 'created';
}

/** 按音频文件签名识别受支持的本地音频格式。 */
function detectAudioMime(bytes: Buffer, sourcePath: string): {mimeType: string; extension: string} | null {
  const extension = sourcePath.toLowerCase().slice(sourcePath.lastIndexOf('.'));
  if (extension === '.mp3' && (bytes.subarray(0, 3).toString('ascii') === 'ID3' || (bytes[0] === 0xff && (bytes[1]! & 0xe0) === 0xe0))) return {mimeType: 'audio/mpeg', extension: '.mp3'};
  if (extension === '.wav' && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return {mimeType: 'audio/wav', extension: '.wav'};
  if (extension === '.m4a' && bytes.toString('ascii', 4, 8) === 'ftyp') return {mimeType: 'audio/mp4', extension: '.m4a'};
  if (extension === '.flac' && bytes.toString('ascii', 0, 4) === 'fLaC') return {mimeType: 'audio/flac', extension: '.flac'};
  if (extension === '.ogg' && bytes.toString('ascii', 0, 4) === 'OggS') return {mimeType: 'audio/ogg', extension: '.ogg'};
  return null;
}

/** 校验并将唯一音频源保存到歌曲任务的本地工作区。 */
async function importAudioFileUnsafe(taskId: string, sourcePath: string): Promise<AudioImportResult> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  assertScoreTaskEditable(task);
  const fileStats = await stat(sourcePath);
  if (!fileStats.isFile() || fileStats.size < 1 || fileStats.size > maxAudioBytes) return {state, rejected: '音频文件需为有效普通文件且不超过 50 MB', cancelled: false};
  const bytes = await readFile(sourcePath);
  const audioType = detectAudioMime(bytes, sourcePath);
  if (!audioType) return {state, rejected: '仅支持有效的 MP3、WAV、M4A、FLAC 或 OGG 音频', cancelled: false};
  const id = randomUUID();
  const relativePath = join('songs', taskId, 'audio', id + audioType.extension);
  const destination = join(dataDirectory(), relativePath);
  await mkdir(dirname(destination), {recursive: true});
  await writeFile(destination, bytes, {flag: 'wx'});
  const previous = task.audioAsset;
  task.audioAsset = {id, name: basename(sourcePath), mimeType: audioType.mimeType, size: bytes.length, relativePath, addedAt: new Date().toISOString()};
  invalidateMusicDerivedData(task);
  task.updatedAt = new Date().toISOString();
  const saved = await saveWorkspace(state);
  if (previous) await rm(join(dataDirectory(), previous.relativePath), {force: true}).catch(() => undefined);
  return {state: saved, rejected: null, cancelled: false};
}

/** 仅允许访问工作区内记录的简谱文件，防止任务数据中的路径逃逸。 */
function resolveScoreAssetPath(asset: ScoreAsset): string {
  const root = resolve(dataDirectory());
  const assetPath = resolve(root, asset.relativePath);
  if (!assetPath.startsWith(root + sep)) throw new Error('简谱图片路径无效');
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
  await mkdir(dataDirectory(), {recursive: true});
  try {
    const parsed = JSON.parse(await readFile(statePath(), 'utf8')) as WorkspaceState;
    if (parsed.schemaVersion !== 1 || !Array.isArray(parsed.tasks)) {
      throw new Error('工作区数据格式无效');
    }
    return {...parsed, resources: Array.isArray(parsed.resources) ? parsed.resources.map((resource) => ({...resource, tags: Array.isArray(resource.tags) ? resource.tags : []})) : [], promptVideoJobs: Array.isArray(parsed.promptVideoJobs) ? parsed.promptVideoJobs : []};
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

/** 新建由唯一 ID 标识的歌曲任务；显示名称可以与其他任务重复。 */
async function createSongTaskUnsafe(title: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const now = new Date().toISOString();
  const task: SongTask = {
    id: randomUUID(),
    title: title.trim() || '未命名歌曲',
    status: 'created',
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
  if (task?.status === 'recognizing' || task?.renderJobs.some((job) => job.status === 'planning' || job.status === 'queued' || job.status === 'rendering' || job.status === 'validating')) {
    throw new Error('这首歌还有识谱或视频作业正在运行，请等待结束后再删除');
  }
  if (deleteMedia && task) {
    const mediaRoot = resolve(dataDirectory());
    for (const asset of task.scoreAssets) {
      const imagePath = resolve(mediaRoot, asset.relativePath);
      if (imagePath.startsWith(mediaRoot + sep)) await rm(imagePath, {force: true});
    }
    if (task.audioAsset) {
      const audioPath = resolve(mediaRoot, task.audioAsset.relativePath);
      if (audioPath.startsWith(mediaRoot + sep)) await rm(audioPath, {force: true});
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
async function importScoreImagesUnsafe(taskId: string, sourcePaths: string[], replaceAssetId?: string): Promise<ScoreImportResult> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  assertScoreTaskEditable(task);
  const replaceIndex = replaceAssetId ? task.scoreAssets.findIndex((asset) => asset.id === replaceAssetId) : -1;
  if (replaceAssetId && replaceIndex < 0) throw new Error('找不到要替换的简谱图片');
  if (replaceAssetId && sourcePaths.length !== 1) throw new Error('替换操作只能选择一张简谱图片');

  const importRestriction = !replaceAssetId && task.scoreAssets.length > 0
    ? '当前歌曲任务已有简谱图片，请使用图片上的“替换”操作。'
    : !replaceAssetId && sourcePaths.length > 1
      ? '每个歌曲任务只能上传一张简谱图片，请只选择一个文件。'
      : null;
  if (importRestriction) {
    return {
      state,
      rejected: sourcePaths.map((sourcePath) => ({name: basename(sourcePath), reason: importRestriction})),
      cancelled: false,
    };
  }

  const rejected: ScoreImportResult['rejected'] = [];
  const oldAsset = replaceIndex >= 0 ? task.scoreAssets[replaceIndex] : null;
  let importedBytes = task.scoreAssets.reduce((sum, asset) => sum + asset.size, 0) - (oldAsset?.size ?? 0);
  const allowedPaths = sourcePaths.slice(0, 1);
  let importedCount = 0;
  for (const sourcePath of allowedPaths) {
    const name = basename(sourcePath);
    try {
      const validated = await readValidatedScoreSource(sourcePath);
      if (importedBytes + validated.bytes.length > maxTaskImageBytes) throw new Error('单首歌曲的简谱图片总大小不能超过 100 MB');
      const asset = await storeValidatedScoreImage(taskId, validated);
      if (replaceIndex >= 0) task.scoreAssets[replaceIndex] = asset;
      else task.scoreAssets.push(asset);
      importedBytes += asset.size;
      importedCount++;
    } catch (error) {
      rejected.push({name, reason: error instanceof Error ? error.message : '导入失败'});
    }
  }
  const overLimit = sourcePaths.slice(allowedPaths.length).map((sourcePath) => ({name: basename(sourcePath), reason: '每个歌曲任务只能上传一张简谱图片'}));
  rejected.push(...overLimit);

  if (importedCount > 0) {
    invalidateScoreDerivedData(task);
  }
  task.updatedAt = new Date().toISOString();
  const saved = await saveWorkspace(state);
  if (oldAsset && importedCount > 0) await rm(resolveScoreAssetPath(oldAsset), {force: true}).catch(() => undefined);
  return {state: saved, rejected, cancelled: false};
}

/** 删除一张简谱图片并使依赖原图的歌曲资料重新进入审核。 */
async function removeScoreAssetUnsafe(taskId: string, assetId: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  assertScoreTaskEditable(task);
  const index = task.scoreAssets.findIndex((asset) => asset.id === assetId);
  if (index < 0) throw new Error('找不到要删除的简谱图片');
  const [removed] = task.scoreAssets.splice(index, 1);
  invalidateScoreDerivedData(task);
  task.updatedAt = new Date().toISOString();
  const saved = await saveWorkspace(state);
  await rm(resolveScoreAssetPath(removed), {force: true}).catch(() => undefined);
  return saved;
}

/** 从本地工作区删除音频源并将旧音乐骨架和风格方案过期。 */
async function removeAudioAssetUnsafe(taskId: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task?.audioAsset) throw new Error('找不到这首歌的音频文件');
  assertScoreTaskEditable(task);
  const oldAsset = task.audioAsset;
  task.audioAsset = undefined;
  invalidateMusicDerivedData(task);
  task.updatedAt = new Date().toISOString();
  const saved = await saveWorkspace(state);
  await rm(join(dataDirectory(), oldAsset.relativePath), {force: true}).catch(() => undefined);
  return saved;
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

/** 读取歌曲任务内的音频并返回给本地解码器使用。 */
export async function loadAudioData(taskId: string): Promise<{mimeType: string; base64: string}> {
  const state = await loadWorkspace();
  const asset = state.tasks.find((item) => item.id === taskId)?.audioAsset;
  if (!asset) throw new Error('找不到这首歌的音频文件');
  const root = resolve(dataDirectory());
  const audioPath = resolve(root, asset.relativePath);
  if (!audioPath.startsWith(root + sep)) throw new Error('音频文件路径无效');
  const bytes = await readFile(audioPath);
  const detected = detectAudioMime(bytes, audioPath);
  if (!detected || detected.mimeType !== asset.mimeType) throw new Error('音频文件校验失败');
  return {mimeType: asset.mimeType, base64: bytes.toString('base64')};
}

/** 保存本机提取的音乐骨架，并使依赖旧骨架的视觉方案过期。 */
async function saveAudioMapUnsafe(taskId: string, input: unknown): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  assertScoreTaskEditable(task);
  const audiomap = audioMapSchema.parse(input) as AudioMap;
  if (audiomap.source === 'audio' && !task.audioAsset) throw new Error('音频分析结果没有关联本地音频文件');
  if (audiomap.source === 'score-reference' && task.audioAsset) throw new Error('已有音频时必须使用音频优先分析结果');
  task.audiomap = audiomap;
  task.styleOptions = task.styleOptions.map((style) => ({...style, stale: true, selected: false}));
  if (task.profileConfirmed) task.status = 'profile-confirmed';
  task.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 导入图片或视频到全局资源库，并保留资源文件与工作区记录的一致性。 */
async function importResourcesUnsafe(sourcePaths: string[]): Promise<ResourceImportResult> {
  const state = await loadWorkspace();
  const rejected: ResourceImportResult['rejected'] = [];
  let changed = false;
  for (const sourcePath of sourcePaths) {
    const name = basename(sourcePath);
    try {
      const fileStats = await stat(sourcePath);
      if (!fileStats.isFile()) throw new Error('不是普通文件');
      if (fileStats.size < 1 || fileStats.size > maxResourceVideoBytes) throw new Error('资源文件不能超过 300 MB');
      const bytes = await readFile(sourcePath);
      const imageType = detectedImageType(bytes);
      const videoType = detectedVideoType(bytes, sourcePath);
      if (!imageType && !videoType) throw new Error('仅支持 PNG、JPG、WebP、MP4、MOV 或 WebM');
      const kind = imageType ? 'image' : 'video';
      const resource = await storeResourceBytesUnsafe({name, bytes, kind, source: 'imported', assetKey: name.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '_').slice(0, 80) || undefined});
      state.resources.push(resource);
      changed = true;
    } catch (error) {
      rejected.push({name, reason: error instanceof Error ? error.message : '资源导入失败'});
    }
  }
  const saved = changed ? await saveWorkspace(state) : state;
  return {state: saved, rejected, cancelled: false};
}

/** 读取资源库中的图片或视频，供预览和 Remotion 模板使用。 */
export async function loadResourceData(resourceId: string): Promise<{mimeType: string; base64: string}> {
  const state = await loadWorkspace();
  const resource = state.resources.find((item) => item.id === resourceId);
  if (!resource) throw new Error('找不到资源库文件');
  const bytes = await readFile(resolveResourcePath(resource));
  return {mimeType: resource.mimeType, base64: bytes.toString('base64')};
}

/** 返回资源库文件的校验后路径，仅供主进程的本地资源服务读取。 */
export async function getResourceFilePath(resourceId: string): Promise<{path: string; mimeType: string}> {
  const state = await loadWorkspace();
  const resource = state.resources.find((item) => item.id === resourceId);
  if (!resource) throw new Error('找不到资源库文件');
  const path = resolveResourcePath(resource);
  await stat(path);
  return {path, mimeType: resource.mimeType};
}

/** 按素材键查找可复用的资源，优先返回文件仍存在的记录。 */
export async function findResourceByAssetKey(assetKey: string, kind: ResourceAsset['kind']): Promise<ResourceAsset | null> {
  const state = await loadWorkspace();
  const resource = [...state.resources].reverse().find((item) => item.assetKey === assetKey && item.kind === kind);
  if (!resource) return null;
  try { await stat(resolveResourcePath(resource)); return resource; } catch { return null; }
}

/** 按模型给出的语义关键词匹配本地资源名称、标签和图片生成描述。 */
export async function findResourceBySearchTerms(searchTerms: string[], kind: ResourceAsset['kind']): Promise<ResourceAsset | null> {
  const state = await loadWorkspace();
  const terms = searchTerms.map((term) => term.trim().toLocaleLowerCase()).filter(Boolean);
  const matches = state.resources.filter((item) => item.kind === kind).map((item) => {
    const haystack = [item.name, ...item.tags, item.prompt ?? ''].join(' ').toLocaleLowerCase();
    return {item, score: terms.filter((term) => haystack.includes(term)).length};
  }).filter((entry) => entry.score > 0).sort((left, right) => right.score - left.score);
  for (const entry of matches) {
    try { await stat(resolveResourcePath(entry.item)); return entry.item; } catch { /* 跳过已丢失的资源文件。 */ }
  }
  return null;
}

/** 将模型生成的图片加入资源库；同一素材键已有文件时直接复用。 */
async function saveGeneratedImageUnsafe(name: string, bytes: Buffer, assetKey: string, prompt: string): Promise<ResourceAsset> {
  const state = await loadWorkspace();
  const existing = [...state.resources].reverse().find((item) => item.assetKey === assetKey && item.kind === 'image');
  if (existing) {
    try { await stat(resolveResourcePath(existing)); return existing; } catch { /* 文件丢失时重新生成并补回资源库。 */ }
  }
  const resource = await storeResourceBytesUnsafe({name, bytes, kind: 'image', source: 'generated', assetKey, prompt});
  state.resources.push(resource);
  await saveWorkspace(state);
  return resource;
}

/** 将成功导出的视频复制到资源库，供用户集中查看和后续复用。 */
async function saveRenderedVideoUnsafe(sourcePath: string, name: string, tags: string[]): Promise<WorkspaceState> {
  return (await saveRenderedVideoResultUnsafe(sourcePath, name, tags)).state;
}

/** 将成功导出的视频复制到资源库，并返回刚创建的资源记录。 */
async function saveRenderedVideoResultUnsafe(sourcePath: string, name: string, tags: string[], prompt?: string): Promise<{state: WorkspaceState; resource: ResourceAsset}> {
  const state = await loadWorkspace();
  const fileStats = await stat(sourcePath);
  if (!fileStats.isFile() || fileStats.size < 1 || fileStats.size > maxResourceVideoBytes) throw new Error('视频过大，无法复制到资源库');
  const bytes = await readFile(sourcePath);
  const resource = await storeResourceBytesUnsafe({name, bytes, kind: 'video', source: 'rendered', assetKey: `rendered_${randomUUID()}`, prompt});
  resource.tags = tags.filter(Boolean).slice(0, 12);
  state.resources.push(resource);
  return {state: await saveWorkspace(state), resource};
}

/** 从资源库删除一个文件及其记录。 */
async function removeResourceUnsafe(resourceId: string): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const index = state.resources.findIndex((item) => item.id === resourceId);
  if (index < 0) throw new Error('找不到要删除的资源');
  const [resource] = state.resources.splice(index, 1);
  const saved = await saveWorkspace(state);
  await rm(resolveResourcePath(resource!), {force: true}).catch(() => undefined);
  return saved;
}

/** 保存歌曲资料；仅内部识谱结果可在识谱状态写入，用户编辑仍受并发保护。 */
async function saveSongProfileUnsafe(taskId: string, profile: SongProfile, confirmed: boolean, recognitionResult = false): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  if (task.status === 'rendering' || (task.status === 'recognizing' && !recognitionResult)) throw new Error('识谱或视频生成期间不能修改歌曲资料');
  if (recognitionResult && task.status !== 'recognizing') throw new Error('识谱状态已变化，请重新发起识谱');
  const validatedProfile = songProfileSchema.parse(profile) as SongProfile;
  if (confirmed && !areFocusedProfileFieldsReviewed(validatedProfile)) throw new Error('请先重点复核低置信或暂未识别的字段');
  if (confirmed && !Object.values(validatedProfile).some((field) => field.value !== null && field.value !== '')) throw new Error('至少填写一项歌曲资料后再确认');
  const changed = task.profile && JSON.stringify(Object.values(task.profile).map((field) => field.value)) !== JSON.stringify(Object.values(validatedProfile).map((field) => field.value));
  if (changed) task.styleOptions = task.styleOptions.map((style) => ({...style, stale: true, selected: false}));
  task.profile = Object.fromEntries(Object.entries(validatedProfile).map(([key, field]) => [key, {...field, confirmed: confirmed || field.confirmed}])) as SongProfile;
  task.profileConfirmed = confirmed;
  if (confirmed && task.title === '未命名歌曲' && task.profile.songTitle.value) task.title = task.profile.songTitle.value;
  task.status = confirmed ? 'profile-confirmed' : 'review-required';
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
  if (!task) throw new Error('找不到这首歌的任务');
  if (task.status === 'rendering') throw new Error('视频生成期间不能重新推荐风格');
  if (!task.profileConfirmed || !task.profile || !areFocusedProfileFieldsReviewed(task.profile)) throw new Error('请先确认这首歌的资料');
  if (songProfileFingerprint(task.profile) !== expectedProfileFingerprint) throw new Error('歌曲资料已在推荐期间变化，请重新生成方案');
  const validatedAudiomap = audioMapSchema.parse(audiomap) as AudioMap;
  const validatedEmotionProfile = emotionProfileSchema.parse(emotionProfile);
  const profileReferenceIssues = validateEmotionProfileReferences(validatedEmotionProfile, validatedAudiomap);
  if (profileReferenceIssues.length) throw new Error(`情绪画像引用了不存在的音乐段落：${profileReferenceIssues.join('；')}`);
  const validatedCandidates = z.array(recommendationCandidateSchema).length(3).parse(candidates);
  const now = new Date().toISOString();
  task.audiomap = validatedAudiomap;
  task.styleOptions = validatedCandidates.map((candidate) => {
    const styleId = randomUUID();
    const assetKeys = new Map((candidate.visualSpec.planned_assets ?? []).map((asset) => [asset.asset_key, `a${styleId.slice(0, 8)}_${asset.asset_key.slice(0, 60)}`]));
    const scopedSpec = {
      ...candidate.visualSpec,
      planned_assets: candidate.visualSpec.planned_assets?.map((asset) => ({...asset, asset_key: assetKeys.get(asset.asset_key)!})),
      elements: candidate.visualSpec.elements.map((element) => {
        if (element.type !== 'image_asset' && element.type !== 'video_asset') return element;
        const oldKey = String(element.params.asset_key ?? '');
        return {...element, params: {...element.params, asset_key: assetKeys.get(oldKey) ?? oldKey}};
      }),
    };
    const validatedSpec = normalizeVisualSpec(scopedSpec, validatedAudiomap);
    return ({
    id: styleId,
    songTaskId: task.id,
    ...candidate,
    visualSpec: validatedSpec.spec,
    emotionProfile: validatedEmotionProfile,
    fallbackUsed: Boolean(candidate.fallbackUsed || validatedSpec.fallback),
    fallbackReason: candidate.fallbackReason || (validatedSpec.fallback ? validatedSpec.issues.map((issue) => issue.message).join('；') : undefined),
    // 先让用户看清候选并主动选择，避免点击导出时意外启动全部风格。
    selected: false,
    createdAt: now,
  });
  });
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
async function createRenderJobsUnsafe(
  taskId: string,
  styleOptionIds: string[],
  durationSeconds: number,
  allowRemoteImageGeneration: boolean,
): Promise<{state: WorkspaceState; jobs: RenderJob[]}> {
  const state = await loadWorkspace();
  const task = state.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  if (task.status !== 'styles-ready' && task.status !== 'rendering' && task.status !== 'completed' && task.status !== 'failed') {
    throw new Error('请先确认歌曲信息并生成风格方案');
  }
  const styleIds = Array.from(new Set(styleOptionIds));
  if (!styleIds.length) throw new Error('请至少选择一种风格');
  if (styleIds.some((id) => !task.styleOptions.some((style) => style.id === id && !style.stale))) throw new Error('所选风格不属于这首歌，或已因歌曲资料变化而过期');
  if (!task.profileConfirmed || !task.profile || !areFocusedProfileFieldsReviewed(task.profile)) throw new Error('请先确认这首歌的资料');
  if (!Number.isInteger(durationSeconds) || durationSeconds < MIN_RENDER_DURATION_SECONDS || durationSeconds > MAX_RENDER_DURATION_SECONDS) {
    throw new Error(`视频时长必须是 ${MIN_RENDER_DURATION_SECONDS} 到 ${MAX_RENDER_DURATION_SECONDS} 秒的整数`);
  }
  const now = new Date().toISOString();
  const jobs: RenderJob[] = styleIds.map((styleOptionId) => ({
    id: randomUUID(),
    songTaskId: task.id,
    styleOptionId,
    styleSnapshot: (() => {
      const style = task.styleOptions.find((item) => item.id === styleOptionId)!;
      return {
        palette: [...style.palette],
        intensity: style.intensity,
        name: style.name,
        concept: style.concept ? structuredClone(style.concept) : undefined,
      };
    })(),
    visualSpec: (() => {
      const style = task.styleOptions.find((item) => item.id === styleOptionId)!;
      if (!style.visualSpec) throw new Error('所选视觉方案缺少模板规格，请重新生成视觉方案');
      const normalized = normalizeVisualSpec({...style.visualSpec, duration_seconds: durationSeconds, fps: 30, resolution: {width: 1920, height: 1080}}, task.audiomap);
      const requestedIntensity = Math.min(1.5, Math.max(0, style.intensity));
      const baseOpacity = normalized.spec.elements.reduce((sum, element) => sum + element.opacity, 0);
      const adjusted = Math.min(requestedIntensity, baseOpacity > 0 ? 2.5 / baseOpacity : requestedIntensity);
      const spec = {...normalized.spec, elements: normalized.spec.elements.map((element) => ({
        ...element,
        opacity: Math.min(1, element.opacity * adjusted),
        params: Object.fromEntries(Object.entries(element.params).map(([key, value]) => [key, ['speed', 'drift_amount', 'intensity'].includes(key) && typeof value === 'number' ? Math.max(0, Math.min(1, value * adjusted)) : value])),
      }))};
      return visualSpecSchema.parse({...spec, duration_seconds: durationSeconds});
    })(),
    emotionProfile: task.styleOptions.find((item) => item.id === styleOptionId)?.emotionProfile,
    audiomap: task.audiomap ? structuredClone(task.audiomap) : undefined,
    allowRemoteImageGeneration,
    fallbackUsed: task.styleOptions.find((item) => item.id === styleOptionId)?.fallbackUsed,
    fallbackReason: task.styleOptions.find((item) => item.id === styleOptionId)?.fallbackReason,
    durationSeconds,
    status: 'planning',
    progress: 0,
    createdAt: now,
    updatedAt: now,
  }));
  task.renderJobs.push(...jobs);
  task.renderDurationSeconds = durationSeconds;
  task.status = 'rendering';
  task.updatedAt = now;
  return {state: await saveWorkspace(state), jobs};
}

/** 保存独立提示词视频作业，冻结通过本地 Schema 的视觉规格。 */
async function createPromptVideoJobUnsafe(prompt: string, durationSeconds: number, spec: unknown, planner: string, useConfiguredModel: boolean): Promise<{state: WorkspaceState; job: PromptVideoJob}> {
  const state = await loadWorkspace();
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt || cleanPrompt.length > 1200) throw new Error('提示词必须为 1 到 1200 个字符');
  if (!Number.isInteger(durationSeconds) || durationSeconds < MIN_RENDER_DURATION_SECONDS || durationSeconds > MAX_RENDER_DURATION_SECONDS) throw new Error(`视频时长必须是 ${MIN_RENDER_DURATION_SECONDS} 到 ${MAX_RENDER_DURATION_SECONDS} 秒的整数`);
  const visualSpec = visualSpecSchema.parse(spec);
  if (visualSpec.duration_seconds !== durationSeconds || visualSpec.composition_id !== 'LoopBackground') throw new Error('提示词视觉规格与渲染参数不一致');
  const now = new Date().toISOString();
  const job: PromptVideoJob = {id: randomUUID(), prompt: cleanPrompt, durationSeconds, visualSpec, planner: planner.slice(0, 120), useConfiguredModel, status: 'queued', progress: 0, createdAt: now, updatedAt: now};
  state.promptVideoJobs.unshift(job);
  return {state: await saveWorkspace(state), job};
}

/** 更新独立提示词视频作业的状态、输出或错误。 */
async function updatePromptVideoJobUnsafe(jobId: string, update: {status?: PromptVideoJob['status']; progress?: number; outputPath?: string; resourceId?: string; error?: string; visualSpec?: unknown; planner?: string}): Promise<WorkspaceState> {
  const state = await loadWorkspace();
  const job = state.promptVideoJobs.find((item) => item.id === jobId);
  if (!job) throw new Error('找不到提示词视频作业');
  if (update.status) job.status = update.status;
  if (update.progress !== undefined) job.progress = Math.max(0, Math.min(100, Math.round(update.progress)));
  if (update.outputPath !== undefined) job.outputPath = update.outputPath;
  if (update.resourceId !== undefined) job.resourceId = update.resourceId;
  if (update.error !== undefined) job.error = update.error.slice(0, 500);
  if (update.visualSpec !== undefined) job.visualSpec = visualSpecSchema.parse(update.visualSpec);
  if (update.planner !== undefined) job.planner = update.planner.slice(0, 120);
  job.updatedAt = new Date().toISOString();
  return saveWorkspace(state);
}

/** 更新渲染作业状态、进度、错误或输出路径，并重算歌曲任务状态。 */
async function updateRenderJobUnsafe(
  taskId: string,
  jobId: string,
  update: {status: RenderJob['status']; progress?: number; outputPath?: string; error?: string; log?: string},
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
  if (update.log?.trim()) {
    const message = update.log.trim().slice(0, 500);
    job.logs = [...(job.logs ?? []), {at: new Date().toISOString(), message}].slice(-100);
  }
  job.updatedAt = new Date().toISOString();
  const latestJobsByStyle = new Map<string, RenderJob>();
  for (const item of task.renderJobs) {
    const previous = latestJobsByStyle.get(item.styleOptionId);
    if (!previous || Date.parse(item.createdAt) >= Date.parse(previous.createdAt)) latestJobsByStyle.set(item.styleOptionId, item);
  }
  const latestJobs = [...latestJobsByStyle.values()];
  const active = latestJobs.some((item) => item.status === 'planning' || item.status === 'queued' || item.status === 'rendering' || item.status === 'validating');
  if (active) task.status = 'rendering';
  else if (latestJobs.length && latestJobs.every((item) => item.status === 'completed')) task.status = 'completed';
  else if (latestJobs.some((item) => item.status === 'failed')) task.status = 'failed';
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
  if (!task.profileConfirmed || !task.profile || !areFocusedProfileFieldsReviewed(task.profile) || style.stale) throw new Error('请先确认歌曲资料并重新推荐有效风格');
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
/** 校验并导入歌曲任务的本地音频文件。 */
export const importAudioFile = (taskId: string, sourcePath: string) => serializeMutation(() => importAudioFileUnsafe(taskId, sourcePath));
/** 删除歌曲任务的本地音频文件。 */
export const removeAudioAsset = (taskId: string) => serializeMutation(() => removeAudioAssetUnsafe(taskId));
/** 保存浏览器本地分析得到的音乐骨架。 */
export const saveAudioMap = (taskId: string, audiomap: unknown) => serializeMutation(() => saveAudioMapUnsafe(taskId, audiomap));
/** 导入图片或视频到全局资源库。 */
export const importResources = (sourcePaths: string[]) => serializeMutation(() => importResourcesUnsafe(sourcePaths));
/** 保存模型生成的图片并按素材键去重。 */
export const saveGeneratedImage = (name: string, bytes: Buffer, assetKey: string, prompt: string) => serializeMutation(() => saveGeneratedImageUnsafe(name, bytes, assetKey, prompt));
/** 复制已导出的视频到全局资源库。 */
export const saveRenderedVideo = (sourcePath: string, name: string, tags: string[]) => serializeMutation(() => saveRenderedVideoUnsafe(sourcePath, name, tags));
export const saveRenderedVideoWithResource = (sourcePath: string, name: string, tags: string[], prompt?: string) => serializeMutation(() => saveRenderedVideoResultUnsafe(sourcePath, name, tags, prompt));
/** 删除资源库中的图片或视频。 */
export const removeResource = (resourceId: string) => serializeMutation(() => removeResourceUnsafe(resourceId));
/** 替换歌曲任务中的单张简谱图片。 */
export const replaceScoreAsset = (taskId: string, assetId: string, sourcePath: string) => serializeMutation(() => importScoreImagesUnsafe(taskId, [sourcePath], assetId));
/** 删除一张歌曲简谱图片并使相关资料重新进入审核。 */
export const removeScoreAsset = (taskId: string, assetId: string) => serializeMutation(() => removeScoreAssetUnsafe(taskId, assetId));
/** 保存用户编辑或确认后的歌曲资料。 */
export const saveSongProfile = (taskId: string, profile: SongProfile, confirmed: boolean) => serializeMutation(() => saveSongProfileUnsafe(taskId, profile, confirmed));
/** 识谱结果自动保存并确认，要求任务仍处于识谱状态。 */
export const saveRecognizedSongProfile = (taskId: string, profile: SongProfile) => serializeMutation(() => {
  const hasRecognizedValues = Object.values(profile).some(
    (field) => field.value !== null && field.value !== '',
  );
  const confirmedProfile = Object.fromEntries(
    Object.entries(profile).map(([key, field]) => [key, {...field, confirmed: hasRecognizedValues}]),
  ) as SongProfile;
  return saveSongProfileUnsafe(taskId, confirmedProfile, hasRecognizedValues, true);
});
/** 基于歌曲资料生成一组三风格候选。 */
export const saveRecommendedSongStyles = (taskId: string, expectedProfileFingerprint: string, audiomap: AudioMap, emotionProfile: EmotionProfile, candidates: unknown) => serializeMutation(() => saveRecommendedSongStylesUnsafe(taskId, expectedProfileFingerprint, audiomap, emotionProfile, candidates));
/** 更新歌曲任务中的风格勾选状态。 */
export const selectSongStyles = (taskId: string, styleOptionIds: string[]) => serializeMutation(() => selectSongStylesUnsafe(taskId, styleOptionIds));
/** 修改风格动效强度。 */
export const updateSongStyleIntensity = (taskId: string, styleOptionId: string, intensity: number) => serializeMutation(() => updateSongStyleIntensityUnsafe(taskId, styleOptionId, intensity));
/** 为选中的风格和指定时长创建独立渲染作业及参数快照。 */
export const createRenderJobs = (taskId: string, styleOptionIds: string[], durationSeconds: number, allowRemoteImageGeneration: boolean) => serializeMutation(() => createRenderJobsUnsafe(taskId, styleOptionIds, durationSeconds, allowRemoteImageGeneration));
/** 创建提示词视频作业。 */
export const createPromptVideoJob = (prompt: string, durationSeconds: number, spec: unknown, planner: string, useConfiguredModel = false) => serializeMutation(() => createPromptVideoJobUnsafe(prompt, durationSeconds, spec, planner, useConfiguredModel));
/** 更新提示词视频作业。 */
export const updatePromptVideoJob = (jobId: string, update: {status?: PromptVideoJob['status']; progress?: number; outputPath?: string; resourceId?: string; error?: string; visualSpec?: unknown; planner?: string}) => serializeMutation(() => updatePromptVideoJobUnsafe(jobId, update));
/** 写入渲染作业状态、进度和输出信息。 */
export const updateRenderJob = (
  taskId: string,
  jobId: string,
  update: {status: RenderJob['status']; progress?: number; outputPath?: string; error?: string; log?: string},
) => serializeMutation(() => updateRenderJobUnsafe(taskId, jobId, update));
/** 更新识谱等歌曲级操作的运行状态。 */
export const setSongTaskStatus = (taskId: string, status: SongTask['status']) => serializeMutation(() => setSongTaskStatusUnsafe(taskId, status));

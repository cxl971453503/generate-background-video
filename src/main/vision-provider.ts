import {app, safeStorage} from 'electron';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {z} from 'zod';
import type {RecognitionReview, SongProfile, VisionProviderSettings} from '../shared/domain';
import {loadScoreImage, loadWorkspace, saveSongProfile} from './workspace-store';

type PersistedSettings = {endpoint: string; model: string; encryptedApiKey: string};
/** 返回识谱服务配置文件的本地路径。 */
const settingsPath = () => join(app.getPath('userData'), 'vision-provider.json');
const pendingReviews = new Map<string, {taskId: string; scoreAssetIds: string[]; expiresAt: number}>();
const defaultSettings: PersistedSettings = {
  endpoint: 'https://api.openai.com/v1',
  model: 'gpt-4o-mini',
  encryptedApiKey: '',
};

const recognizedField = z.object({
  value: z.union([z.string(), z.number()]).nullable(),
  confidence: z.enum(['high', 'medium', 'low', 'unknown']),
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

/** 读取本地识谱服务配置；API Key 在文件中只保存加密后的密文。 */
async function readSettings(): Promise<PersistedSettings> {
  try {
    return {...defaultSettings, ...JSON.parse(await readFile(settingsPath(), 'utf8')) as Partial<PersistedSettings>};
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return defaultSettings;
  }
}

/** 校验服务地址协议与组成，避免把凭据或查询参数混进端点。 */
function normalizedEndpoint(value: string): string {
  const parsed = new URL(value.trim());
  if (parsed.search || parsed.hash) throw new Error('识谱服务地址不能包含查询参数或片段');
  if (parsed.username || parsed.password) throw new Error('请勿在服务地址中填写用户名或密码');
  const isLoopback = parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '::1';
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopback)) {
    throw new Error('识谱服务地址必须使用 HTTPS；本机地址可使用 HTTP');
  }
  return parsed.toString().replace(/\/$/, '');
}

/** 使用系统安全存储解密 API Key，明文只在主进程请求期间存在。 */
async function decryptApiKey(settings: PersistedSettings): Promise<string> {
  if (!settings.encryptedApiKey) throw new Error('请先在“模型与渲染设置”中配置识谱服务和 API Key');
  if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统无法安全保存 API Key，请检查系统凭据服务');
  return safeStorage.decryptString(Buffer.from(settings.encryptedApiKey, 'base64'));
}

/** 返回可展示的服务设置状态，不向 Renderer 暴露 API Key。 */
export async function getVisionProviderSettings(): Promise<VisionProviderSettings> {
  const settings = await readSettings();
  return {endpoint: settings.endpoint, model: settings.model, apiKeyConfigured: Boolean(settings.encryptedApiKey)};
}

/** 更新识谱服务端点、模型和系统加密保存的 API Key。 */
export async function updateVisionProviderSettings(input: {endpoint: string; model: string; apiKey?: string}): Promise<VisionProviderSettings> {
  const endpoint = normalizedEndpoint(input.endpoint);
  const model = input.model.trim();
  if (!model || model.length > 120) throw new Error('模型名称不能为空且不能超过 120 个字符');
  const current = await readSettings();
  let encryptedApiKey = current.encryptedApiKey;
  const apiKey = input.apiKey?.trim();
  if (apiKey) {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('当前系统无法安全保存 API Key，请检查系统凭据服务');
    encryptedApiKey = safeStorage.encryptString(apiKey).toString('base64');
  }
  const next = {endpoint, model, encryptedApiKey};
  await mkdir(app.getPath('userData'), {recursive: true});
  await writeFile(settingsPath(), JSON.stringify(next, null, 2), 'utf8');
  return {endpoint, model, apiKeyConfigured: Boolean(encryptedApiKey)};
}

/** 创建一次性发送确认单，固定当前歌曲及简谱清单并设置过期时间。 */
export async function prepareScoreRecognition(taskId: string): Promise<RecognitionReview> {
  const workspace = await loadWorkspace();
  const task = workspace.tasks.find((item) => item.id === taskId);
  if (!task) throw new Error('找不到这首歌的任务');
  if (task.scoreAssets.length === 0) throw new Error('请先为这首歌添加简谱图片');
  const settings = await readSettings();
  if (!settings.encryptedApiKey) throw new Error('请先配置识谱服务和 API Key');
  const token = randomUUID();
  pendingReviews.set(token, {taskId, scoreAssetIds: task.scoreAssets.map((asset) => asset.id), expiresAt: Date.now() + 5 * 60 * 1000});
  return {
    token,
    endpoint: settings.endpoint,
    model: settings.model,
    files: task.scoreAssets.map(({id, name, size}) => ({id, name, size})),
  };
}

/** 将模型字段转换为应用内统一的数据来源和置信度结构。 */
function makeField<T extends string | number>(value: T | null, confidence: 'high' | 'medium' | 'low' | 'unknown') {
  return {value, source: value === null ? 'unknown' as const : 'score-image' as const, confidence, confirmed: false, editedByUser: false};
}

/** 消耗一次性确认令牌，将确认清单中的图片发送给 Vision 服务并校验返回 JSON。 */
async function generateProfileFromScore(taskId: string, token: string): Promise<SongProfile> {
  const consent = pendingReviews.get(token);
  pendingReviews.delete(token);
  if (!consent || consent.taskId !== taskId || consent.expiresAt < Date.now()) throw new Error('确认已失效，请重新发起识谱');

  const settings = await readSettings();
  const apiKey = await decryptApiKey(settings);
  const workspace = await loadWorkspace();
  const task = workspace.tasks.find((item) => item.id === taskId);
  if (!task || task.scoreAssets.length === 0) throw new Error('这首歌的简谱图片已变更，请重新发起识谱');
  if (task.scoreAssets.length !== consent.scoreAssetIds.length || task.scoreAssets.some((asset) => !consent.scoreAssetIds.includes(asset.id))) {
    throw new Error('确认后简谱图片已变更，请重新发起识谱并核对文件清单');
  }
  if (task.scoreAssets.reduce((total, asset) => total + asset.size, 0) > 40 * 1024 * 1024) {
    throw new Error('当前简谱图片总大小超过 40 MB，请减少图片数量或拆分识谱');
  }

  const images = await Promise.all(task.scoreAssets.map(async (asset) => {
    const image = await loadScoreImage(taskId, asset.id);
    return {type: 'image_url', image_url: {url: `data:${image.mimeType};base64,${image.base64}`}};
  }));
  const response = await fetch(`${settings.endpoint.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {'content-type': 'application/json', authorization: `Bearer ${apiKey}`},
    body: JSON.stringify({
      model: settings.model,
      temperature: 0,
      messages: [{
        role: 'user',
        content: [
          {type: 'text', text: '识读这些简谱图片。不要猜测图片中没有依据的信息。仅返回一个 JSON 对象，不要 Markdown。每个字段格式为 {"value": string|number|null, "confidence": "high"|"medium"|"low"|"unknown"}。字段必须为 songTitle（曲名）、lyrics（可见歌词）、tempoBpm（明确标记的 BPM 数值）、timeSignature（拍号）、keySignature（调号或调性）、mood（只能依据谱面文字标记，不能主观猜测）、notesSummary（可辨识音符、节奏、段落结构的简要说明）。未识别字段的 value 设为 null、confidence 设为 unknown。'},
          ...images,
        ],
      }],
    }),
    signal: AbortSignal.timeout(120_000),
  });
  if (!response.ok) throw new Error(`识谱服务返回 HTTP ${response.status}`);
  const payload: unknown = await response.json();
  const content = z.object({choices: z.array(z.object({message: z.object({content: z.union([z.string(), z.array(z.object({text: z.string().optional()}))])})}))}).parse(payload)
    .choices[0]?.message.content;
  const text = typeof content === 'string' ? content : content?.map((item) => item.text ?? '').join('');
  if (!text) throw new Error('识谱服务没有返回可读取的内容');
  const jsonText = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  const recognized = recognitionSchema.parse(JSON.parse(jsonText));
  /** 仅保留符合字符串字段类型的模型结果。 */
  const stringValue = (value: string | number | null): string | null => typeof value === 'string' ? value : null;
  /** 仅保留有限数值，忽略格式错误或非数字的模型结果。 */
  const numberValue = (value: string | number | null): number | null => typeof value === 'number' && Number.isFinite(value) ? value : null;

  return {
    songTitle: makeField(stringValue(recognized.songTitle.value), recognized.songTitle.confidence),
    lyrics: makeField(stringValue(recognized.lyrics.value), recognized.lyrics.confidence),
    tempoBpm: makeField(numberValue(recognized.tempoBpm.value), recognized.tempoBpm.confidence),
    timeSignature: makeField(stringValue(recognized.timeSignature.value), recognized.timeSignature.confidence),
    keySignature: makeField(stringValue(recognized.keySignature.value), recognized.keySignature.confidence),
    mood: makeField(stringValue(recognized.mood.value), recognized.mood.confidence),
    notesSummary: makeField(stringValue(recognized.notesSummary.value), recognized.notesSummary.confidence),
  };
}

/** 将识谱结果保存为待校对草稿，不自动确认任何歌曲字段。 */
export async function recognizeSongTask(taskId: string, token: string): Promise<Awaited<ReturnType<typeof saveSongProfile>>> {
  const profile = await generateProfileFromScore(taskId, token);
  return saveSongProfile(taskId, profile, false);
}

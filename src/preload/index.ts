import {contextBridge, ipcRenderer} from 'electron';
import type {RecognitionReview, ScoreImportResult, SongProfile, VisionProviderSettings, WorkspaceState} from '../shared/domain';

/** 仅暴露 Renderer 所需的白名单操作，不直接暴露 ipcRenderer。 */
const api = {
  /** 读取工作区及其所有歌曲任务。 */
  loadWorkspace: (): Promise<WorkspaceState> => ipcRenderer.invoke('workspace:load'),
  /** 新建一首歌曲任务。 */
  createSongTask: (title: string): Promise<WorkspaceState> => ipcRenderer.invoke('task:create', title),
  /** 修改歌曲任务名称。 */
  renameSongTask: (taskId: string, title: string): Promise<WorkspaceState> => ipcRenderer.invoke('task:rename', taskId, title),
  /** 选中某首歌曲任务，null 表示清除选择。 */
  selectSongTask: (taskId: string | null): Promise<WorkspaceState> => ipcRenderer.invoke('task:select', taskId),
  /** 删除歌曲任务，并根据参数选择是否清理媒体文件。 */
  deleteSongTask: (taskId: string, deleteMedia: boolean): Promise<WorkspaceState> => ipcRenderer.invoke('task:delete', taskId, deleteMedia),
  /** 打开文件选择器并导入当前歌曲的简谱图片。 */
  importScoreImages: (taskId: string): Promise<ScoreImportResult> => ipcRenderer.invoke('score:import', taskId),
  /** 读取歌曲任务内的简谱预览并封装为 data URL。 */
  readScoreImage: async (taskId: string, assetId: string): Promise<string> => {
    const image: {mimeType: string; base64: string} = await ipcRenderer.invoke('score:read', taskId, assetId);
    return `data:${image.mimeType};base64,${image.base64}`;
  },
  /** 读取识谱服务配置，但不返回 API Key 明文。 */
  getVisionProviderSettings: (): Promise<VisionProviderSettings> => ipcRenderer.invoke('vision:get-settings'),
  /** 更新服务地址、模型及加密保存的 API Key。 */
  updateVisionProviderSettings: (input: {endpoint: string; model: string; apiKey?: string}): Promise<VisionProviderSettings> => ipcRenderer.invoke('vision:update-settings', input),
  /** 生成一次性外发确认单，返回端点与待发送文件清单。 */
  prepareScoreRecognition: (taskId: string): Promise<RecognitionReview> => ipcRenderer.invoke('vision:prepare-recognition', taskId),
  /** 使用用户确认的清单识读当前歌曲并保存待校对资料。 */
  recognizeSongTask: (taskId: string, token: string): Promise<WorkspaceState> => ipcRenderer.invoke('vision:recognize', taskId, token),
  /** 保存用户编辑的歌曲资料及整体确认状态。 */
  saveSongProfile: (taskId: string, profile: SongProfile, confirmed: boolean): Promise<WorkspaceState> => ipcRenderer.invoke('task:save-profile', taskId, profile, confirmed),
  /** 为歌曲生成推荐风格。 */
  recommendSongStyles: (taskId: string): Promise<WorkspaceState> => ipcRenderer.invoke('style:recommend', taskId),
  /** 更新歌曲任务内选择的风格。 */
  selectSongStyles: (taskId: string, styleOptionIds: string[]): Promise<WorkspaceState> => ipcRenderer.invoke('style:select', taskId, styleOptionIds),
  /** 修改某个风格的动效强度。 */
  updateSongStyleIntensity: (taskId: string, styleOptionId: string, intensity: number): Promise<WorkspaceState> => ipcRenderer.invoke('style:update-intensity', taskId, styleOptionId, intensity),
  /** 为一个或多个风格创建独立 MP4 渲染作业。 */
  startRender: (taskId: string, styleOptionIds: string[]): Promise<WorkspaceState> => ipcRenderer.invoke('render:start', taskId, styleOptionIds),
  /** 取消一个排队中或正在执行的渲染作业。 */
  cancelRender: (taskId: string, jobId: string): Promise<WorkspaceState> => ipcRenderer.invoke('render:cancel', taskId, jobId),
  /** 在系统文件管理器中定位作业输出文件。 */
  showRenderOutput: (taskId: string, jobId: string): Promise<void> => ipcRenderer.invoke('render:show-output', taskId, jobId),
  /** 订阅工作区更新并返回取消订阅函数。 */
  onWorkspaceChanged: (callback: (state: WorkspaceState) => void) => {
    const listener = (_event: Electron.IpcRendererEvent, state: WorkspaceState) => callback(state);
    ipcRenderer.on('workspace:changed', listener);
    return () => ipcRenderer.removeListener('workspace:changed', listener);
  },
};

contextBridge.exposeInMainWorld('songApp', api);


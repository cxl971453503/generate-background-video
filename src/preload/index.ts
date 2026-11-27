import { contextBridge, ipcRenderer, webUtils } from "electron";
import type {
  AudioImportResult,
  GeneratedImageAssetResult,
  ImageAssetGenerationReview,
  ImageProviderConfigInput,
  ImageProviderSettings,
  RecognitionReview,
  RenderRecoveryIssue,
  ResourceImportResult,
  ScoreImportResult,
  SongProfile,
  StyleRecommendationReview,
  VisionConnectionTestResult,
  VisionProviderSettings,
  VisualSpecCompilationReview,
  VisualSpecCompilationResult,
  WorkspaceState,
} from "../shared/domain";
import type { AudioMap } from "../shared/visual-spec";
import type { ScoreRhythm } from "../shared/score-rhythm";
import type {
  PlanningPromptSnapshot,
  VisualPlanCandidates,
} from "../shared/content-planning";
import type { SongVisualContentDrafts } from "../shared/content-planning";
import type {
  RenderPlan,
  VisualContentPlan,
} from "../shared/visual-content-plan";

/** 仅暴露 Renderer 所需的白名单操作，不直接暴露 ipcRenderer。 */
const api = {
  /** 读取工作区及其所有歌曲任务。 */
  loadWorkspace: (): Promise<WorkspaceState> =>
    ipcRenderer.invoke("workspace:load"),
  /** 新建一首歌曲任务。 */
  createSongTask: (title: string): Promise<WorkspaceState> =>
    ipcRenderer.invoke("task:create", title),
  /** 修改歌曲任务名称。 */
  renameSongTask: (taskId: string, title: string): Promise<WorkspaceState> =>
    ipcRenderer.invoke("task:rename", taskId, title),
  /** 选中某首歌曲任务，null 表示清除选择。 */
  selectSongTask: (taskId: string | null): Promise<WorkspaceState> =>
    ipcRenderer.invoke("task:select", taskId),
  /** 删除歌曲任务，并根据参数选择是否清理媒体文件。 */
  deleteSongTask: (
    taskId: string,
    deleteMedia: boolean,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("task:delete", taskId, deleteMedia),
  /** 通过文件选择器导入本地音频。 */
  importAudioFile: (taskId: string): Promise<AudioImportResult> =>
    ipcRenderer.invoke("audio:import", taskId),
  /** 将拖入的本地音频路径交给主进程校验并存储。 */
  importDroppedAudioFile: (
    taskId: string,
    file: File,
  ): Promise<AudioImportResult> =>
    ipcRenderer.invoke(
      "audio:import-path",
      taskId,
      webUtils.getPathForFile(file),
    ),
  /** 获取工作区内音频的受控本地访问地址，用于 Worker 分析。 */
  getAudioUrl: (taskId: string, audioAssetId: string): Promise<string> =>
    ipcRenderer.invoke("audio:url", taskId, audioAssetId),
  /** 删除任务内音频并刷新工作区。 */
  removeAudioFile: (taskId: string): Promise<WorkspaceState> =>
    ipcRenderer.invoke("audio:remove", taskId),
  /** 保存本地分析得到的音乐骨架。 */
  saveAudioMap: (taskId: string, audiomap: AudioMap): Promise<WorkspaceState> =>
    ipcRenderer.invoke("audiomap:save", taskId, audiomap),
  /** 通过系统文件选择器导入图片或视频到资源库。 */
  importResources: (): Promise<ResourceImportResult> =>
    ipcRenderer.invoke("resource:import"),
  /** 删除资源库中的一个素材文件。 */
  removeResource: (resourceId: string): Promise<WorkspaceState> =>
    ipcRenderer.invoke("resource:remove", resourceId),
  /** 获取本地资源文件的安全预览地址，不返回磁盘路径。 */
  getResourceUrl: (resourceId: string): Promise<string> =>
    ipcRenderer.invoke("resource:url", resourceId),
  /** 打开文件选择器并导入当前歌曲的简谱图片。 */
  importScoreImages: (taskId: string): Promise<ScoreImportResult> =>
    ipcRenderer.invoke("score:import", taskId),
  /** 将拖放的本地图片转换为受校验的文件路径并导入歌曲任务。 */
  importDroppedScoreImages: (
    taskId: string,
    files: File[],
  ): Promise<ScoreImportResult> => {
    const paths = files
      .map((file) => webUtils.getPathForFile(file))
      .filter(Boolean);
    return ipcRenderer.invoke("score:import-paths", taskId, paths);
  },
  /** 替换指定歌曲任务中的唯一简谱图片。 */
  replaceScoreImage: (
    taskId: string,
    assetId: string,
  ): Promise<ScoreImportResult> =>
    ipcRenderer.invoke("score:replace", taskId, assetId),
  /** 从指定歌曲任务中永久移除简谱图片。 */
  removeScoreImage: (
    taskId: string,
    assetId: string,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("score:remove", taskId, assetId),
  /** 读取歌曲任务内的简谱预览并封装为 data URL。 */
  readScoreImage: async (taskId: string, assetId: string): Promise<string> => {
    const image: { mimeType: string; base64: string } =
      await ipcRenderer.invoke("score:read", taskId, assetId);
    return `data:${image.mimeType};base64,${image.base64}`;
  },
  /** 读取识谱服务配置，但不返回 API Key 明文。 */
  getVisionProviderSettings: (): Promise<VisionProviderSettings> =>
    ipcRenderer.invoke("vision:get-settings"),
  /** 更新服务地址、模型及加密保存的 API Key。 */
  updateVisionProviderSettings: (input: {
    endpoint: string;
    model: string;
    apiKey?: string;
  }): Promise<VisionProviderSettings> =>
    ipcRenderer.invoke("vision:update-settings", input),
  /** 验证服务连通性和模型列表，不发送歌曲图片。 */
  testVisionProviderConnection: (input: {
    endpoint: string;
    model: string;
    apiKey?: string;
  }): Promise<VisionConnectionTestResult> =>
    ipcRenderer.invoke("vision:test-connection", input),
  /** 读取图片生成服务配置状态，不返回 API Key 明文；异常或旧进程返回空配置列表。 */
  getImageProviderSettings: async (): Promise<ImageProviderSettings> => {
    const settings: unknown = await ipcRenderer.invoke("image:get-settings");
    const providers =
      settings &&
      typeof settings === "object" &&
      Array.isArray((settings as { providers?: unknown }).providers)
        ? (settings as ImageProviderSettings).providers
        : [];
    return { providers };
  },
  /** 生成单项图片素材的服务、端点和完整提示词预览。 */
  prepareImageAssetGeneration: (input: {
    elementId: string;
    taskId?: string;
    contentPlan: VisualContentPlan;
    renderPlan: RenderPlan;
  }): Promise<ImageAssetGenerationReview> =>
    ipcRenderer.invoke("image:prepare-asset", input),
  /** 用户确认外发清单后生成图片并保存到本地资源库。 */
  generateConfirmedImageAsset: (
    token: string,
  ): Promise<GeneratedImageAssetResult> =>
    ipcRenderer.invoke("image:generate-asset", token),
  /** 保存多组图片生成服务及各自的优先级和失败重试次数。 */
  updateImageProviderSettings: async (
    input: ImageProviderConfigInput[],
  ): Promise<ImageProviderSettings> => {
    const settings: unknown = await ipcRenderer.invoke(
      "image:update-settings",
      input,
    );
    const providers =
      settings &&
      typeof settings === "object" &&
      Array.isArray((settings as { providers?: unknown }).providers)
        ? (settings as ImageProviderSettings).providers
        : [];
    return { providers };
  },
  /** 生成一次性外发确认单，返回端点与待发送文件清单。 */
  prepareScoreRecognition: (taskId: string): Promise<RecognitionReview> =>
    ipcRenderer.invoke("vision:prepare-recognition", taskId),
  /** 创建只包含歌曲文字资料的风格推荐外发确认单。 */
  prepareStyleRecommendation: (
    taskId: string,
    audiomap?: AudioMap,
  ): Promise<StyleRecommendationReview> =>
    ipcRenderer.invoke("style:prepare-recommendation", taskId, audiomap),
  /** 使用用户确认的清单识读当前歌曲并保存待校对资料。 */
  recognizeSongTask: (taskId: string, token: string): Promise<WorkspaceState> =>
    ipcRenderer.invoke("vision:recognize", taskId, token),
  /** 保存用户编辑的歌曲资料及整体确认状态。 */
  saveSongProfile: (
    taskId: string,
    profile: SongProfile,
    confirmed: boolean,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("task:save-profile", taskId, profile, confirmed),
  /** 保存用户逐小节校对后的简谱节奏。 */
  saveScoreRhythm: (taskId: string, rhythm: ScoreRhythm): Promise<WorkspaceState> =>
    ipcRenderer.invoke("task:save-score-rhythm", taskId, rhythm),
  /** 为歌曲生成推荐风格。 */
  recommendSongStyles: (
    taskId: string,
    token: string,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("style:recommend", taskId, token),
  /** 使用已确认歌曲资料的外发授权，生成待审阅的内容计划草案。 */
  planSongVisualContent: (
    taskId: string,
    token: string,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("style:plan-content", taskId, token),
  /** 保存内容方案编辑、选择与用户确认状态。 */
  updateSongVisualContentDrafts: (
    taskId: string,
    drafts: SongVisualContentDrafts,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("style:update-content-drafts", taskId, drafts),
  /** 保存歌曲内容方案的逐元素技术路线及审批状态。 */
  updateSongRenderPlan: (
    taskId: string,
    renderPlan: RenderPlan,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("style:update-render-plan", taskId, renderPlan),
  /** 预览 VisualSpec 编译的服务、输出时长和完整提示词，尚不发送任何内容。 */
  prepareVisualSpecCompilation: (input: {
    taskId?: string;
    sourcePrompt?: string;
    contentPlan: VisualContentPlan;
    renderPlan: RenderPlan;
    durationSeconds: number;
  }): Promise<VisualSpecCompilationReview> =>
    ipcRenderer.invoke("visual-spec:prepare-compilation", input),
  /** 用户明确同意后编译并保存 VisualSpec。 */
  compileConfirmedVisualSpec: (
    token: string,
  ): Promise<VisualSpecCompilationResult> =>
    ipcRenderer.invoke("visual-spec:compile-confirmed", token),
  /** 经用户明确允许后，为自由提示词生成三个待审阅内容计划。 */
  createPromptVisualContentDrafts: (
    prompt: string,
    useConfiguredModel: boolean,
  ): Promise<{
    candidates: VisualPlanCandidates;
    promptSnapshot: PlanningPromptSnapshot;
  }> =>
    ipcRenderer.invoke("prompt-video:plan-content", prompt, useConfiguredModel),
  /** 更新歌曲任务内选择的风格。 */
  selectSongStyles: (
    taskId: string,
    styleOptionIds: string[],
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("style:select", taskId, styleOptionIds),
  /** 修改某个风格的动效强度。 */
  updateSongStyleIntensity: (
    taskId: string,
    styleOptionId: string,
    intensity: number,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke(
      "style:update-intensity",
      taskId,
      styleOptionId,
      intensity,
    ),
  /** 为一个或多个风格创建独立 MP4 渲染作业。 */
  startRender: (
    taskId: string,
    styleOptionIds: string[],
    durationSeconds: number,
    allowRemoteImageGeneration: boolean,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke(
      "render:start",
      taskId,
      styleOptionIds,
      durationSeconds,
      allowRemoteImageGeneration,
    ),
  /** 按当前已编译并批准的 VisualSpec 创建一个歌曲渲染作业。 */
  startVisualPlanRender: (
    taskId: string,
    durationSeconds: number,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke("render:start-visual-plan", taskId, durationSeconds),
  /** 取消一个排队中或正在执行的渲染作业。 */
  cancelRender: (taskId: string, jobId: string): Promise<WorkspaceState> =>
    ipcRenderer.invoke("render:cancel", taskId, jobId),
  /** 在系统文件管理器中定位作业输出文件。 */
  showRenderOutput: (taskId: string, jobId: string): Promise<void> =>
    ipcRenderer.invoke("render:show-output", taskId, jobId),
  /** 将指定作业的完整输出路径复制到系统剪贴板。 */
  copyRenderOutputPath: (taskId: string, jobId: string): Promise<void> =>
    ipcRenderer.invoke("render:copy-output-path", taskId, jobId),
  getRenderRecoveryIssues: (): Promise<RenderRecoveryIssue[]> =>
    ipcRenderer.invoke("render:recovery-issues"),
  retryRenderRecovery: (jobId: string | null): Promise<void> =>
    ipcRenderer.invoke("render:retry-recovery", jobId),
  onRenderRecoveryChanged: (
    callback: (issues: RenderRecoveryIssue[]) => void,
  ) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      issues: RenderRecoveryIssue[],
    ) => callback(issues);
    ipcRenderer.on("render:recovery-changed", listener);
    return () =>
      ipcRenderer.removeListener("render:recovery-changed", listener);
  },
  /** 创建并排队一个由提示词驱动的本地视频生成作业。 */
  startPromptVideo: (
    prompt: string,
    durationSeconds: number,
    useConfiguredModel: boolean,
  ): Promise<WorkspaceState> =>
    ipcRenderer.invoke(
      "prompt-video:start",
      prompt,
      durationSeconds,
      useConfiguredModel,
    ),
  /** 根据自由提示词流程已批准并编译的 VisualSpec 启动本机渲染作业。 */
  startApprovedPromptPlanRender: (input: {
    prompt: string;
    durationSeconds: number;
    contentPlan: VisualContentPlan;
    renderPlan: RenderPlan;
  }): Promise<WorkspaceState> =>
    ipcRenderer.invoke("prompt-video:start-approved-plan", input),
  /** 取消一个排队中或正在执行的提示词视频作业。 */
  cancelPromptVideo: (jobId: string): Promise<WorkspaceState> =>
    ipcRenderer.invoke("prompt-video:cancel", jobId),
  showPromptVideoOutput: (jobId: string): Promise<void> =>
    ipcRenderer.invoke("prompt-video:show-output", jobId),
  /** 在默认浏览器中打开 Remotion 官方文档白名单页面。 */
  openRemotionDocs: (docsPath: string): Promise<void> =>
    ipcRenderer.invoke("docs:open-remotion", docsPath),
  /** 订阅工作区更新并返回取消订阅函数。 */
  onWorkspaceChanged: (callback: (state: WorkspaceState) => void) => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      state: WorkspaceState,
    ) => callback(state);
    ipcRenderer.on("workspace:changed", listener);
    return () => ipcRenderer.removeListener("workspace:changed", listener);
  },
};

contextBridge.exposeInMainWorld("songApp", api);

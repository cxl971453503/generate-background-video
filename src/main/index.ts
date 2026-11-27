import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  shell,
} from "electron";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { stat } from "node:fs/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  createSongTask,
  deleteSongTask,
  importAudioFile,
  importScoreImages,
  removeScoreAsset,
  replaceScoreAsset,
  loadScoreImage,
  loadWorkspace,
  importResources,
  removeResource,
  renameSongTask,
  selectSongTask,
  saveSongProfile,
  saveScoreRhythm,
  saveAudioMap,
  removeAudioAsset,
  setSongTaskStatus,
} from "./workspace-store";
import { getAudioUrl, getResourceUrl } from "./asset-server";
import {
  getVisionProviderSettings,
  createPromptVisualContentDrafts,
  compileConfirmedVisualSpec,
  planSongVisualContent,
  prepareVisualSpecCompilation,
  prepareScoreRecognition,
  prepareStyleRecommendation,
  recommendSongStyles,
  recognizeSongTask,
  testVisionProviderConnection,
  updateVisionProviderSettings,
} from "./vision-provider";
import {
  generateConfirmedImageAsset,
  getImageProviderSettings,
  prepareImageAssetGeneration,
  updateImageProviderSettings,
} from "./image-provider";
import type { ImageProviderConfigInput, SongProfile } from "../shared/domain";
import {
  cancelPromptVideoJob,
  cancelSongRenderJob,
  enqueueApprovedPromptPlanJob,
  enqueuePromptVideoJob,
  enqueueSongRenderJobs,
  enqueueSongVisualPlanRenderJob,
  getRenderRecoveryIssues,
  resumeQueuedRenderJobs,
  retryRenderRecovery,
  setRenderRecoveryPublisher,
  setWorkspacePublisher,
} from "./render-service";
import {
  selectSongStyles,
  updateSongStyleIntensity,
  updateSongRenderPlan,
  updateSongVisualContentDrafts,
} from "./workspace-store";

const currentDirectory = dirname(fileURLToPath(import.meta.url));
declare const __ALLOW_DEV_RENDERER__: boolean;

const rendererEntry = getRendererEntry();
const sharedUserDataDirectory = join(
  app.getPath("appData"),
  "song-loop-studio",
);
app.setPath("userData", sharedUserDataDirectory);
const ownsWorkspace = app.requestSingleInstanceLock();
if (!ownsWorkspace) app.quit();
let mainWindow: BrowserWindow | null = null;

function getRendererEntry(): string {
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (__ALLOW_DEV_RENDERER__ && !app.isPackaged && devUrl) {
    const url = URL.parse(devUrl);
    if (
      !url ||
      (url.protocol !== "http:" && url.protocol !== "https:") ||
      url.hostname !== "127.0.0.1" ||
      url.href !== `${url.origin}/`
    ) {
      throw new Error("开发页面必须使用 Vite 的本机回环地址");
    }
    return url.href;
  }
  return pathToFileURL(join(currentDirectory, "../renderer/index.html")).href;
}

function isTrustedRendererUrl(value: string): boolean {
  const url = URL.parse(value);
  if (!url) return false;
  url.hash = "";
  return url.href === rendererEntry;
}

/** 仅接受当前主窗口中受信任入口的顶层页面调用。 */
function handleRendererRequest(
  channel: string,
  handler: (...args: unknown[]) => unknown,
) {
  ipcMain.handle(channel, (event, ...args: unknown[]) => {
    const sender = mainWindow?.webContents;
    if (!sender || sender !== event.sender || sender.isDestroyed()) {
      throw new Error("应用窗口来源无效");
    }
    const frame = event.senderFrame;
    if (
      !frame ||
      frame !== sender.mainFrame ||
      !isTrustedRendererUrl(frame.url)
    ) {
      throw new Error("应用页面来源无效");
    }
    return handler(...args);
  });
}

/** 只向当前受信任的 Renderer 广播主进程事件。 */
function sendToRenderer(channel: string, payload: unknown) {
  const contents = mainWindow?.webContents;
  if (
    contents &&
    !contents.isDestroyed() &&
    isTrustedRendererUrl(contents.getURL())
  ) {
    contents.send(channel, payload);
  }
}

/** 广播工作区，并返回同一份状态供 IPC 响应使用。 */
function publishWorkspace(state: Awaited<ReturnType<typeof loadWorkspace>>) {
  sendToRenderer("workspace:changed", state);
  return state;
}

/** 创建启用隔离上下文的主窗口并加载开发或打包后的 Renderer 页面。 */
function createWindow() {
  const window = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 900,
    minHeight: 620,
    title: "Loop Studio · 歌曲背景循环视频生成器",
    backgroundColor: "#0d1016",
    webPreferences: {
      preload: join(currentDirectory, "../preload/index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });
  mainWindow = window;

  const contents = window.webContents;
  const guardNavigation = (
    event: Electron.Event<{ url: string; isMainFrame: boolean }>,
  ) => {
    if (!event.isMainFrame || !isTrustedRendererUrl(event.url))
      event.preventDefault();
  };
  const loadRenderer = () => {
    void window.loadURL(rendererEntry).catch((error: unknown) => {
      if (!window.isDestroyed()) console.error("应用页面加载失败", error);
    });
  };
  contents.on("will-navigate", guardNavigation);
  contents.on("will-frame-navigate", guardNavigation);
  contents.on("will-redirect", guardNavigation);
  // Chromium 的内部页面跳转可能先提交文档，再通知主进程。
  contents.on("did-navigate", (_event, url) => {
    if (!isTrustedRendererUrl(url)) loadRenderer();
  });
  contents.setWindowOpenHandler(() => ({ action: "deny" }));

  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  loadRenderer();
}

app.whenReady().then(async () => {
  if (!ownsWorkspace) return;
  app.on("second-instance", () => {
    if (mainWindow?.isMinimized()) mainWindow.restore();
    mainWindow?.focus();
  });
  setWorkspacePublisher(publishWorkspace);
  setRenderRecoveryPublisher((issues) =>
    sendToRenderer("render:recovery-changed", issues),
  );
  handleRendererRequest("render:recovery-issues", getRenderRecoveryIssues);
  handleRendererRequest("render:retry-recovery", async (jobId: unknown) => {
    if (jobId !== null && typeof jobId !== "string")
      throw new Error("视频作业 ID 无效");
    await retryRenderRecovery(jobId);
  });
  handleRendererRequest("docs:open-remotion", async (docsPath: unknown) => {
    if (typeof docsPath !== "string" || !/^\/docs\/[a-z0-9/-]+$/.test(docsPath))
      throw new Error("Remotion 文档路径无效");
    await shell.openExternal(
      new URL(docsPath, "https://www.remotion.dev").toString(),
    );
  });
  // 工作区读取及歌曲任务的增删改查 IPC；任务 ID 是唯一标识，显示名称允许重复。
  handleRendererRequest("workspace:load", () => loadWorkspace());
  handleRendererRequest("task:create", async (title: unknown) => {
    if (typeof title !== "string" || title.length > 120)
      throw new Error("任务名称最多 120 个字符");
    return publishWorkspace(await createSongTask(title));
  });
  handleRendererRequest(
    "task:rename",
    async (taskId: unknown, title: unknown) => {
      if (
        typeof taskId !== "string" ||
        typeof title !== "string" ||
        title.length > 120
      ) {
        throw new Error("歌曲任务参数无效");
      }
      return publishWorkspace(await renameSongTask(taskId, title));
    },
  );
  handleRendererRequest("task:select", async (taskId: unknown) => {
    if (taskId !== null && typeof taskId !== "string")
      throw new Error("歌曲任务 ID 无效");
    return publishWorkspace(await selectSongTask(taskId));
  });
  handleRendererRequest(
    "task:delete",
    async (taskId: unknown, deleteMedia: unknown) => {
      if (typeof taskId !== "string" || typeof deleteMedia !== "boolean")
        throw new Error("歌曲任务 ID 无效");
      return publishWorkspace(await deleteSongTask(taskId, deleteMedia));
    },
  );
  // 音频只保存在本地任务目录，模型只接收用户确认的分析摘要。
  handleRendererRequest("audio:import", async (taskId: unknown) => {
    if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
    if (!mainWindow) throw new Error("应用窗口不可用");
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: "选择歌曲音频",
      properties: ["openFile"],
      filters: [
        { name: "音频文件", extensions: ["mp3", "wav", "m4a", "flac", "ogg"] },
      ],
    });
    if (selection.canceled || selection.filePaths.length === 0)
      return { state: await loadWorkspace(), rejected: null, cancelled: true };
    const result = await importAudioFile(taskId, selection.filePaths[0]!);
    publishWorkspace(result.state);
    return result;
  });
  handleRendererRequest(
    "audio:import-path",
    async (taskId: unknown, sourcePath: unknown) => {
      if (typeof taskId !== "string" || typeof sourcePath !== "string")
        throw new Error("音频导入参数无效");
      const result = await importAudioFile(taskId, sourcePath);
      publishWorkspace(result.state);
      return result;
    },
  );
  handleRendererRequest(
    "audio:url",
    async (taskId: unknown, audioAssetId: unknown) => {
      if (typeof taskId !== "string" || typeof audioAssetId !== "string")
        throw new Error("音频资源参数无效");
      return getAudioUrl(taskId, audioAssetId);
    },
  );
  handleRendererRequest("audio:remove", async (taskId: unknown) => {
    if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
    return publishWorkspace(await removeAudioAsset(taskId));
  });
  handleRendererRequest(
    "audiomap:save",
    async (taskId: unknown, audiomap: unknown) => {
      if (
        typeof taskId !== "string" ||
        !audiomap ||
        typeof audiomap !== "object"
      )
        throw new Error("音乐骨架参数无效");
      return publishWorkspace(await saveAudioMap(taskId, audiomap));
    },
  );
  // 简谱导入由系统文件选择器完成，图片读取只允许按歌曲任务和资源 ID 查询。
  handleRendererRequest("score:import", async (taskId: unknown) => {
    if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
    if (!mainWindow) throw new Error("应用窗口不可用");
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: "选择简谱图片",
      properties: ["openFile"],
      filters: [
        { name: "简谱图片", extensions: ["png", "jpg", "jpeg", "webp"] },
      ],
    });
    if (selection.canceled || selection.filePaths.length === 0) {
      return { state: await loadWorkspace(), rejected: [], cancelled: true };
    }
    return publishWorkspaceResult(
      await importScoreImages(taskId, selection.filePaths),
    );
  });
  handleRendererRequest(
    "score:import-paths",
    async (taskId: unknown, sourcePaths: unknown) => {
      if (
        typeof taskId !== "string" ||
        !Array.isArray(sourcePaths) ||
        sourcePaths.some((path) => typeof path !== "string")
      ) {
        throw new Error("简谱图片导入参数无效");
      }
      return publishWorkspaceResult(
        await importScoreImages(taskId, sourcePaths),
      );
    },
  );
  handleRendererRequest(
    "score:replace",
    async (taskId: unknown, assetId: unknown) => {
      if (typeof taskId !== "string" || typeof assetId !== "string")
        throw new Error("要替换的简谱图片参数无效");
      if (!mainWindow) throw new Error("应用窗口不可用");
      const selection = await dialog.showOpenDialog(mainWindow, {
        title: "替换简谱图片",
        properties: ["openFile"],
        filters: [
          { name: "简谱图片", extensions: ["png", "jpg", "jpeg", "webp"] },
        ],
      });
      if (selection.canceled || selection.filePaths.length === 0) {
        return { state: await loadWorkspace(), rejected: [], cancelled: true };
      }
      return publishWorkspaceResult(
        await replaceScoreAsset(taskId, assetId, selection.filePaths[0]),
      );
    },
  );
  handleRendererRequest(
    "score:remove",
    async (taskId: unknown, assetId: unknown) => {
      if (typeof taskId !== "string" || typeof assetId !== "string")
        throw new Error("要删除的简谱图片参数无效");
      return publishWorkspace(await removeScoreAsset(taskId, assetId));
    },
  );
  handleRendererRequest(
    "score:read",
    async (taskId: unknown, assetId: unknown) => {
      if (typeof taskId !== "string" || typeof assetId !== "string")
        throw new Error("简谱图片参数无效");
      return loadScoreImage(taskId, assetId);
    },
  );
  // 资源库文件操作：资源与歌曲任务解耦，统一保存在当前本地工作区。
  handleRendererRequest("resource:import", async () => {
    if (!mainWindow) throw new Error("应用窗口不可用");
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: "导入图片或视频到资源库",
      properties: ["openFile", "multiSelections"],
      filters: [
        {
          name: "媒体资源",
          extensions: ["png", "jpg", "jpeg", "webp", "mp4", "mov", "webm"],
        },
      ],
    });
    if (selection.canceled || selection.filePaths.length === 0)
      return { state: await loadWorkspace(), rejected: [], cancelled: true };
    return publishWorkspaceResult(await importResources(selection.filePaths));
  });
  handleRendererRequest(
    "resource:import-paths",
    async (sourcePaths: unknown) => {
      if (
        !Array.isArray(sourcePaths) ||
        sourcePaths.some((path) => typeof path !== "string")
      )
        throw new Error("资源文件路径无效");
      return publishWorkspaceResult(await importResources(sourcePaths));
    },
  );
  handleRendererRequest("resource:url", async (resourceId: unknown) => {
    if (typeof resourceId !== "string") throw new Error("资源 ID 无效");
    return getResourceUrl(resourceId);
  });
  handleRendererRequest("resource:remove", async (resourceId: unknown) => {
    if (typeof resourceId !== "string") throw new Error("资源 ID 无效");
    return publishWorkspace(await removeResource(resourceId));
  });
  // 识谱服务配置、发送确认、识谱执行和字段资料保存。
  handleRendererRequest("vision:get-settings", () =>
    getVisionProviderSettings(),
  );
  handleRendererRequest("vision:update-settings", async (input: unknown) => {
    if (!input || typeof input !== "object")
      throw new Error("识谱服务设置无效");
    const values = input as {
      endpoint?: unknown;
      model?: unknown;
      apiKey?: unknown;
    };
    if (
      typeof values.endpoint !== "string" ||
      typeof values.model !== "string" ||
      (values.apiKey !== undefined && typeof values.apiKey !== "string")
    ) {
      throw new Error("识谱服务设置无效");
    }
    return updateVisionProviderSettings({
      endpoint: values.endpoint,
      model: values.model,
      apiKey: values.apiKey as string | undefined,
    });
  });
  handleRendererRequest("vision:test-connection", async (input: unknown) => {
    if (!input || typeof input !== "object")
      throw new Error("识谱服务设置无效");
    const values = input as {
      endpoint?: unknown;
      model?: unknown;
      apiKey?: unknown;
    };
    if (
      typeof values.endpoint !== "string" ||
      typeof values.model !== "string" ||
      (values.apiKey !== undefined && typeof values.apiKey !== "string")
    ) {
      throw new Error("识谱服务设置无效");
    }
    return testVisionProviderConnection({
      endpoint: values.endpoint,
      model: values.model,
      apiKey: values.apiKey as string | undefined,
    });
  });
  handleRendererRequest("image:get-settings", () => getImageProviderSettings());
  handleRendererRequest("image:prepare-asset", async (input: unknown) => {
    if (!input || typeof input !== "object")
      throw new Error("图片素材确认内容无效");
    const values = input as Record<string, unknown>;
    if (
      typeof values.elementId !== "string" ||
      (values.taskId !== undefined && typeof values.taskId !== "string") ||
      !values.contentPlan ||
      typeof values.contentPlan !== "object" ||
      !values.renderPlan ||
      typeof values.renderPlan !== "object"
    ) {
      throw new Error("图片素材确认内容无效");
    }
    return prepareImageAssetGeneration({
      elementId: values.elementId,
      taskId: values.taskId as string | undefined,
      contentPlan: values.contentPlan,
      renderPlan: values.renderPlan,
    });
  });
  handleRendererRequest("image:generate-asset", async (token: unknown) => {
    if (typeof token !== "string") throw new Error("图片生成确认令牌无效");
    const resource = await generateConfirmedImageAsset(token);
    return { resource, state: publishWorkspace(await loadWorkspace()) };
  });
  handleRendererRequest("image:update-settings", async (input: unknown) => {
    if (!Array.isArray(input))
      throw new Error("图片生成服务设置必须是配置列表");
    const valid = input.every((item) => {
      if (!item || typeof item !== "object") return false;
      const values = item as Record<string, unknown>;
      return (
        typeof values.id === "string" &&
        (values.provider === "openai" || values.provider === "cloudflare") &&
        typeof values.baseUrl === "string" &&
        typeof values.model === "string" &&
        typeof values.priority === "number" &&
        typeof values.maxAttempts === "number" &&
        (values.apiKey === undefined || typeof values.apiKey === "string") &&
        (values.clearApiKey === undefined ||
          typeof values.clearApiKey === "boolean")
      );
    });
    if (!valid) throw new Error("图片生成服务设置无效");
    return updateImageProviderSettings(input as ImageProviderConfigInput[]);
  });
  handleRendererRequest(
    "vision:prepare-recognition",
    async (taskId: unknown) => {
      if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
      return prepareScoreRecognition(taskId);
    },
  );
  handleRendererRequest(
    "style:prepare-recommendation",
    async (taskId: unknown) => {
      if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
      return prepareStyleRecommendation(taskId);
    },
  );
  handleRendererRequest(
    "vision:recognize",
    async (taskId: unknown, token: unknown) => {
      if (typeof taskId !== "string" || typeof token !== "string")
        throw new Error("识谱任务参数无效");
      const before = (await loadWorkspace()).tasks.find(
        (task) => task.id === taskId,
      );
      if (!before || before.scoreAssets.length === 0)
        throw new Error("请先为这首歌添加一张简谱图片");
      if (before.scoreAssets.length > 1)
        throw new Error(
          "此旧任务中有多张简谱图片，请删除多余图片并保留一张后再识谱",
        );
      publishWorkspace(await setSongTaskStatus(taskId, "recognizing"));
      try {
        return publishWorkspace(await recognizeSongTask(taskId, token));
      } catch (error) {
        const latest = (await loadWorkspace()).tasks.find(
          (task) => task.id === taskId,
        );
        publishWorkspace(
          await setSongTaskStatus(
            taskId,
            latest?.profile ? "review-required" : "images-added",
          ),
        );
        throw error;
      }
    },
  );
  handleRendererRequest(
    "task:save-profile",
    async (taskId: unknown, profile: unknown, confirmed: unknown) => {
      if (
        typeof taskId !== "string" ||
        !profile ||
        typeof profile !== "object" ||
        typeof confirmed !== "boolean"
      ) {
        throw new Error("歌曲资料参数无效");
      }
      return publishWorkspace(
        await saveSongProfile(taskId, profile as SongProfile, confirmed),
      );
    },
  );
  handleRendererRequest(
    "task:save-score-rhythm",
    async (taskId: unknown, rhythm: unknown) => {
      if (typeof taskId !== "string" || !rhythm || typeof rhythm !== "object")
        throw new Error("简谱节奏参数无效");
      return publishWorkspace(await saveScoreRhythm(taskId, rhythm));
    },
  );
  // 风格推荐与选择只接受当前歌曲任务的风格 ID。
  handleRendererRequest(
    "style:recommend",
    async (taskId: unknown, token: unknown) => {
      if (typeof taskId !== "string" || typeof token !== "string")
        throw new Error("歌曲推荐参数无效");
      return publishWorkspace(await recommendSongStyles(taskId, token));
    },
  );
  handleRendererRequest(
    "style:plan-content",
    async (taskId: unknown, token: unknown) => {
      if (typeof taskId !== "string" || typeof token !== "string")
        throw new Error("内容规划参数无效");
      return publishWorkspace(await planSongVisualContent(taskId, token));
    },
  );
  handleRendererRequest(
    "style:update-content-drafts",
    async (taskId: unknown, drafts: unknown) => {
      if (typeof taskId !== "string" || !drafts || typeof drafts !== "object")
        throw new Error("内容方案编辑参数无效");
      return publishWorkspace(
        await updateSongVisualContentDrafts(taskId, drafts),
      );
    },
  );
  handleRendererRequest(
    "style:update-render-plan",
    async (taskId: unknown, renderPlan: unknown) => {
      if (
        typeof taskId !== "string" ||
        !renderPlan ||
        typeof renderPlan !== "object"
      )
        throw new Error("渲染路线编辑参数无效");
      return publishWorkspace(await updateSongRenderPlan(taskId, renderPlan));
    },
  );
  handleRendererRequest(
    "visual-spec:prepare-compilation",
    async (input: unknown) => {
      if (!input || typeof input !== "object")
        throw new Error("VisualSpec 编译确认内容无效");
      const values = input as Record<string, unknown>;
      if (
        (values.taskId !== undefined && typeof values.taskId !== "string") ||
        (values.sourcePrompt !== undefined &&
          typeof values.sourcePrompt !== "string") ||
        !values.contentPlan ||
        typeof values.contentPlan !== "object" ||
        !values.renderPlan ||
        typeof values.renderPlan !== "object" ||
        typeof values.durationSeconds !== "number"
      )
        throw new Error("VisualSpec 编译确认内容无效");
      return prepareVisualSpecCompilation({
        taskId: values.taskId as string | undefined,
        sourcePrompt: values.sourcePrompt as string | undefined,
        contentPlan: values.contentPlan,
        renderPlan: values.renderPlan,
        durationSeconds: values.durationSeconds,
      });
    },
  );
  handleRendererRequest(
    "visual-spec:compile-confirmed",
    async (token: unknown) => {
      if (typeof token !== "string")
        throw new Error("VisualSpec 编译确认令牌无效");
      const result = await compileConfirmedVisualSpec(token);
      if (result.state) publishWorkspace(result.state);
      return result;
    },
  );
  handleRendererRequest(
    "prompt-video:plan-content",
    async (prompt: unknown, useConfiguredModel: unknown) => {
      if (typeof prompt !== "string" || typeof useConfiguredModel !== "boolean")
        throw new Error("提示词内容规划参数无效");
      return createPromptVisualContentDrafts(prompt, useConfiguredModel);
    },
  );
  handleRendererRequest(
    "style:select",
    async (taskId: unknown, styleIds: unknown) => {
      if (
        typeof taskId !== "string" ||
        !Array.isArray(styleIds) ||
        styleIds.some((id) => typeof id !== "string")
      ) {
        throw new Error("风格选择参数无效");
      }
      return publishWorkspace(await selectSongStyles(taskId, styleIds));
    },
  );
  handleRendererRequest(
    "style:update-intensity",
    async (taskId: unknown, styleOptionId: unknown, intensity: unknown) => {
      if (
        typeof taskId !== "string" ||
        typeof styleOptionId !== "string" ||
        typeof intensity !== "number"
      )
        throw new Error("风格参数无效");
      return publishWorkspace(
        await updateSongStyleIntensity(taskId, styleOptionId, intensity),
      );
    },
  );
  // 渲染 IPC 创建、取消作业；结果文件操作限定在应用视频目录内。
  handleRendererRequest(
    "render:start",
    async (
      taskId: unknown,
      styleIds: unknown,
      durationSeconds: unknown,
      allowRemoteImageGeneration: unknown,
    ) => {
      if (
        typeof taskId !== "string" ||
        !Array.isArray(styleIds) ||
        styleIds.some((id) => typeof id !== "string") ||
        typeof durationSeconds !== "number" ||
        typeof allowRemoteImageGeneration !== "boolean"
      ) {
        throw new Error("视频生成参数无效");
      }
      return enqueueSongRenderJobs(
        taskId,
        styleIds,
        durationSeconds,
        allowRemoteImageGeneration,
      );
    },
  );
  handleRendererRequest(
    "render:start-visual-plan",
    async (taskId: unknown, durationSeconds: unknown) => {
      if (typeof taskId !== "string" || typeof durationSeconds !== "number")
        throw new Error("已确认内容计划渲染参数无效");
      return enqueueSongVisualPlanRenderJob(taskId, durationSeconds);
    },
  );
  handleRendererRequest(
    "prompt-video:start-approved-plan",
    async (input: unknown) => {
      if (!input || typeof input !== "object")
        throw new Error("自由提示词渲染参数无效");
      const values = input as Record<string, unknown>;
      if (
        typeof values.prompt !== "string" ||
        typeof values.durationSeconds !== "number" ||
        !values.contentPlan ||
        typeof values.contentPlan !== "object" ||
        !values.renderPlan ||
        typeof values.renderPlan !== "object"
      )
        throw new Error("自由提示词渲染参数无效");
      const state = await enqueueApprovedPromptPlanJob(
        values.prompt,
        values.durationSeconds,
        values.contentPlan,
        values.renderPlan,
      );
      return publishWorkspace(state);
    },
  );
  handleRendererRequest(
    "render:cancel",
    async (taskId: unknown, jobId: unknown) => {
      if (typeof taskId !== "string" || typeof jobId !== "string")
        throw new Error("视频生成作业参数无效");
      return cancelSongRenderJob(taskId, jobId);
    },
  );
  handleRendererRequest(
    "render:show-output",
    async (taskId: unknown, jobId: unknown) => {
      if (typeof taskId !== "string" || typeof jobId !== "string")
        throw new Error("视频生成作业参数无效");
      const outputPath = await getRenderOutputPath(taskId, jobId);
      shell.showItemInFolder(outputPath);
    },
  );
  handleRendererRequest(
    "render:copy-output-path",
    async (taskId: unknown, jobId: unknown) => {
      if (typeof taskId !== "string" || typeof jobId !== "string")
        throw new Error("视频生成作业参数无效");
      clipboard.writeText(await getRenderOutputPath(taskId, jobId));
    },
  );
  handleRendererRequest(
    "prompt-video:start",
    async (
      prompt: unknown,
      durationSeconds: unknown,
      useConfiguredModel: unknown,
    ) => {
      if (
        typeof prompt !== "string" ||
        typeof durationSeconds !== "number" ||
        typeof useConfiguredModel !== "boolean"
      )
        throw new Error("提示词视频参数无效");
      const state = await enqueuePromptVideoJob(
        prompt,
        durationSeconds,
        useConfiguredModel,
      );
      return publishWorkspace(state);
    },
  );
  handleRendererRequest("prompt-video:cancel", async (jobId: unknown) => {
    if (typeof jobId !== "string") throw new Error("提示词视频作业 ID 无效");
    return cancelPromptVideoJob(jobId);
  });
  handleRendererRequest("prompt-video:show-output", async (jobId: unknown) => {
    if (typeof jobId !== "string") throw new Error("提示词视频作业 ID 无效");
    shell.showItemInFolder(await getRenderOutputPath(undefined, jobId));
  });

  createWindow();
  void resumeQueuedRenderJobs();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/** 只返回应用视频目录中的已存在结果，避免打开或复制任意本地路径。 */
async function getRenderOutputPath(
  taskId: string | undefined,
  jobId: string,
): Promise<string> {
  const state = await loadWorkspace();
  const jobs = taskId
    ? state.tasks.find((task) => task.id === taskId)?.renderJobs
    : state.promptVideoJobs;
  const outputPath = jobs?.find((job) => job.id === jobId)?.outputPath;
  if (!outputPath) throw new Error("此作业尚无可用视频文件");
  const exportRoot = resolve(app.getPath("videos"), "Loop Studio");
  const resolvedOutput = resolve(outputPath);
  const pathFromRoot = relative(exportRoot, resolvedOutput);
  if (
    !pathFromRoot ||
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(".." + sep) ||
    isAbsolute(pathFromRoot)
  ) {
    throw new Error("导出文件路径无效");
  }
  const file = await stat(resolvedOutput).catch(() => null);
  if (!file?.isFile()) throw new Error("导出文件不存在，可能已被移动或删除");
  return resolvedOutput;
}

/** 发布带有工作区状态的操作结果，同时保留其额外返回字段。 */
function publishWorkspaceResult<
  T extends { state: Awaited<ReturnType<typeof loadWorkspace>> },
>(result: T): T {
  publishWorkspace(result.state);
  return result;
}

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});

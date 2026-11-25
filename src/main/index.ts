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
import { fileURLToPath } from "node:url";
import {
  createSongTask,
  deleteSongTask,
  importAudioFile,
  importScoreImages,
  loadAudioData,
  removeScoreAsset,
  replaceScoreAsset,
  loadScoreImage,
  loadWorkspace,
  importResources,
  removeResource,
  renameSongTask,
  selectSongTask,
  saveSongProfile,
  saveAudioMap,
  removeAudioAsset,
  setSongTaskStatus,
} from "./workspace-store";
import { getResourceUrl } from "./asset-server";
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
  resumeQueuedRenderJobs,
  setWorkspacePublisher,
} from "./render-service";
import {
  selectSongStyles,
  updateSongStyleIntensity,
  updateSongRenderPlan,
  updateSongVisualContentDrafts,
} from "./workspace-store";

const currentDirectory = dirname(fileURLToPath(import.meta.url));
const sharedUserDataDirectory = join(
  app.getPath("appData"),
  "song-loop-studio",
);
app.setPath("userData", sharedUserDataDirectory);
let mainWindow: BrowserWindow | null = null;

/** 将最新工作区推送给当前 Renderer，并返回同一份状态供 IPC 响应使用。 */
function publishWorkspace(state: Awaited<ReturnType<typeof loadWorkspace>>) {
  mainWindow?.webContents.send("workspace:changed", state);
  return state;
}

/** 创建启用隔离上下文的主窗口并加载开发或打包后的 Renderer 页面。 */
function createWindow() {
  mainWindow = new BrowserWindow({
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

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(currentDirectory, "../renderer/index.html"));
  }

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  setWorkspacePublisher(publishWorkspace);
  ipcMain.handle("docs:open-remotion", async (_event, docsPath: unknown) => {
    if (typeof docsPath !== "string" || !/^\/docs\/[a-z0-9/-]+$/.test(docsPath))
      throw new Error("Remotion 文档路径无效");
    await shell.openExternal(
      new URL(docsPath, "https://www.remotion.dev").toString(),
    );
  });
  // 工作区读取及歌曲任务的增删改查 IPC；任务 ID 是唯一标识，显示名称允许重复。
  ipcMain.handle("workspace:load", () => loadWorkspace());
  ipcMain.handle("task:create", async (_event, title: unknown) => {
    if (typeof title !== "string" || title.length > 120)
      throw new Error("任务名称最多 120 个字符");
    return publishWorkspace(await createSongTask(title));
  });
  ipcMain.handle(
    "task:rename",
    async (_event, taskId: unknown, title: unknown) => {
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
  ipcMain.handle("task:select", async (_event, taskId: unknown) => {
    if (taskId !== null && typeof taskId !== "string")
      throw new Error("歌曲任务 ID 无效");
    return publishWorkspace(await selectSongTask(taskId));
  });
  ipcMain.handle(
    "task:delete",
    async (_event, taskId: unknown, deleteMedia: unknown) => {
      if (typeof taskId !== "string" || typeof deleteMedia !== "boolean")
        throw new Error("歌曲任务 ID 无效");
      return publishWorkspace(await deleteSongTask(taskId, deleteMedia));
    },
  );
  // 音频只保存在本地任务目录，模型只接收用户确认的分析摘要。
  ipcMain.handle("audio:import", async (_event, taskId: unknown) => {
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
  ipcMain.handle(
    "audio:import-path",
    async (_event, taskId: unknown, sourcePath: unknown) => {
      if (typeof taskId !== "string" || typeof sourcePath !== "string")
        throw new Error("音频导入参数无效");
      const result = await importAudioFile(taskId, sourcePath);
      publishWorkspace(result.state);
      return result;
    },
  );
  ipcMain.handle("audio:read", async (_event, taskId: unknown) => {
    if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
    return loadAudioData(taskId);
  });
  ipcMain.handle("audio:remove", async (_event, taskId: unknown) => {
    if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
    return publishWorkspace(await removeAudioAsset(taskId));
  });
  ipcMain.handle(
    "audiomap:save",
    async (_event, taskId: unknown, audiomap: unknown) => {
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
  ipcMain.handle("score:import", async (_event, taskId: unknown) => {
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
  ipcMain.handle(
    "score:import-paths",
    async (_event, taskId: unknown, sourcePaths: unknown) => {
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
  ipcMain.handle(
    "score:replace",
    async (_event, taskId: unknown, assetId: unknown) => {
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
  ipcMain.handle(
    "score:remove",
    async (_event, taskId: unknown, assetId: unknown) => {
      if (typeof taskId !== "string" || typeof assetId !== "string")
        throw new Error("要删除的简谱图片参数无效");
      return publishWorkspace(await removeScoreAsset(taskId, assetId));
    },
  );
  ipcMain.handle(
    "score:read",
    async (_event, taskId: unknown, assetId: unknown) => {
      if (typeof taskId !== "string" || typeof assetId !== "string")
        throw new Error("简谱图片参数无效");
      return loadScoreImage(taskId, assetId);
    },
  );
  // 资源库文件操作：资源与歌曲任务解耦，统一保存在当前本地工作区。
  ipcMain.handle("resource:import", async () => {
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
  ipcMain.handle(
    "resource:import-paths",
    async (_event, sourcePaths: unknown) => {
      if (
        !Array.isArray(sourcePaths) ||
        sourcePaths.some((path) => typeof path !== "string")
      )
        throw new Error("资源文件路径无效");
      return publishWorkspaceResult(await importResources(sourcePaths));
    },
  );
  ipcMain.handle("resource:url", async (_event, resourceId: unknown) => {
    if (typeof resourceId !== "string") throw new Error("资源 ID 无效");
    return getResourceUrl(resourceId);
  });
  ipcMain.handle("resource:remove", async (_event, resourceId: unknown) => {
    if (typeof resourceId !== "string") throw new Error("资源 ID 无效");
    return publishWorkspace(await removeResource(resourceId));
  });
  // 识谱服务配置、发送确认、识谱执行和字段资料保存。
  ipcMain.handle("vision:get-settings", () => getVisionProviderSettings());
  ipcMain.handle("vision:update-settings", async (_event, input: unknown) => {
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
  ipcMain.handle("vision:test-connection", async (_event, input: unknown) => {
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
  ipcMain.handle("image:get-settings", () => getImageProviderSettings());
  ipcMain.handle("image:prepare-asset", async (_event, input: unknown) => {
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
  ipcMain.handle("image:generate-asset", async (_event, token: unknown) => {
    if (typeof token !== "string") throw new Error("图片生成确认令牌无效");
    const resource = await generateConfirmedImageAsset(token);
    return { resource, state: publishWorkspace(await loadWorkspace()) };
  });
  ipcMain.handle("image:update-settings", async (_event, input: unknown) => {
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
  ipcMain.handle(
    "vision:prepare-recognition",
    async (_event, taskId: unknown) => {
      if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
      return prepareScoreRecognition(taskId);
    },
  );
  ipcMain.handle(
    "style:prepare-recommendation",
    async (_event, taskId: unknown) => {
      if (typeof taskId !== "string") throw new Error("歌曲任务 ID 无效");
      return prepareStyleRecommendation(taskId);
    },
  );
  ipcMain.handle(
    "vision:recognize",
    async (_event, taskId: unknown, token: unknown) => {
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
  ipcMain.handle(
    "task:save-profile",
    async (_event, taskId: unknown, profile: unknown, confirmed: unknown) => {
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
  // 风格推荐与选择只接受当前歌曲任务的风格 ID。
  ipcMain.handle(
    "style:recommend",
    async (_event, taskId: unknown, token: unknown) => {
      if (typeof taskId !== "string" || typeof token !== "string")
        throw new Error("歌曲推荐参数无效");
      return publishWorkspace(await recommendSongStyles(taskId, token));
    },
  );
  ipcMain.handle(
    "style:plan-content",
    async (_event, taskId: unknown, token: unknown) => {
      if (typeof taskId !== "string" || typeof token !== "string")
        throw new Error("内容规划参数无效");
      return publishWorkspace(await planSongVisualContent(taskId, token));
    },
  );
  ipcMain.handle(
    "style:update-content-drafts",
    async (_event, taskId: unknown, drafts: unknown) => {
      if (typeof taskId !== "string" || !drafts || typeof drafts !== "object")
        throw new Error("内容方案编辑参数无效");
      return publishWorkspace(
        await updateSongVisualContentDrafts(taskId, drafts),
      );
    },
  );
  ipcMain.handle(
    "style:update-render-plan",
    async (_event, taskId: unknown, renderPlan: unknown) => {
      if (
        typeof taskId !== "string" ||
        !renderPlan ||
        typeof renderPlan !== "object"
      )
        throw new Error("渲染路线编辑参数无效");
      return publishWorkspace(await updateSongRenderPlan(taskId, renderPlan));
    },
  );
  ipcMain.handle(
    "visual-spec:prepare-compilation",
    async (_event, input: unknown) => {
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
  ipcMain.handle(
    "visual-spec:compile-confirmed",
    async (_event, token: unknown) => {
      if (typeof token !== "string")
        throw new Error("VisualSpec 编译确认令牌无效");
      const result = await compileConfirmedVisualSpec(token);
      if (result.state) publishWorkspace(result.state);
      return result;
    },
  );
  ipcMain.handle(
    "prompt-video:plan-content",
    async (_event, prompt: unknown, useConfiguredModel: unknown) => {
      if (typeof prompt !== "string" || typeof useConfiguredModel !== "boolean")
        throw new Error("提示词内容规划参数无效");
      return createPromptVisualContentDrafts(prompt, useConfiguredModel);
    },
  );
  ipcMain.handle(
    "style:select",
    async (_event, taskId: unknown, styleIds: unknown) => {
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
  ipcMain.handle(
    "style:update-intensity",
    async (
      _event,
      taskId: unknown,
      styleOptionId: unknown,
      intensity: unknown,
    ) => {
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
  ipcMain.handle(
    "render:start",
    async (
      _event,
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
  ipcMain.handle(
    "render:start-visual-plan",
    async (_event, taskId: unknown, durationSeconds: unknown) => {
      if (typeof taskId !== "string" || typeof durationSeconds !== "number")
        throw new Error("已确认内容计划渲染参数无效");
      return enqueueSongVisualPlanRenderJob(taskId, durationSeconds);
    },
  );
  ipcMain.handle(
    "prompt-video:start-approved-plan",
    async (_event, input: unknown) => {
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
  ipcMain.handle(
    "render:cancel",
    async (_event, taskId: unknown, jobId: unknown) => {
      if (typeof taskId !== "string" || typeof jobId !== "string")
        throw new Error("视频生成作业参数无效");
      return cancelSongRenderJob(taskId, jobId);
    },
  );
  ipcMain.handle(
    "render:show-output",
    async (_event, taskId: unknown, jobId: unknown) => {
      if (typeof taskId !== "string" || typeof jobId !== "string")
        throw new Error("视频生成作业参数无效");
      const outputPath = await getRenderOutputPath(taskId, jobId);
      shell.showItemInFolder(outputPath);
    },
  );
  ipcMain.handle(
    "render:copy-output-path",
    async (_event, taskId: unknown, jobId: unknown) => {
      if (typeof taskId !== "string" || typeof jobId !== "string")
        throw new Error("视频生成作业参数无效");
      clipboard.writeText(await getRenderOutputPath(taskId, jobId));
    },
  );
  ipcMain.handle(
    "prompt-video:start",
    async (
      _event,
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
  ipcMain.handle("prompt-video:cancel", async (_event, jobId: unknown) => {
    if (typeof jobId !== "string") throw new Error("提示词视频作业 ID 无效");
    return cancelPromptVideoJob(jobId);
  });

  createWindow();
  void resumeQueuedRenderJobs();
  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/** 只返回应用视频目录中的已存在结果，避免打开或复制任意本地路径。 */
async function getRenderOutputPath(
  taskId: string,
  jobId: string,
): Promise<string> {
  const state = await loadWorkspace();
  const outputPath = state.tasks
    .find((task) => task.id === taskId)
    ?.renderJobs.find((job) => job.id === jobId)?.outputPath;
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

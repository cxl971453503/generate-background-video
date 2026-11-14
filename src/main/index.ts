import {app, BrowserWindow, dialog, ipcMain, shell} from 'electron';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {
  createSongTask,
  deleteSongTask,
  importScoreImages,
  loadScoreImage,
  loadWorkspace,
  renameSongTask,
  selectSongTask,
  saveSongProfile,
  setSongTaskStatus,
} from './workspace-store';
import {
  getVisionProviderSettings,
  prepareScoreRecognition,
  recognizeSongTask,
  updateVisionProviderSettings,
} from './vision-provider';
import type {SongProfile} from '../shared/domain';
import {cancelSongRenderJob, enqueueSongRenderJobs, resumeQueuedRenderJobs, setWorkspacePublisher} from './render-service';
import {recommendSongStyles, selectSongStyles, updateSongStyleIntensity} from './workspace-store';

const currentDirectory = dirname(fileURLToPath(import.meta.url));
let mainWindow: BrowserWindow | null = null;

/** 将最新工作区推送给当前 Renderer，并返回同一份状态供 IPC 响应使用。 */
function publishWorkspace(state: Awaited<ReturnType<typeof loadWorkspace>>) {
  mainWindow?.webContents.send('workspace:changed', state);
  return state;
}

/** 创建启用隔离上下文的主窗口并加载开发或打包后的 Renderer 页面。 */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1080,
    minHeight: 680,
    title: '歌曲背景循环视频生成器',
    backgroundColor: '#0d1016',
    webPreferences: {
      preload: join(currentDirectory, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  if (process.env.ELECTRON_RENDERER_URL) {
    void mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL);
  } else {
    void mainWindow.loadFile(join(currentDirectory, '../renderer/index.html'));
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(async () => {
  setWorkspacePublisher(publishWorkspace);
  // 工作区读取及歌曲任务的增删改查 IPC。
  ipcMain.handle('workspace:load', () => loadWorkspace());
  ipcMain.handle('task:create', async (_event, title: unknown) => {
    if (typeof title !== 'string' || title.length > 120) throw new Error('歌曲名称最多 120 个字符');
    return publishWorkspace(await createSongTask(title));
  });
  ipcMain.handle('task:rename', async (_event, taskId: unknown, title: unknown) => {
    if (typeof taskId !== 'string' || typeof title !== 'string' || title.length > 120) {
      throw new Error('歌曲任务参数无效');
    }
    return publishWorkspace(await renameSongTask(taskId, title));
  });
  ipcMain.handle('task:select', async (_event, taskId: unknown) => {
    if (taskId !== null && typeof taskId !== 'string') throw new Error('歌曲任务 ID 无效');
    return publishWorkspace(await selectSongTask(taskId));
  });
  ipcMain.handle('task:delete', async (_event, taskId: unknown, deleteMedia: unknown) => {
    if (typeof taskId !== 'string' || typeof deleteMedia !== 'boolean') throw new Error('歌曲任务 ID 无效');
    return publishWorkspace(await deleteSongTask(taskId, deleteMedia));
  });
  // 简谱导入由系统文件选择器完成，图片读取只允许按歌曲任务和资源 ID 查询。
  ipcMain.handle('score:import', async (_event, taskId: unknown) => {
    if (typeof taskId !== 'string') throw new Error('歌曲任务 ID 无效');
    if (!mainWindow) throw new Error('应用窗口不可用');
    const selection = await dialog.showOpenDialog(mainWindow, {
      title: '选择简谱图片',
      properties: ['openFile', 'multiSelections'],
      filters: [{name: '简谱图片', extensions: ['png', 'jpg', 'jpeg', 'webp']}],
    });
    if (selection.canceled || selection.filePaths.length === 0) {
      return {state: await loadWorkspace(), rejected: [], cancelled: true};
    }
    return publishWorkspaceResult(await importScoreImages(taskId, selection.filePaths));
  });
  ipcMain.handle('score:read', async (_event, taskId: unknown, assetId: unknown) => {
    if (typeof taskId !== 'string' || typeof assetId !== 'string') throw new Error('简谱图片参数无效');
    return loadScoreImage(taskId, assetId);
  });
  // 识谱服务配置、发送确认、识谱执行和字段资料保存。
  ipcMain.handle('vision:get-settings', () => getVisionProviderSettings());
  ipcMain.handle('vision:update-settings', async (_event, input: unknown) => {
    if (!input || typeof input !== 'object') throw new Error('识谱服务设置无效');
    const values = input as {endpoint?: unknown; model?: unknown; apiKey?: unknown};
    if (typeof values.endpoint !== 'string' || typeof values.model !== 'string' || (values.apiKey !== undefined && typeof values.apiKey !== 'string')) {
      throw new Error('识谱服务设置无效');
    }
    return updateVisionProviderSettings({endpoint: values.endpoint, model: values.model, apiKey: values.apiKey as string | undefined});
  });
  ipcMain.handle('vision:prepare-recognition', async (_event, taskId: unknown) => {
    if (typeof taskId !== 'string') throw new Error('歌曲任务 ID 无效');
    return prepareScoreRecognition(taskId);
  });
  ipcMain.handle('vision:recognize', async (_event, taskId: unknown, token: unknown) => {
    if (typeof taskId !== 'string' || typeof token !== 'string') throw new Error('识谱任务参数无效');
    const before = (await loadWorkspace()).tasks.find((task) => task.id === taskId);
    if (!before || before.scoreAssets.length === 0) throw new Error('请先为这首歌添加简谱图片');
    publishWorkspace(await setSongTaskStatus(taskId, 'recognizing'));
    try {
      return publishWorkspace(await recognizeSongTask(taskId, token));
    } catch (error) {
      const latest = (await loadWorkspace()).tasks.find((task) => task.id === taskId);
      publishWorkspace(await setSongTaskStatus(taskId, latest?.profile ? 'review-required' : 'images-added'));
      throw error;
    }
  });
  ipcMain.handle('task:save-profile', async (_event, taskId: unknown, profile: unknown, confirmed: unknown) => {
    if (typeof taskId !== 'string' || !profile || typeof profile !== 'object' || typeof confirmed !== 'boolean') {
      throw new Error('歌曲资料参数无效');
    }
    return publishWorkspace(await saveSongProfile(taskId, profile as SongProfile, confirmed));
  });
  // 风格推荐与选择只接受当前歌曲任务的风格 ID。
  ipcMain.handle('style:recommend', async (_event, taskId: unknown) => {
    if (typeof taskId !== 'string') throw new Error('歌曲任务 ID 无效');
    return publishWorkspace(await recommendSongStyles(taskId));
  });
  ipcMain.handle('style:select', async (_event, taskId: unknown, styleIds: unknown) => {
    if (typeof taskId !== 'string' || !Array.isArray(styleIds) || styleIds.some((id) => typeof id !== 'string')) {
      throw new Error('风格选择参数无效');
    }
    return publishWorkspace(await selectSongStyles(taskId, styleIds));
  });
  ipcMain.handle('style:update-intensity', async (_event, taskId: unknown, styleOptionId: unknown, intensity: unknown) => {
    if (typeof taskId !== 'string' || typeof styleOptionId !== 'string' || typeof intensity !== 'number') throw new Error('风格参数无效');
    return publishWorkspace(await updateSongStyleIntensity(taskId, styleOptionId, intensity));
  });
  // 渲染 IPC 创建、取消作业；文件展示仅打开已保存输出的所在目录。
  ipcMain.handle('render:start', async (_event, taskId: unknown, styleIds: unknown) => {
    if (typeof taskId !== 'string' || !Array.isArray(styleIds) || styleIds.some((id) => typeof id !== 'string')) {
      throw new Error('视频生成参数无效');
    }
    return enqueueSongRenderJobs(taskId, styleIds);
  });
  ipcMain.handle('render:cancel', async (_event, taskId: unknown, jobId: unknown) => {
    if (typeof taskId !== 'string' || typeof jobId !== 'string') throw new Error('视频生成作业参数无效');
    return cancelSongRenderJob(taskId, jobId);
  });
  ipcMain.handle('render:show-output', async (_event, taskId: unknown, jobId: unknown) => {
    if (typeof taskId !== 'string' || typeof jobId !== 'string') throw new Error('视频生成作业参数无效');
    const state = await loadWorkspace();
    const outputPath = state.tasks.find((task) => task.id === taskId)?.renderJobs.find((job) => job.id === jobId)?.outputPath;
    if (!outputPath) throw new Error('此作业尚无可用视频文件');
    shell.showItemInFolder(outputPath);
  });

  createWindow();
  void resumeQueuedRenderJobs();
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

/** 发布带有工作区状态的操作结果，同时保留其额外返回字段。 */
function publishWorkspaceResult<T extends {state: Awaited<ReturnType<typeof loadWorkspace>>}>(result: T): T {
  publishWorkspace(result.state);
  return result;
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});


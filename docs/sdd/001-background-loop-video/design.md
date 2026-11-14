# 正式产品模块设计

## 目录与模块

- src/main：Electron 主进程、应用生命周期、文件对话框、白名单 IPC、凭据、持久化与渲染队列。
- src/preload：最小化、白名单化 API 桥接。
- src/renderer：React 任务列表、歌曲详情、识谱校对、风格、生成结果。
- src/shared：共享类型、Schema、事件协议。
- src/domain：会话/歌曲任务/风格/生成作业对象和状态迁移。
- src/main/vision-provider.ts：OpenAI-compatible Vision 服务与逐次图片外发授权。
- src/main/render-service.ts：Remotion bundling、作业队列、取消、恢复、进度和输出校验。
- src/video：正式 Remotion 合成入口、模板与动态内容。
- docs：PRD、SDD 和开发记录。

## 模块职责

### Electron 主进程
负责应用生命周期、会话仓储、图片导入、模型凭据、识谱请求、Remotion 渲染和生成队列。所有操作接收 songTaskId；渲染还需 styleOptionId。

### React Renderer
以歌曲任务列表为主导航；打开任务后显示图片、歌曲资料、风格候选和视频结果。所有编辑都保存在对应歌曲任务内。

### Vision Provider
独立接口接入可配置的多模态模型。外发图片前展示当前歌曲、文件清单和端点并取得用户确认。模型返回按 Schema 验证的草稿；错误保留输入并支持手动处理。

### Remotion Renderer
参数化模板输出 MP4。每个 RenderJob 使用唯一输出位置，支持进度、取消、错误恢复、文件校验和逐项重试。输出归档在系统视频目录，不包含播放器控制。

### 本地数据
工作区 JSON 使用 schemaVersion，存放多个歌曲任务；图片以任务相对路径归档，视频存到系统“视频/Loop Studio”目录。RenderJob 创建时保留风格参数快照。

## 数据隔离

- 识谱、推荐和生成命令都必须提供 songTaskId。
- RenderJob 必须提供 styleOptionId，保存参数快照。
- 并发任务用独立 requestId、状态和错误对象。
- 修改歌曲资料后，旧风格标记为过期或需用户确认。
- 删除歌曲任务时让用户决定是否删除关联媒体。
- 对话入口不能把整个会话当成单首歌曲上下文。

## IPC 和安全

主进程通过白名单命令暴露文件导入、任务读写、识谱、风格推荐、生成和取消。Renderer 不持有明文密钥，不开放任意 IPC。校验文件类型/大小、路径和外部模型返回。图片只发送当前歌曲且须显式确认。

## 构建配置

electron-vite 6 使用 `main.build.externalizeDeps` 与 `preload.build.externalizeDeps` 外置 Node 依赖。项目 TypeScript 文件使用相对导入，不配置 `baseUrl` 或未使用的 `paths` alias。

## 首版建议接口

recognizeScore(songTaskId, scoreAssetIds, consentId) 返回识谱草稿。  
recommendStyles(songTaskId, confirmedProfile) 返回候选列表。  
renderStyle(songTaskId, styleOptionId) 返回一个 RenderJob。  
renderSelectedStyles(songTaskId, styleOptionIds) 创建多个独立 RenderJob。

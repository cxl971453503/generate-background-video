# 歌曲背景循环视频生成器

Windows 桌面客户端工作区，按歌曲任务管理简谱资料、推荐风格和视频导出。

## 开发

需要 Node.js 22 或兼容的 npm 环境。

```powershell
npm install
npm run dev
```

构建桌面端资源并运行类型检查：

```powershell
npm run typecheck
npm run build
```

## MVP 工作流

1. 新建一首歌曲的任务，上传一张或多张 PNG/JPG/WebP 简谱图。
2. 在“模型与渲染设置”配置 OpenAI-compatible Vision 服务。API Key 使用 Electron `safeStorage` 加密保存。
3. 点击识谱后核对接收地址和文件清单，再确认发送。识谱结果逐字段编辑并标记核对后才能确认歌曲资料。
4. 推荐 3 种视频风格，可调整动效强度、单独导出或批量导出。
5. MP4 使用本地 Remotion 渲染，规格为 H.264、1920×1080、30fps，保存在系统“视频\Loop Studio”目录。

导出时 Remotion 优先复用系统 Chrome 或 Edge 的 headless 模式；未检测到时会准备 Remotion Headless Shell。

## 渲染验证

```powershell
npm run verify:render
```

该命令为三个内置模板各导出 2 秒短片，并校验 MP4 编码、分辨率、帧率和时长。Remotion 发布授权需在确定运营主体和分发方式后按官方当前条款复核。

产品需求与模块验收记录见 [docs/PRD.md](docs/PRD.md) 和 [docs/sdd/001-background-loop-video/tasks.md](docs/sdd/001-background-loop-video/tasks.md)。

# 歌曲背景循环视频生成器

Windows 桌面工作台，用歌曲资料生成无文字、可循环的 Remotion 背景视频。

## 开发

需要 Node.js 22 或兼容的 npm 环境。

```powershell
npm install
npm run dev
```

检查类型并构建客户端及固定 Remotion 模板 bundle：

```powershell
npm run typecheck
npm run build
```

## 工作流

1. 创建歌曲任务，导入简谱图片、歌曲音频或直接手动填写歌曲资料。简谱可在用户确认后发送模型识读；音频留在本机分析。
2. 用户确认外发范围后，工作台优先使用本机音频骨架；仅有简谱时构造明确标记的参考 audiomap，再依次请求模型生成结构化 `emotion_profile` 和 3 组 `visual_spec`。
3. 每组方案只能选择模板注册表提供的原语、运动模式和参数。Zod、引用、循环及性能规则会在本地校验；单次修复失败或低置信时使用默认规格。
4. 用户选择一种方案并设置 5–60 秒导出时长。固定的 `LoopBackground` composition 读取规格 props，由本地参数化模板绘制；LLM 不生成或执行 Remotion 代码。
5. 导出 H.264 MP4；视频旁保存 `.emotion_profile.json`、`.visual_spec.json`、可用的 `.audiomap.json` 和 `.meta.json`。输出保存在系统“视频\Loop Studio”目录。

## 渲染验证

```powershell
npm run verify:render
```

验证默认方案、暖色几何和暗色网格三组规格，检查非法规格回退、实际首尾帧 MAE（小于 2/255），并导出 2 秒 H.264 冒烟视频验证编码、分辨率和帧率。

Remotion 发布授权需在确定运营主体和分发方式后按官方当前条款复核。项目导航见 [docs/PROJECT_MAP.md](docs/PROJECT_MAP.md)，产品需求与模块验收记录见 [docs/PRD.md](docs/PRD.md) 和 [docs/sdd/001-background-loop-video/tasks.md](docs/sdd/001-background-loop-video/tasks.md)。

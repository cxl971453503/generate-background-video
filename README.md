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

## SDD-002 开发进度

SDD-002 的 VCP-01 至 VCP-07 已实现。歌曲与自由提示词均可在单独确认外发后，将已批准内容、技术路线和就绪素材编译为 VisualSpec；本地校验图层映射、可用原语、资源键、循环和输出规格。编译结果绑定来源指纹；确认渲染后进入固定 Remotion 队列，冻结 VisualSpec 和本地资源 ID，并执行循环接缝及 MP4 规格检查。详见 [SDD-002 规格](docs/sdd/002-visual-content-planning/spec.md) 和 [SDD-002 任务列表](docs/sdd/002-visual-content-planning/tasks.md)。

## 渲染验证

```powershell
npm run verify:content-plan
```

该检查覆盖 SDD-002 内容计划的静/动态字段、循环帧数与帧率、能力路线阻断、情绪证据来源和段落引用、候选实质差异、版本快照，以及自由提示词不携带歌曲音频来源。

```powershell
npm run verify:render
```

验证默认方案、暖色几何和暗色网格三组规格，检查非法规格回退、实际首尾帧 MAE（小于 2/255），并导出 2 秒 H.264 冒烟视频验证编码、分辨率和帧率。

Remotion 发行许可需在产品开发完成、进入发行准备阶段后，按实际运营主体和分发方式复核当前条款。项目导航见 [docs/PROJECT_MAP.md](docs/PROJECT_MAP.md)，产品需求与模块验收记录见 [docs/PRD.md](docs/PRD.md) 和 [docs/sdd/001-background-loop-video/tasks.md](docs/sdd/001-background-loop-video/tasks.md)。

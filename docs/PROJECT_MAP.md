# Loop Studio 项目地图

> 本文是源码导航和当前能力说明，不是产品路线图。状态以当前代码为准；需求文档中尚未落地的事项不会标成“已实现”。提示词由固定指令、源码动态生成的 Schema/能力清单和运行时歌曲数据共同组成，本文列出固定指令与动态输入，不复制每次请求的全部 JSON。

## 项目是什么

Loop Studio 是一个 Electron 桌面工作台：围绕每首歌创建独立任务，导入简谱、音频或手工填写资料，生成视觉方案，再由本机固定 Remotion 模板渲染无文字循环背景视频。模型负责识谱或结构化视觉规划；模型不生成、编译或执行 Remotion 代码。

当前项目采用 Electron、React、TypeScript、Zod 和 Remotion。主要产品目标与验收要求见 [PRD](./PRD.md)，模块设计见 [设计说明](./sdd/001-background-loop-video/design.md)，日常启动和检查命令见 [README](../README.md)。

SDD-002 [视频内容规划与渲染路线选择](./sdd/002-visual-content-planning/spec.md) 的 VCP-01 至 VCP-07 已完成：歌曲与自由提示词均可编辑并确认内容、逐元素路线和本地素材；编译请求单独展示服务与提示词；通过严格映射校验的 VisualSpec 可进入固定 Remotion 队列。计划作业冻结规格、编译来源和素材资源 ID，启动及恢复时复核，完成循环接缝与 H.264 规格检查后归档视频。未来渲染技术仍须独立完成确定性与循环验收后才能启用。

## 一眼看懂数据流

```mermaid
flowchart LR
  A[简谱图片] --> B[用户确认后可选：模型识谱]
  B --> C[歌曲资料复核与整首确认]
  D[手工填写] --> C
  E[音频文件] --> F[Renderer 本机分析]
  C --> G[已确认资料 + audiomap]
  F --> G
  G --> H[确认本次歌曲资料外发范围]
  H --> I[模型生成情绪证据 + 3 个内容草案]
  J[自由提示词] --> K[直接生成入口]
  K --> K2[本机模板或已选模型生成 VisualSpec]
  K2 --> K3[Schema 与模板参数校验]
  K3 --> S
  J --> K4[先规划并审阅内容]
  I --> L[用户编辑并确认一个内容方案]
  K4 --> L
  L --> M[按能力目录选择逐元素技术路线]
  M --> N[批准路线并准备本地素材]
  N --> O[单独预览编译服务与完整提示词]
  O --> P[用户确认后编译 VisualSpec]
  P --> Q[本地校验图层映射、资源、参数与循环]
  Q -->|通过| R[冻结规格、来源指纹与资源 ID]
  R --> S[固定 LoopBackground 渲染队列]
  S --> T[首尾帧与 H.264 媒体规格校验]
  T --> U[MP4 + VisualSpec / 来源元数据]
```

简谱图片只在用户确认对应文件后发送给识谱服务；歌曲资料和音频分析摘要只在单独确认外发范围后用于 VCP-02 内容规划。原始音频始终留在本机。仅有简谱时生成的是 `score-reference` 参考骨架，不是音频测量结果。歌曲流程由 VCP-02 产出有证据来源的情绪判断和三个可编辑内容草案，不生成 VisualSpec；内容确认、技术路线批准、逐项图片生成授权和 VisualSpec 编译确认是分开的步骤。自由提示词页面提供直接生成和先规划并审阅两种入口：直接生成使用本机模板或已选模型生成 VisualSpec；内容计划一旦建立，必须完成路线审阅、素材准备和单独编译确认后才能渲染。两种入口都使用固定 Remotion 模板和渲染验收。

## 系统模块地图

```mermaid
flowchart TB
  UI[Renderer\nsrc/renderer] <-->|白名单 API| P[Preload\nsrc/preload]
  P <-->|IPC| M[Electron 主进程\nsrc/main]
  M --> W[本地工作区与媒体\nworkspace-store]
  M --> V[内容规划与 VisualSpec 编译\nvision-provider]
  M --> IMG[按项授权素材生成与资源解析\nimage-provider / asset-server]
  M --> JOB[渲染队列与导出\nrender-service]
  UI --> AUDIO[本机 Web Audio 分析\naudio-analysis]
  UI --> SH[共享领域模型与 Schema\nsrc/shared]
  M --> SH
  UI --> REVIEW[内容 / 技术路线审阅\nVisualPlanReviewEditor / RenderPlanReviewEditor]
  REVIEW --> SH
  V --> SH
  JOB --> BUNDLE[固定 Remotion bundle]
  BUNDLE --> ROOT[LoopBackground composition]
  ROOT --> PRIM[参数化原语\nsrc/video/primitives]
  PRIM --> REG[能力注册表与参数校验\nvideo/lib/registry]
```

| 位置           | 职责                                                                                                         | 推荐入口                                                                                                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main`     | IPC、工作区读写、输入校验、外发确认、内容规划与 VisualSpec 编译、逐项素材准备、作业队列和 Remotion 导出      | [index.ts](../src/main/index.ts)、[workspace-store.ts](../src/main/workspace-store.ts)、[vision-provider.ts](../src/main/vision-provider.ts)、[image-provider.ts](../src/main/image-provider.ts)、[render-service.ts](../src/main/render-service.ts) |
| `src/preload`  | 通过 `contextBridge` 暴露 Renderer 所需的白名单 API，不直接暴露 `ipcRenderer`                                | [index.ts](../src/preload/index.ts)                                                                                                                                                                                                                  |
| `src/renderer` | 歌曲与自由提示词工作流、内容和路线复核、素材准备、资源库、音频本机分析                                       | [App.tsx](../src/renderer/App.tsx)、[VisualPlanReviewEditor.tsx](../src/renderer/VisualPlanReviewEditor.tsx)、[RenderPlanReviewEditor.tsx](../src/renderer/RenderPlanReviewEditor.tsx)、[audio-analysis.ts](../src/renderer/audio-analysis.ts)       |
| `src/shared`   | 歌曲任务和作业类型、状态推导、内容计划/路线/能力目录契约、来源与候选差异校验、VisualSpec 编译映射和 Zod 校验 | [domain.ts](../src/shared/domain.ts)、[content-planning.ts](../src/shared/content-planning.ts)、[visual-content-plan.ts](../src/shared/visual-content-plan.ts)、[visual-spec.ts](../src/shared/visual-spec.ts)                                       |
| `src/video`    | 单一 Remotion 合成、视觉原语、循环计算和模板能力注册表                                                       | [Root.tsx](../src/video/Root.tsx)、[LoopBackground.tsx](../src/video/compositions/LoopBackground.tsx)、[registry.ts](../src/video/lib/registry.ts)                                                                                                   |
| `scripts`      | 固定模板 bundle 构建、内容规划契约和真实渲染/循环校验                                                        | [build-remotion-template.mjs](../scripts/build-remotion-template.mjs)、[verify-content-plan-contract.mjs](../scripts/verify-content-plan-contract.mjs)、[verify-render.mjs](../scripts/verify-render.mjs)                                            |

主窗口启用了 `contextIsolation`、`sandbox` 和 `nodeIntegration: false`。本地数据模型定义在 `src/shared/domain.ts`；唯一歌曲任务 ID 是关联图片、资料、风格和 RenderJob 的键，显示名称允许重复。

## 当前 Remotion 模板能力

这里的“已接入”指能力已进入项目模板注册表和固定渲染路径，不代表 Remotion 本身的所有功能。可配置值和更完整的能力展示在应用内 Remotion 能力页；机器可读约束以 [registry.ts](../src/video/lib/registry.ts) 为准。

| 注册原语              | 当前用途与主要可调项                                                              | 允许的运动模式                                     |
| --------------------- | --------------------------------------------------------------------------------- | -------------------------------------------------- |
| `gradient_background` | 全屏底色渐变；颜色槽、角度、漂移量                                                | `static`、`sine`、`drift_loop`                     |
| `particle_field`      | 确定性粒子；20–500 个、尺寸、速度、颜色                                           | `linear_loop`、`sine`、`vortex_loop`、`drift_loop` |
| `geometry_layer`      | 圆、矩形、圆环、线、三角形、菱形、多边形、星形、拱门、十字；数量、尺寸、描边/填充 | `sine`、`pulse`、`static`、`drift_loop`            |
| `path_layer`          | 受字符集校验的 SVG 路径；重复数量、尺寸、描边/填充                                | `sine`、`pulse`、`static`、`drift_loop`            |
| `image_asset`         | 本地资源库图片；位置、尺寸、裁切、圆角、轻微缩放                                  | `sine`、`static`、`drift_loop`                     |
| `video_asset`         | 本地静音视频素材；位置、尺寸、裁切、圆角                                          | `static`                                           |
| `grid_drift`          | 可上下左右循环移动的网格；格距、方向、速度、线宽                                  | `linear_loop`、`drift_loop`、`static`              |
| `noise_overlay`       | 确定性 SVG 颗粒纹理；尺度、强度、颜色                                             | `static`、`drift_loop`                             |
| `light_streak`        | 周期穿过画面的光带；数量、宽度、长度、角度、速度                                  | `linear_loop`、`sine`、`drift_loop`                |
| `ripple_layer`        | 同心圆扩散涟漪；组数、半径、速度、线宽                                            | `ripple_loop`、`pulse`                             |
| `paint_splash`        | 颜料团块与飞滴的甩入/飞溅循环；4–12 色、笔触、飞点、速度、扩散和纹理              | `splash_loop`、`drift_loop`、`pulse`               |
| `audio_visualizer`    | 柱状、波形或环形音频响应；8–64 段、样式、布局、振幅、平滑、辉光                   | `audio_reactive`、`pulse`、`linear_loop`           |

全部模板运动模式：`sine`、`linear_loop`、`vortex_loop`、`pulse`、`static`、`drift_loop`、`ripple_loop`、`splash_loop`、`audio_reactive`。模式按原语限制，模型不能把某一模式任意用于所有元素。

**组合与导出约束**

- 一套固定 composition：`LoopBackground`；当前是单一循环背景，没有分镜时间线。
- 当前推荐与导出规格为 1920×1080、30 fps、H.264 MP4；时长为 5–60 秒整数秒，默认 20 秒。
- 每个 visual spec 最多 8 个图层、最多 3 个媒体图层、最多 500 个粒子、透明度总和最多 4；参数范围由 registry/Zod 校验。
- 动画使用局部帧、整数循环周期与 seeded random；不执行模型代码，也不依赖 CSS 动画时间轴或 `Math.random()`。
- 导出前对首尾帧做像素比较：平均 RGB 差小于 2/255，显著变化像素比例不超过 16%；失败时停止导出。
- 通过本地资源库读取图片和静音视频。缺少图片时，用户在导出确认中允许外发并且已配置图片服务，才会调用图片生成；缺少视频必须先导入资源库。

**能力状态分层**

| 状态     | 当前范围                                                                                                       |
| -------- | -------------------------------------------------------------------------------------------------------------- |
| 已接入   | 上表 12 类原语、注册表参数校验、固定单场景 composition、音频响应原语、本地图片/视频素材层、循环检查和 MP4 导出 |
| 可配置   | OpenAI-compatible 视觉/识谱模型；图片生成服务可配置多组 OpenAI 或 Cloudflare，按优先级和最大尝试次数切换       |
| 尚未接入 | 多镜头/转场编排，额外模糊/辉光/调色效果包，Three.js、Lottie、Rive 等 3D/动画资产运行时                         |
| 产品禁用 | 背景画面里的文字、歌词、曲名、字幕、Logo、水印和 UI；模型不能输出或执行 Remotion/React/HTML/CSS 源码           |

## AI 与本机处理阶段

提示词请求使用 OpenAI-compatible Chat Completions 接口。当前代码把提示内容放在 `user` 消息中；不是由模型自由决定执行计划，而是由固定指令、Schema、能力清单和受校验的运行时数据限定输出。歌曲内容规划和自由提示词的“先规划并审阅”入口会先生成内容计划，再逐元素批准技术路线、准备素材，并在单独确认后编译 VisualSpec；自由提示词的“生成视频”入口则按本机模板或已选模型直接生成 VisualSpec。

| 阶段                                                                                                          | 触发和输入                                                                        | 固定提示词/约束                                                                                                                                                                                                                                                           | 输出、校验与失败处理                                                                                                                                                                     | 源码入口                                                                                                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 简谱图片识读                                                                                                  | 用户逐次确认文件、端点和模型后；发送当前歌曲唯一简谱图片                          | “识读这张简谱图片。不要猜测图片中没有依据的信息。仅返回一个 JSON 对象，不要 Markdown。每个字段格式为 `{value, confidence}`……字段为 songTitle、lyrics、tempoBpm、timeSignature、keySignature、mood、notesSummary。未识别字段的 value 设为 null、confidence 设为 unknown。” | 解析 JSON 与字段 Schema；保存为待校对草稿，不自动确认字段。请求失败保留本地图片，可重试或手工填写。                                                                                      | [vision-provider.ts](../src/main/vision-provider.ts) `generateProfileFromScore` / `recognizeSongTask`                                                                                                              |
| 音频本机分析                                                                                                  | 用户导入音频后，在 Renderer 用 Web Audio 解码和本地分析；不调用模型               | **没有提示词**。分析器本机提取节拍/BPM 估计、downbeat、段落、能量曲线、起音与 16 段频谱摘要。                                                                                                                                                                             | 结果标为 `source=audio`；这是确定性基础分析，不等于专业转录，不做和弦/调性或乐器识别。仅简谱时另建 `score-reference` 低置信骨架。                                                        | [audio-analysis.ts](../src/renderer/audio-analysis.ts)、[visual-spec.ts](../src/shared/visual-spec.ts)                                                                                                             |
| SDD-002 歌曲内容规划（VCP-02）                                                                                | 歌曲资料整首确认、单独确认外发范围后；输入已确认字段与本机 `audiomap` 或简谱参考  | 音乐顾问把可核对事实和来源放入 `evidence`；视觉导演生成内容方案，不输出 VisualSpec 或技术路线。                                                                                                                                                                           | 返回带证据的情绪判断和三个可编辑内容候选，包含静态/动态表现、素材准备方式与循环动效。校验事实来源和值、段落引用、循环帧数/帧率和候选差异；保存输入指纹、提示词/Schema 版本、模型和时间。 | [content-planning.ts](../src/shared/content-planning.ts)、[vision-provider.ts](../src/main/vision-provider.ts) `planSongVisualContent`                                                                             |
| 自由提示词直接生成                                                                                            | 提示词 1–1200 字符、时长 5–60 秒；可选择使用已配置模型；不携带歌曲资料或 audiomap | 未选模型时要求提示词匹配内置颜料飞溅模板；勾选模型时向已配置服务发送提示词和时长，要求返回受限的循环背景 VisualSpec。                                                                                                                                                     | 本机或模型规格均通过 VisualSpec Schema 和模板参数校验，再进入固定渲染队列；渲染不关联歌曲音频。开始内容规划后，直接生成入口会被阻止。                                                    | [App.tsx](../src/renderer/App.tsx) `generate`、[vision-provider.ts](../src/main/vision-provider.ts) `createVisualSpecFromPrompt`、[prompt-spec.ts](../src/shared/prompt-spec.ts)                                   |
| 自由提示词内容规划                                                                                            | 提示词 1–1200 字符；明确选择使用已配置模型；不携带歌曲资料或 audiomap             | 视觉导演根据提示词生成三个内容候选。                                                                                                                                                                                                                                      | 与歌曲候选共用内容计划契约及结构/实质差异校验；候选草案和提示词快照按提示词保存在本机 Renderer `localStorage`。确认规划后继续路线、素材和 VisualSpec 编译流程。                          | [vision-provider.ts](../src/main/vision-provider.ts) `createPromptVisualContentDrafts`、[content-planning.ts](../src/shared/content-planning.ts)                                                                   |
| 内容与技术路线审阅（VCP-03/04）                                                                               | 用户选择并编辑一个内容候选，再逐项选择技术路线；能力目录来自当前模板注册表        | 不调用模型。每个元素的路线、依赖、支持状态和能力目录快照由本地契约管理；`available` 以外的路线不能批准。                                                                                                                                                                  | 编辑已批准内容会退回复核；路线、素材绑定或能力目录变化会使相关批准/编译结果失效。                                                                                                        | [VisualPlanReviewEditor.tsx](../src/renderer/VisualPlanReviewEditor.tsx)、[RenderPlanReviewEditor.tsx](../src/renderer/RenderPlanReviewEditor.tsx)、[visual-content-plan.ts](../src/shared/visual-content-plan.ts) |
| VCP-05 本地素材准备                                                                                           | 已批准内容与媒体路线；先匹配资源库，缺少图片时逐项展示服务端点、模型和完整提示词  | 仅用户确认后调用图片服务；视频素材由用户导入，不在此流程生成。                                                                                                                                                                                                            | 图片结果先入资源库供预览，用户确认绑定后才标为就绪；编译要求媒体类型、元素绑定和资源 ID 通过检查。                                                                                       | [RenderPlanReviewEditor.tsx](../src/renderer/RenderPlanReviewEditor.tsx)、[image-provider.ts](../src/main/image-provider.ts)、[workspace-store.ts](../src/main/workspace-store.ts)                                 |
| VisualSpec 编译（VCP-06）                                                                                     | 内容、路线和必需素材已批准/就绪后；先展示编译服务、模型与完整提示词               | 单独用户确认后才调用配置模型；模型只返回元素与参数等受限字段，固定 composition、导出规格和已批准素材清单由本地补齐。                                                                                                                                                      | 本地核对每个图层到已批准元素的映射、原语路线、参数/循环、资源键和来源指纹；保存编译版本、提示词版本、模型、输入指纹与时间。上游变化或时长改变会使结果失效。                              | [vision-provider.ts](../src/main/vision-provider.ts) `prepareVisualSpecCompilation` / `compileConfirmedVisualSpec`、[visual-content-plan.ts](../src/shared/visual-content-plan.ts)                                 |
| 固定渲染与恢复（VCP-07）                                                                                      | 歌曲或自由提示词的已批准计划和已校验 VisualSpec                                   | **没有提示词**。作业冻结 VisualSpec、来源/编译指纹及精确的本地素材资源 ID；开始、恢复时复核快照与文件。                                                                                                                                                                   | 只进入固定 Remotion 队列；执行首尾帧接缝与 H.264/分辨率/帧率/时长检查，通过后归档 MP4、VisualSpec 和元数据。                                                                             | [workspace-store.ts](../src/main/workspace-store.ts)、[render-service.ts](../src/main/render-service.ts)                                                                                                           |
| 当前提示词使用情况如下。运行时 Schema、能力目录、已确认资料和用户输入会动态并入请求，完整构造逻辑见对应源码。 |

- 简谱识读由 [vision-provider.ts](../src/main/vision-provider.ts) 构造；仅用户确认后发送图片，解析结果保存为待复核草稿。
- 歌曲内容规划与自由提示词内容规划分别在 [content-planning.ts](../src/shared/content-planning.ts) 和 [vision-provider.ts](../src/main/vision-provider.ts) 构造；歌曲规划输出有证据来源的情绪判断和内容候选，自由提示词规划只根据提示词生成内容候选，两者都不输出 VisualSpec。
- 自由提示词“生成视频”在选择已配置模型时由 [vision-provider.ts](../src/main/vision-provider.ts) 构造 VisualSpec 请求；约束使用当前 registry 原语、固定循环规格，并禁止媒体素材、文字和可执行代码。未选模型时使用本机颜料飞溅模板。
- VCP-06 编译提示词由 [visual-content-plan.ts](../src/shared/visual-content-plan.ts) 按已批准内容、路线和就绪素材生成；发送前会单独展示服务与完整提示词。
- 图片生成提示词由 [image-provider.ts](../src/main/image-provider.ts) 生成；VCP 素材必须先经逐项确认，再保存到本地资源库并绑定。

自由提示词直接生成和内容计划编译是当前页面提供的两种路径。直接生成只创建参数化 VisualSpec 并走固定模板；内容计划路径需先完成内容、路线、素材和编译审阅。

## 核心数据对象与保存位置

```mermaid
erDiagram
  WORKSPACE ||--o{ SONG_TASK : contains
  SONG_TASK ||--o{ SCORE_ASSET : has
  SONG_TASK ||--o| AUDIO_ASSET : has
  SONG_TASK ||--o{ STYLE_OPTION : recommends
  SONG_TASK ||--o{ RENDER_JOB : owns
  STYLE_OPTION ||--o{ RENDER_JOB : rendered_as
  SONG_TASK ||--o| CONTENT_DRAFTS : stores
  CONTENT_DRAFTS ||--|{ VISUAL_CONTENT_PLAN : candidates
  VISUAL_CONTENT_PLAN ||--o| RENDER_PLAN : routes_and_compiles
  RENDER_PLAN ||--o{ RENDER_JOB : freezes
  WORKSPACE ||--o{ RESOURCE_ASSET : indexes
```

| 对象                                            | 用途                                                                                                                                          |
| ----------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `WorkspaceState`                                | 本地工作区状态，当前 `schemaVersion=1`，含任务、资源库、提示词视频作业和当前选中任务                                                          |
| `SongTask`                                      | 一首歌的独立任务，含简谱/音频引用、字段级歌曲资料、确认状态、audiomap、VCP-02 情绪证据与三个内容候选/提示词快照、已选 `RenderPlan` 和导出作业 |
| `SongField` / `SongProfile`                     | 曲名、歌词、BPM、拍号、调号/调性、谱面文字情绪、音符摘要；记录来源、置信度、用户修改和确认                                                    |
| `AudioMap`                                      | 音频来源、时长、BPM 与置信度、beats/downbeats、sections、energy curve、可选 spectrum curve、onsets 和 LLM 摘要                                |
| `SongVisualContentDrafts` / `VisualContentPlan` | 歌曲来源指纹、情绪证据/解释、三个内容候选、用户选择与批准状态，以及音乐顾问/视觉导演的模型和提示词版本快照                                    |
| `RenderPlan`                                    | 绑定所选内容计划和能力目录快照；记录逐元素路线、路线批准、素材准备/本地资源 ID、编译状态、VisualSpec 与编译来源快照                           |
| `EmotionProfile`                                | 歌曲情绪与段落的结构化描述；内容规划同时保存情绪判断的证据来源、来源值与解释                                                                  |
| `StyleOption`                                   | 歌曲视觉候选、validated visual spec 与可调整强度；渲染作业保存所用方案快照                                                                    |
| `RenderJob`                                     | 歌曲导出作业；冻结时长、VisualSpec、audiomap、批准计划 ID/编译指纹、精确素材资源 ID、状态、日志和输出路径                                     |
| `PromptVideoJob`                                | 自由提示词的渲染作业；可记录批准计划/编译指纹与精确资源 ID。自由提示词的内容草案及 `RenderPlan` 在 Renderer `localStorage` 按提示词保存       |
| `ResourceAsset`                                 | 图片/视频资源库索引；素材文件本地保存，可记录来源、asset key 和生成 prompt                                                                    |

歌曲任务的粗粒度状态仍根据输入、复核、方案和作业情况推导；VCP 内容批准、路线批准和编译就绪状态分别保存在 `VisualContentPlan` 与 `RenderPlan`，不能仅凭 `SongTask.status` 判断。单个渲染作业另有 `planning`、`queued`、`rendering`、`validating`、`completed`、`failed`、`cancelled` 状态。

工作区 JSON 位于 Electron `userData/workspace/workspace.json`，关联媒体保存在本地工作区目录。模型设置与 API Key 分开存储，API Key 使用 Electron `safeStorage` 加密。自由提示词草案保存在本机 Renderer `localStorage`；对应渲染作业和输出归档进入工作区/本地资源库。MP4 默认写入系统“视频/Loop Studio”目录，歌曲作业按歌曲名与唯一任务 ID 隔离；同目录保存 validated VisualSpec、可用 audiomap 和含编译来源指纹的 meta JSON。

## 开发与验证入口

项目要求 Node.js 22 或兼容的 npm 环境。

```powershell
npm install
npm run dev
npm run typecheck
npm run build
npm run verify:content-plan
npm run verify:render
```

- `npm run build` 构建 Electron 客户端，并生成固定 Remotion 模板 bundle。
- `npm run verify:content-plan` 验证 VCP 契约、证据来源/段落引用、静动态与循环要求、路线/素材阻断、候选差异、编译映射和版本快照。
- `npm run verify:render` 对默认、暖色几何和暗色网格规格执行真实渲染，检查非法规格回退、首尾帧连续性与 H.264 冒烟视频。
- 修改内容规划/编译契约后运行 `npm run verify:content-plan`；修改提示词或模板后运行 `npm run typecheck`，涉及渲染逻辑时再运行 `npm run verify:render`。
- Remotion 的发布授权属于产品发行前检查项，需根据实际运营主体与分发方式复核当前条款。

## 地图维护规则

新增或移除视觉原语时，同步更新 `src/video/lib/registry.ts` 对应能力、此地图能力表和应用内能力页。修改模型提示词时同步更新“AI 与本机处理阶段”；新增分析器字段、外发字段、渲染限制或产物时同步更新数据流及对应章节。状态与范围有冲突时，以可执行源码和有针对性的渲染验证为准，并把文档与实现的差异显式标注。

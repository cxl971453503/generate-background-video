# Loop Studio 项目地图

> 本文是源码导航和当前能力说明，不是产品路线图。状态以当前代码为准；需求文档中尚未落地的事项不会标成“已实现”。提示词由固定指令、源码动态生成的 Schema/能力清单和运行时歌曲数据共同组成，本文列出固定指令与动态输入，不复制每次请求的全部 JSON。

## 项目是什么

Loop Studio 是一个 Electron 桌面工作台：围绕每首歌创建独立任务，导入简谱、音频或手工填写资料，生成视觉方案，再由本机固定 Remotion 模板渲染无文字循环背景视频。模型负责识谱或结构化视觉规划；模型不生成、编译或执行 Remotion 代码。

当前项目采用 Electron、React、TypeScript、Zod 和 Remotion。主要产品目标与验收要求见 [PRD](./PRD.md)，模块设计见 [设计说明](./sdd/001-background-loop-video/design.md)，日常启动和检查命令见 [README](../README.md)。

当前代码对应 SDD-001 的实现基线；已确认的下一阶段是 [SDD-002：视频内容规划与渲染路线选择](./sdd/002-visual-content-planning/spec.md)，尚未实现。目标是先确认画面具体内容、静动态元素、素材和循环动效，再按元素选择技术实现，最后编译和渲染。

## 一眼看懂数据流

```mermaid
flowchart LR
  A[简谱图片] --> B[用户确认后可选：模型识谱]
  C[音频文件] --> D[Renderer 本机分析]
  E[手工填写] --> F[歌曲资料复核与整首确认]
  B --> F
  D --> G[audiomap]
  F --> H[外发范围确认]
  G --> H
  H --> I[模型生成 emotion_profile]
  I --> J[模型生成 3 组 visual_spec]
  J --> K[本地 Schema、引用、参数与循环校验]
  K -->|失败| L[一次修复或确定性默认回退]
  L --> M[用户选择方案]
  K --> M
  M --> N[RenderJob 冻结规格]
  N --> O[素材匹配/经确认生成图片]
  O --> P[固定 LoopBackground 模板]
  P --> Q[首尾帧与媒体规格校验]
  Q --> R[MP4 + JSON 元数据]
```

简谱图片只在用户确认对应文件后发送给识谱服务；歌曲文字与音频分析摘要用于风格推荐前会展示外发范围并等待确认。原始音频始终留在本机。仅有简谱时生成的是 `score-reference` 参考骨架，不是音频测量结果。

## 系统模块地图

```mermaid
flowchart TB
  UI[Renderer\nsrc/renderer] <-->|白名单 API| P[Preload\nsrc/preload]
  P <-->|IPC| M[Electron 主进程\nsrc/main]
  M --> W[本地工作区与媒体\nworkspace-store]
  M --> V[识谱/情绪/视觉模型\nvision-provider]
  M --> IMG[图片服务与资源解析\nimage-provider / asset-server]
  M --> JOB[渲染队列与导出\nrender-service]
  UI --> AUDIO[本机 Web Audio 分析\naudio-analysis]
  UI --> SH[共享领域模型与 Schema\nsrc/shared]
  M --> SH
  JOB --> BUNDLE[固定 Remotion bundle]
  BUNDLE --> ROOT[LoopBackground composition]
  ROOT --> PRIM[参数化原语\nsrc/video/primitives]
  PRIM --> REG[能力注册表与参数校验\nvideo/lib/registry]
```

| 位置 | 职责 | 推荐入口 |
| --- | --- | --- |
| `src/main` | IPC、工作区读写、输入校验、模型请求、资源处理、作业队列和 Remotion 导出 | [index.ts](../src/main/index.ts)、[workspace-store.ts](../src/main/workspace-store.ts)、[vision-provider.ts](../src/main/vision-provider.ts)、[render-service.ts](../src/main/render-service.ts) |
| `src/preload` | 通过 `contextBridge` 暴露 Renderer 所需的白名单 API，不直接暴露 `ipcRenderer` | [index.ts](../src/preload/index.ts) |
| `src/renderer` | 歌曲任务界面、用户复核、资源库、提示词生成、音频本机分析 | [App.tsx](../src/renderer/App.tsx)、[audio-analysis.ts](../src/renderer/audio-analysis.ts) |
| `src/shared` | 歌曲任务和作业数据类型、状态推导、Zod Schema、audiomap / visual spec 校验与默认值 | [domain.ts](../src/shared/domain.ts)、[visual-spec.ts](../src/shared/visual-spec.ts)、[prompt-spec.ts](../src/shared/prompt-spec.ts) |
| `src/video` | 单一 Remotion 合成、视觉原语、循环计算和模板能力注册表 | [Root.tsx](../src/video/Root.tsx)、[LoopBackground.tsx](../src/video/compositions/LoopBackground.tsx)、[registry.ts](../src/video/lib/registry.ts) |
| `scripts` | 固定模板 bundle 构建和真实渲染/循环校验 | [build-remotion-template.mjs](../scripts/build-remotion-template.mjs)、[verify-render.mjs](../scripts/verify-render.mjs) |

主窗口启用了 `contextIsolation`、`sandbox` 和 `nodeIntegration: false`。本地数据模型定义在 `src/shared/domain.ts`；唯一歌曲任务 ID 是关联图片、资料、风格和 RenderJob 的键，显示名称允许重复。

## 当前 Remotion 模板能力

这里的“已接入”指能力已进入项目模板注册表和固定渲染路径，不代表 Remotion 本身的所有功能。可配置值和更完整的能力展示在应用内 Remotion 能力页；机器可读约束以 [registry.ts](../src/video/lib/registry.ts) 为准。

| 注册原语 | 当前用途与主要可调项 | 允许的运动模式 |
| --- | --- | --- |
| `gradient_background` | 全屏底色渐变；颜色槽、角度、漂移量 | `static`、`sine`、`drift_loop` |
| `particle_field` | 确定性粒子；20–500 个、尺寸、速度、颜色 | `linear_loop`、`sine`、`vortex_loop`、`drift_loop` |
| `geometry_layer` | 圆、矩形、圆环、线、三角形、菱形、多边形、星形、拱门、十字；数量、尺寸、描边/填充 | `sine`、`pulse`、`static`、`drift_loop` |
| `path_layer` | 受字符集校验的 SVG 路径；重复数量、尺寸、描边/填充 | `sine`、`pulse`、`static`、`drift_loop` |
| `image_asset` | 本地资源库图片；位置、尺寸、裁切、圆角、轻微缩放 | `sine`、`static`、`drift_loop` |
| `video_asset` | 本地静音视频素材；位置、尺寸、裁切、圆角 | `static` |
| `grid_drift` | 可上下左右循环移动的网格；格距、方向、速度、线宽 | `linear_loop`、`drift_loop`、`static` |
| `noise_overlay` | 确定性 SVG 颗粒纹理；尺度、强度、颜色 | `static`、`drift_loop` |
| `light_streak` | 周期穿过画面的光带；数量、宽度、长度、角度、速度 | `linear_loop`、`sine`、`drift_loop` |
| `ripple_layer` | 同心圆扩散涟漪；组数、半径、速度、线宽 | `ripple_loop`、`pulse` |
| `paint_splash` | 颜料团块与飞滴的甩入/飞溅循环；4–12 色、笔触、飞点、速度、扩散和纹理 | `splash_loop`、`drift_loop`、`pulse` |
| `audio_visualizer` | 柱状、波形或环形音频响应；8–64 段、样式、布局、振幅、平滑、辉光 | `audio_reactive`、`pulse`、`linear_loop` |

全部模板运动模式：`sine`、`linear_loop`、`vortex_loop`、`pulse`、`static`、`drift_loop`、`ripple_loop`、`splash_loop`、`audio_reactive`。模式按原语限制，模型不能把某一模式任意用于所有元素。

**组合与导出约束**

- 一套固定 composition：`LoopBackground`；当前是单一循环背景，没有分镜时间线。
- 当前推荐与导出规格为 1920×1080、30 fps、H.264 MP4；时长为 5–60 秒整数秒，默认 20 秒。
- 每个 visual spec 最多 8 个图层、最多 3 个媒体图层、最多 500 个粒子、透明度总和最多 4；参数范围由 registry/Zod 校验。
- 动画使用局部帧、整数循环周期与 seeded random；不执行模型代码，也不依赖 CSS 动画时间轴或 `Math.random()`。
- 导出前对首尾帧做像素比较：平均 RGB 差小于 2/255，显著变化像素比例不超过 16%；失败时停止导出。
- 通过本地资源库读取图片和静音视频。缺少图片时，用户在导出确认中允许外发并且已配置图片服务，才会调用图片生成；缺少视频必须先导入资源库。

**能力状态分层**

| 状态 | 当前范围 |
| --- | --- |
| 已接入 | 上表 12 类原语、注册表参数校验、固定单场景 composition、音频响应原语、本地图片/视频素材层、循环检查和 MP4 导出 |
| 可配置 | OpenAI-compatible 视觉/识谱模型；图片生成服务可配置多组 OpenAI 或 Cloudflare，按优先级和最大尝试次数切换 |
| 尚未接入 | 多镜头/转场编排，额外模糊/辉光/调色效果包，Three.js、Lottie、Rive 等 3D/动画资产运行时 |
| 产品禁用 | 背景画面里的文字、歌词、曲名、字幕、Logo、水印和 UI；模型不能输出或执行 Remotion/React/HTML/CSS 源码 |

## AI 与本机处理阶段

提示词请求使用 OpenAI-compatible Chat Completions 接口。当前代码把提示内容放在 `user` 消息中；不是由模型自由决定执行计划，而是由固定指令、Schema、能力清单和受校验的运行时数据限定输出。下面给出**当前固定提示词的主要文本**；`{...}` 表示源码运行时插入的值。

| 阶段 | 触发和输入 | 固定提示词/约束 | 输出、校验与失败处理 | 源码入口 |
| --- | --- | --- | --- | --- |
| 简谱图片识读 | 用户逐次确认文件、端点和模型后；发送当前歌曲唯一简谱图片 | “识读这张简谱图片。不要猜测图片中没有依据的信息。仅返回一个 JSON 对象，不要 Markdown。每个字段格式为 `{value, confidence}`……字段为 songTitle、lyrics、tempoBpm、timeSignature、keySignature、mood、notesSummary。未识别字段的 value 设为 null、confidence 设为 unknown。” | 解析 JSON 与字段 Schema；保存为待校对草稿，不自动确认字段。请求失败保留本地图片，可重试或手工填写。 | [vision-provider.ts](../src/main/vision-provider.ts) `generateProfileFromScore` / `recognizeSongTask` |
| 音频本机分析 | 用户导入音频后，在 Renderer 用 Web Audio 解码和本地分析；不调用模型 | **没有提示词**。分析器本机提取节拍/BPM 估计、downbeat、段落、能量曲线、起音与 16 段频谱摘要。 | 结果标为 `source=audio`；这是确定性基础分析，不等于专业转录，不做和弦/调性或乐器识别。仅简谱时另建 `score-reference` 低置信骨架。 | [audio-analysis.ts](../src/renderer/audio-analysis.ts)、[visual-spec.ts](../src/shared/visual-spec.ts) |
| 情绪画像 `emotion_profile` | 用户确认歌曲资料及本次外发范围后；输入非空歌曲字段和 `audiomap.summary_for_llm + sections` | “你是音乐情绪分析器。只输出 emotion_profile JSON，不要 Markdown、代码或解释。”并注入 `{emotionProfileSchema}`；“若为简谱参考，不得把参考节奏、能量或段落描述成真实音频测量。不得推断未提供的录音音色或实际演唱表现。不得发明时间点；sections 只能引用下面 audiomap.sections 中已有 section id 和边界。信息不足时降低 confidence 并填写 abstain_reason。” | Schema、段落引用校验；格式或引用错误可修复一次。画像置信度低于 0.35 或修复失败时使用默认画像并标记原因。 | [vision-provider.ts](../src/main/vision-provider.ts) `recommendSongStyles` |
| 歌曲风格推荐 `visual_spec × 3` | 接在情绪画像之后；输入歌曲资料、情绪画像、audiomap 摘要、渲染规格、少样本、动态 `capability_catalog` | “你是音乐背景视频视觉规格生成器。只输出 JSON，不要 Markdown、解释或 Remotion/React 代码。”必须使用能力清单；每个方案 1–8 个元素、媒体最多 3 个；画面无文字；composition 为 `LoopBackground`；符合渲染规格和循环要求；段落只引用已有 section。音频来源可选择 audio-reactive 并使用已有分析数据，不臆造录音细节；需要具体场景时可声明图片/视频素材计划。 | 返回恰好 3 个有差异的 recommendations 和各自 visual spec。结构错误可重试一次；参数或引用错误可发一次修复请求；仍失败、规格低置信或非法时使用已验证默认规格并保存回退原因。 | [vision-provider.ts](../src/main/vision-provider.ts) `recommendSongStyles`；能力目录来自 [registry.ts](../src/video/lib/registry.ts) |
| 自由提示词转规格 | 独立提示词视频入口；要求 1–1200 字符、5–60 秒；可选调用配置模型 | 模型路径：“你是 Remotion 参数化视频模板的视觉规划器。只返回 JSON，不返回代码、Markdown 或说明。”并注入 Schema、能力清单和固定渲染参数。禁止媒体素材、URL、文字和代码，必须是确定性的单一循环背景。颜料提示优先使用 `paint_splash`。 | 模型返回一份 visual spec，经历 Schema 与 registry 校验后再渲染；格式失败重试一次，参数错误可再请求一次修复。非模型本地路径只有提示词命中颜料类关键词才会启用；模板再依据关键词映射颜料或音频可视化层。 | [vision-provider.ts](../src/main/vision-provider.ts) `createVisualSpecFromPrompt`；[prompt-spec.ts](../src/shared/prompt-spec.ts) |
| 素材图片生成 | 推荐规格声明 `planned_assets`，资源库没有匹配图片，且用户在导出确认中允许调用外部图片服务 | 图片服务接收规划器给出的该素材 `prompt`，并追加：“请使用 16:9 横向构图，适合作为音乐背景视频素材；只生成无文字、无字母、无数字、无 Logo 或水印的画面。” | 按用户配置的服务顺序请求；图片保存进本地资源库并记录素材键。视频素材不由此流程生成，必须由用户导入。 | [image-provider.ts](../src/main/image-provider.ts) `materializeVisualAssets` / `requestGeneratedImage` |

歌曲风格提示词中的动态内容包含完整 Zod JSON Schema、能力目录参数 Schema、示例 visual spec 和歌曲输入，因此在不同项目状态下会变化。要检查某次调用的固定文本与动态字段，请从上表入口追踪实际构造；Schema 和参数边界应以 `src/shared` 与 `src/video/lib/registry.ts` 为准。

### 主要提示词固定文本

以下保留当前源码里发送给模型的固定指令；`{...}` 是运行时插入项，例如 Zod 生成的 JSON Schema、能力目录、歌曲资料和校验错误。单次请求的完整内容还包含这些动态 JSON。

**简谱识读**

```text
识读这张简谱图片。不要猜测图片中没有依据的信息。仅返回一个 JSON 对象，不要 Markdown。每个字段格式为 {"value": string|number|null, "confidence": "high"|"medium"|"low"|"unknown"}。字段必须为 songTitle（曲名）、lyrics（可见歌词）、tempoBpm（明确标记的 BPM 数值）、timeSignature（拍号）、keySignature（调号或调性）、mood（只能依据谱面文字标记，不能主观猜测）、notesSummary（可辨识音符、节奏、段落结构的简要说明）。未识别字段的 value 设为 null、confidence 设为 unknown。
```

**情绪画像**

```text
你是音乐情绪分析器。只输出 emotion_profile JSON，不要 Markdown、代码或解释。
必须符合此 JSON Schema：{emotionProfileSchema}
audiomap.source={audio|score-reference} 表示{本机音频分析摘要|简谱参考骨架}；若为简谱参考，不得把参考节奏、能量或段落描述成真实音频测量。不得推断未提供的录音音色或实际演唱表现。
不得发明时间点；sections 只能引用下面 audiomap.sections 中已有 section id 和边界。信息不足时降低 confidence 并填写 abstain_reason。
audiomap：{summary_for_llm, sections}
歌曲资料：{已确认的非空歌曲字段}
```

**歌曲视觉方案**

```text
你是音乐背景视频视觉规格生成器。只输出 JSON，不要 Markdown、解释或 Remotion/React 代码。
每个 visual_spec 必须符合此 JSON Schema：{visualSpecSchema}
必须从 capability_catalog 选择元素和运动模式；每个方案 1–8 个元素，媒体元素最多 3 个。背景画面绝不绘制文字、字母、数字、曲名、歌词、字幕、Logo、水印、UI；歌曲文字仅供理解语义。composition_id 必须为 LoopBackground；duration_seconds、fps 和 resolution 必须符合渲染选项；loop.loop_frames 优先使用推荐循环秒数 × fps，时长不足时使用可被 fps 整除的整数帧。seamless_required 时只用 loop-safe pattern。段落覆盖只能使用 audiomap.sections 中已有 id。
当 audiomap.source=audio 且歌曲需要直接表现节奏时，可使用 audio_visualizer，并选择 audio_reactive；它会读取本机分析得到的能量曲线、16 段频谱、BPM 与起音，不能臆造未提供的录音细节。audio_visualizer 除颜色外还要合理选择 visual_style（satin、capsule、line、dots；glass 仅为旧方案兼容）、layout（center、bottom、mirror）、glow、amplitude 和 smoothing。质感优先靠色调层次：根据背景亮度提升信号色对比，用连贯的多段渐变、柔和且克制的环境辉光来表现频谱；避免颗粒噪声、白色高光描边、黑色假阴影、金属/玻璃拟物、过亮霓虹和过密频谱。音频可视化默认不要叠加 noise_overlay，只有用户明确要求胶片颗粒时才添加。
当歌曲语义需要具体场景、人物、建筑或自然景观时，优先使用 image_asset 或 video_asset；每个媒体元素的 params.asset_key 必须在 planned_assets 中声明，planned_assets 必须填写 kind、具体无文字画面的 prompt、description 和至少一个 search_terms。已有资源会按 asset_key 或 search_terms 复用；缺失 image 会在渲染前调用用户配置的图片生成服务，缺失 video 必须由用户先导入资源库。不要为了抽象效果强行生成媒体素材。
渲染选项：{1920x1080, 30fps, 当前时长, seamless_required}
emotion_profile：{情绪画像 JSON}
audiomap：{摘要与段落 JSON}
capability_catalog：{registry 自动导出的元素、模式、参数 Schema 和限制}
少样本 visual_spec 示例：{内置示例规格}
输出 recommendations 数组，恰好 3 项；每项字段 name、description、palette、intensity、concept（visualStyle、visualElements、motionDescription、loopPlan、rationale）、visual_spec。三个方案必须有清晰的视觉差异，并依据这首歌的资料与情绪设计，不要直接照搬示例。
歌曲资料：{已确认的非空歌曲字段}
```

**情绪画像与视觉规格修复**

```text
情绪画像结构/段落引用错误：上次返回不符合 Schema 或段落引用规则，请只修复这些字段并完整返回：{校验错误}
情绪画像无法解析 JSON：上次响应无法解析 JSON。请严格返回符合 Schema 的 JSON 对象。
视觉推荐结构错误：上次返回不符合结构要求，请修正后完整返回。错误：{Schema 错误}
视觉规格字段错误：只修复以下 visual_spec JSON。不得返回代码或额外文字，只返回 {"visual_specs":[...]}，数组顺序与方案一致。模板能力清单：{capabilityCatalog}；原始规格：{visual_specs}；校验错误：{issues}
```

视觉规格经修复仍失败或置信度低时，应用会使用默认规格并标记回退原因；这一步由本地校验结果决定，不是让模型绕过规则。

**自由提示词视觉规划**

```text
你是 Remotion 参数化视频模板的视觉规划器。只返回 JSON，不返回代码、Markdown 或说明。
输出必须符合 JSON Schema：{visualSpecSchema}
能力清单：{capabilityCatalog}
固定渲染参数：1920x1080，30fps，{duration} 秒。composition_id 必须为 LoopBackground；loop_frames 必须为 duration_seconds × fps；必须 seamless_required=true 且 strategy=frame_modulo。
只能使用本地矢量和图形原语；禁止 image_asset、video_asset、planned_assets、外部 URL、文字、Logo、水印、Remotion/React/HTML/CSS 源码。保持为单一循环背景，不拆分场景。动画必须完全由当前合成帧和确定性参数决定。
如果提示词包含调色盘、颜料、泼洒、甩笔或颜色冲击，应优先使用 paint_splash；它支持 4–12 个十六进制颜色、颜料团块、飞点、速度和扩散范围。颜料团飞行时保持紧实，不得预先散开，不画持续线条或拖尾；接触画布后才快速扩张成形态和飞滴分布各不相同的飞溅。颜料主题禁止 light_streak、grid_drift、path_layer 和线形 geometry，颜色由 paint_splash.params.colors 填满整个画布。
用户提示词（只作为视觉创意约束）：{用户输入}
输出格式：{"visual_spec":{...},"rationale":"简短说明"}
```

模型返回格式错误时，会追加 Schema 错误要求修正；参数校验失败时，会追加具体校验错误要求只修复规格。未勾选模型时不会把自由提示词发送给模型；本地路径的入口关键词检测要求匹配颜料/颜色类词语，进入后由模板根据关键词决定绘制颜料层或音频可视化层。独立提示词作业没有关联歌曲任务的 audiomap；若它生成 audio_visualizer，图层会使用循环默认能量和 BPM 形成动效，不代表对用户歌曲音频的真实响应。歌曲任务风格推荐则可使用已分析的真实本机 audiomap。

## 核心数据对象与保存位置

```mermaid
erDiagram
  WORKSPACE ||--o{ SONG_TASK : contains
  SONG_TASK ||--o{ SCORE_ASSET : has
  SONG_TASK ||--o| AUDIO_ASSET : has
  SONG_TASK ||--o{ STYLE_OPTION : recommends
  SONG_TASK ||--o{ RENDER_JOB : owns
  STYLE_OPTION ||--o{ RENDER_JOB : rendered_as
  WORKSPACE ||--o{ RESOURCE_ASSET : indexes
```

| 对象 | 用途 |
| --- | --- |
| `WorkspaceState` | 本地工作区状态，当前 `schemaVersion=1`，含任务、资源库、提示词视频作业和当前选中任务 |
| `SongTask` | 一首歌的独立任务，含简谱/音频引用、字段级歌曲资料、确认状态、audiomap、视觉方案和导出作业 |
| `SongField` / `SongProfile` | 曲名、歌词、BPM、拍号、调号/调性、谱面文字情绪、音符摘要；记录来源、置信度、用户修改和确认 |
| `AudioMap` | 音频来源、时长、BPM 与置信度、beats/downbeats、sections、energy curve、可选 spectrum curve、onsets 和 LLM 摘要 |
| `EmotionProfile` | 模型对歌曲情绪与段落的结构化描述；被风格和作业快照引用 |
| `StyleOption` | 一个候选方向及 validated visual spec；绑定歌曲任务，可标记过期或回退 |
| `RenderJob` | 单个导出作业；冻结时长、视觉规格、情绪画像、audiomap、素材外发授权、状态、日志和输出路径 |
| `ResourceAsset` | 图片/视频资源库索引；素材文件本地保存，可记录来源、asset key 和生成 prompt |

任务状态会根据输入、复核、风格和作业情况推导：`created` → `images-added` → `recognizing` → `review-required` → `profile-confirmed` → `styles-ready` → `rendering` → `completed`；失败作业可重试，异常情况标为 `failed`。单个渲染作业另有 `planning`、`queued`、`rendering`、`validating`、`completed`、`failed`、`cancelled` 状态。

工作区 JSON 位于 Electron `userData/workspace/workspace.json`，关联媒体保存在本地工作区目录。模型设置与 API Key 分开存储，API Key 使用 Electron `safeStorage` 加密。MP4 默认写入系统“视频/Loop Studio”目录，歌曲作业按歌曲名与唯一任务 ID 隔离；同目录保存 emotion profile、validated visual spec、可用 audiomap 和 meta JSON。

## 开发与验证入口

项目要求 Node.js 22 或兼容的 npm 环境。

```powershell
npm install
npm run dev
npm run typecheck
npm run build
npm run verify:render
```

- `npm run build` 构建 Electron 客户端，并生成固定 Remotion 模板 bundle。
- `npm run verify:render` 对默认、暖色几何和暗色网格规格执行真实渲染，检查非法规格回退、首尾帧连续性与 H.264 冒烟视频。
- 修改提示词或模板后优先运行 `npm run typecheck`；涉及渲染逻辑时再运行 `npm run verify:render`。
- Remotion 的发布授权属于产品发行前检查项，需根据实际运营主体与分发方式复核当前条款。

## 地图维护规则

新增或移除视觉原语时，同步更新 `src/video/lib/registry.ts` 对应能力、此地图能力表和应用内能力页。修改模型提示词时同步更新“AI 与本机处理阶段”；新增分析器字段、外发字段、渲染限制或产物时同步更新数据流及对应章节。状态与范围有冲突时，以可执行源码和有针对性的渲染验证为准，并把文档与实现的差异显式标注。

# 产品规格：歌曲背景循环视频生成器

| 字段 | 内容                                           |
| ---- | ---------------------------------------------- |
| 编号 | SDD-001                                        |
| 基线 | 工作台流程重构方案 v1.0 与 Remotion 模板库规格 |
| 状态 | 当前实施基线                                   |

## 用户故事

- 为歌曲创建独立任务，导入简谱或音频并恢复本地任务资料。
- 识读歌曲资料并由用户校对确认；原始音频只留在本机。
- 确认外发后生成结构化情绪画像和三组受能力清单约束的视觉规格。
- 选择视觉方案后，由本地参数化 Remotion 模板生成可循环、无文字视频。

## 输入与音乐骨架

简谱图片和音频至少提供一种。音频支持 MP3、WAV、M4A、FLAC、OGG，单文件最大 50 MB；当前音频分析仅在本地浏览器执行，原始音频不会发送给模型。当前分析器提取 BPM 估计、起音、能量曲线、16 段归一化频谱和循环建议；结果明确标记来源，不视为专业音频转录。仅简谱时构造 `source=score-reference` 的参考骨架并降低置信度，不把参考能量或频谱描述成实测值。

`audiomap` 保存 `source`、时长、BPM/置信度、beats、downbeats、sections、energy_curve、可选的 `spectrum_curve`、onsets 与 `summary_for_llm`。当 visual spec 使用 `audio_visualizer` 时，Remotion 读取这些本机分析数据绘制 bars、waveform 或 radial 响应，并可通过 `visual_style`、`layout`、`glow`、`amplitude` 和 `smoothing` 调整观感，沿用现有首尾帧循环检查。材质层通过与背景协调的亮度渐变和克制的环境色雾建立层次；默认不叠加颗粒、白色描边、假阴影或拟物材质。修改简谱或音频后使相关骨架和风格过期。

## 情绪画像与视觉规格

模型先返回 `emotion_profile`：歌曲摘要、valence、arousal、主次情绪、energy arc、段落意图、歌词主题和置信度。`sections` 必须引用 audiomap 中已有 section id；Schema 失败最多修复一次，仍失败或低置信时使用默认画像并标记回退。

随后模型读取情绪画像、音乐骨架、渲染参数、少样本和 registry 自动导出的 `capability_catalog`，生成恰好三种视觉方案。下游只接受 JSON `visual_spec`，从不接受 Remotion/React/TSX 源码。颜色、类型、运动模式、元素数量、参数 Schema、section 引用和资源限制都由本地确定性校验。修复一次仍失败时使用默认结构规格并保留回退原因。

模板原语包括 `gradient_background`、`particle_field`、`geometry_layer`、`grid_drift`、`noise_overlay`、`light_streak`、`ripple_layer`。模型推荐中的文字字段只供用户阅读，绝不绘制成画面内容。

## Remotion 渲染

固定 composition ID 为 `LoopBackground`。Renderer 以 `inputProps={spec, audiomapSummary}` 调用本地模板 bundle；每个 job 保存 validated visual spec、情绪画像、audiomap、时长、回退原因和日志。LLM 不生成、编译或执行渲染代码。

视频规格默认 1920×1080、30fps、20 秒；时长为 5–60 秒整数秒，帧率支持 24/25/30/60。所有动画由 `localFrame=frame % loopFrames` 决定；随机布局使用 seeded random，禁止 `Math.random()`、CSS animation 和 transition。导出前渲染首尾帧并要求 MAE < 2/255。成功输出 H.264 MP4 和 `.emotion_profile.json`、`.visual_spec.json`、`.audiomap.json`（若有）、`.meta.json`。

## 状态与恢复

SongTask 和 RenderJob 数据继续保存在 schemaVersion 1 的本地工作区。模型请求、渲染和取消状态保留在任务内；程序退出后恢复排队任务。历史任务缺少 `audioAsset`、`audiomap`、`visualSpec` 等可选字段时读取为空，不执行旧格式迁移。

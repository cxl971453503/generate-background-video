# 正式产品模块设计

## 模块与数据流

- `src/main`：Electron IPC、任务仓储、图片/音频导入、模型请求、作业队列和 Remotion 渲染。
- `src/preload`：仅暴露白名单 IPC API。
- `src/renderer`：歌曲任务、资料确认、音频导入、本地解码分析、视觉方案和渲染结果。
- `src/shared`：领域类型、Zod Schema、audiomap 和 visual spec 校验/默认回退。
- `src/video`：固定 Remotion composition、原语组件、loop 工具、seeded random、颜色函数和 registry。

流程：

```text
简谱 / 音频 → 本地 audiomap → 用户确认歌曲资料 → LLM emotion_profile
→ LLM visual_spec × 3 → 本地校验 / 修复 / 回退 → 用户选择
→ 固定 Remotion 模板库 → 首尾帧验收 → MP4 + emotion/spec/audiomap/meta
```

## 主进程

音频和简谱存于用户工作区，简谱图片仅在明确外发确认后发送。音频分析发生在 Renderer 的本地 Web Audio API；仅在后续用户确认模型外发范围时发送 audiomap 摘要，不传原始音频。推荐请求固定模型端点、profile fingerprint 和 audiomap 快照，资料改变时丢弃响应。

LLM Provider 只返回结构化 JSON。模型能力提示从 `src/video/lib/registry.ts` 自动导出；Schema、section 引用、loop pattern、粒子数、opacity 总量及组件参数在本地校验。情绪/视觉结构失败最多再请求一次修复，最终保存默认回退及原因。

## 模板库

`LoopBackground` 按元素类型分派七个参数化原语。动画使用局部循环帧；位置、周期、渐变、涟漪和种子在接缝处闭合。画面无文字、外部资源、CSS 时间轴或非确定性随机。元素参数 Schema 与能力 Catalog 统一在 registry，避免提示词和渲染器能力漂移。

## Renderer 与存储

构建时固定模板 bundle 写入 `out/remotion-template`；开发时从 `src/video/entry.tsx` 实时 bundle。不同 RenderJob 共享已验证模板代码，差异只来自冻结的 `visualSpec` 和 audiomap summary props。打包 bundle 不包含按作业生成的源文件。

本地 workspace schemaVersion 保持 1；新增音频、audiomap、emotion profile 和 visual spec 字段为可选，当前 JSON 可直接保存结构化数据。每个 MP4 同目录保存 emotion profile、validated spec、audiomap（如有）和包含 fallback 状态的 metadata。文件输出仍按歌曲任务 ID 隔离。

## 已知范围

当前音频分析是确定性基础分析器，不做和弦/调性或乐器识别，也不改变视频画面中的真实歌曲播放。更高级的本地音乐分析可替换 audiomap extractor，但保持同一数据契约。

# MVP 验收

## 输入与任务隔离

1. 任务可导入一张受支持简谱图片，也可导入一个不超过 50 MB 的 MP3/WAV/M4A/FLAC/OGG 音频。
2. 原始音频保存在本机；音频替换或删除后，旧 audiomap 和风格候选失效。
3. 两首及同名歌曲任务的数据、audiomap、视觉规格、作业和媒体路径互不影响。
4. 仅简谱输入使用 `score-reference` 来源；音频输入使用本地分析结果。参考骨架不能被描述成真实音频测量。

## 模型与视觉规格

5. 简谱图片和歌曲文字资料发送前显示 endpoint、模型和字段范围并等待用户确认。
6. audiomap 摘要只在确认后发送，原始音频永不发送。
7. 情绪画像 Schema 与 section 引用通过校验；失败只重试一次，最后可读默认回退原因。
8. 三个候选的 visual spec 只使用 registry 注册的元素、运动和参数；非法参数不得进入 Remotion。
9. 画面任何区域不得显示文本、数字、曲名、歌词、Logo、水印或 UI。
10. 参数修复失败或低置信度规格可使用默认规格，UI 明确显示回退状态。

## 渲染与循环

11. Renderer 使用固定 `LoopBackground` composition 和参数 props；LLM 输出不能成为 JavaScript/TSX 源码、bundle 或执行入口。
12. 时长支持 5–60 秒整数秒，默认 20 秒；fps 支持 24/25/30/60。
13. 所有原语使用确定性逐帧计算和 seeded random，不使用 `Math.random()`、CSS animation 或 transition。
14. 默认方案、暖色几何、暗色网格均通过真实 Remotion bundle 渲染；首尾帧 MAE < 2/255。
15. MP4 编码为 H.264，且 codec、时长、分辨率和帧率与 visual spec 一致。
16. 成功任务生成 MP4、validated visual spec、可用 audiomap 和含 fallback 标记的 meta JSON。
17. 含本地音频的视觉方案可以选择 `audio_visualizer`；柱状、波形和环形模式使用能量/频谱/BPM 数据响应，并通过首尾帧循环检查。
17. `npm run typecheck`、`npm run build`、`npm run verify:render` 和 `git diff --check` 通过。

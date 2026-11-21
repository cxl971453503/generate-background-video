# 当前决策

| ID | 决策 | 状态 | 备注 |
| --- | --- | --- | --- |
| D-01 | Electron + React + TypeScript 客户端 | 已选 | 直接建设正式项目 |
| D-02 | Remotion 本地导出 MP4 | 已选 | 播放控制不属于产品功能 |
| D-03 | 歌曲任务是结果归属单位 | 已选 | 一个会话包含多首歌；所有子对象带 songTaskId |
| D-04 | 简谱图片识读逐字段校对 | 已选 | 模型可配置；不确定信息保留未知 |
| D-05 | 每首歌有多个风格和独立生成结果 | 已选 | 单项及批量生成 |
| D-06 | Vision Provider 默认协议 | 已实现 | OpenAI-compatible API；端点可配置，图片外发逐次确认 |
| D-07 | 本地持久化 | 已选 | 版本化 Workspace JSON；图片与视频为本地媒体文件 |
| D-08 | 首版输出规格 | 已实现 | 1920×1080、30fps、H.264；接口保留配置能力 |
| D-09 | Remotion 渲染运行时 | 已选 | 优先复用已安装的 Chrome/Edge；无浏览器时按 Remotion 流程准备 Headless Shell |
| D-10 | Remotion 授权 | 发布前检查 | 按产品运营主体与分发方式核对当前 license 条款 |
| D-11 | electron-vite 依赖外置配置 | 已选 | 使用 `main.build.externalizeDeps` 和 `preload.build.externalizeDeps`，不调用弃用插件函数 |
| D-12 | TypeScript 路径解析 | 已选 | 采用相对导入；不配置已弃用的 `baseUrl` 或当前未用到的 `paths` |
| D-14 | 自定义导出时长 | 已实现 | 批量导出支持 5–60 秒整数秒，默认 20 秒；时长保存到歌曲任务和每个 RenderJob |
| D-15 | 每任务一张简谱 | 已选 | 一个歌曲任务只处理一首歌并保存一张简谱；可替换/删除，变更会让资料和风格重新进入审核 |
| D-16 | 歌曲任务身份 | 已选 | 任务 ID 是唯一身份；任务名称只用于显示，允许重复 |
| D-17 | LLM 与 Remotion 边界 | 已实现 | LLM 只生成 emotion profile 和 visual spec JSON；Remotion 仅运行固定参数化模板库 |
| D-18 | 音频骨架 | 已实现 | 原始音频本地保存和分析；模型只在外发确认后接收 audiomap 摘要；仅简谱时用低置信参考骨架 |


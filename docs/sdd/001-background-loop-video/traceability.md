# PRD 到实现追踪

| PRD | SDD | 模块 | 验收 |
| --- | --- | --- | --- |
| FR-01 任务列表、唯一 ID 与窄窗口布局 | S-01 | M-01 | 多任务隔离与恢复 |
| FR-02 简谱图片导入与管理 | S-02 | M-02 | 图片校验和任务隔离 |
| FR-03 识谱、校对与确认 | S-03 | M-03 | 外发确认和资料审核 |
| FR-04 audiomap、本地音频分析 | S-04 | M-03 | 来源标记、仅本地处理原始音频 |
| FR-05 emotion profile / visual spec | S-05 | M-04 | Schema、注册表和回退 |
| FR-06 Remotion 模板库渲染 | S-06 | M-05/M-06 | 无代码执行、无文字、循环帧和媒体规格 |
| FR-07 本地持久化与媒体产物 | S-07 | M-01/M-06 | workspace、spec、audiomap、meta 恢复 |
| 隐私和运行安全 | Constitution | M-02/M-03/M-06 | 密钥保护、白名单 IPC、用户确认 |

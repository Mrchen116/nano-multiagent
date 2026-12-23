# 桌面 Excel 本地预览设计审查

## Round 1

- reviewer target: /root/design，bugfix-1127-local-excel @ f515855e3
- review_mode: full
- mode_reason: 首轮独立审查
- started_at: 2026-12-23T17:13:02+09:00
- completed_at: 2026-12-23T17:13:25+09:00
- duration: 0:00:23
- Verdict: Issues Found (1 CRITICAL / 1 WARNING)

### Coverage 与证据

- incident 复现与生产路径一致。artifact-panel.tsx:844 挂载 ArtifactContentView，artifact-content-view.tsx:859–884 本地候选遗漏 excel，后续已有二进制限额与 ExcelArtifactView。desktop-download.tsx:126、desktop-api.ts:316、desktop-http.ts:566、system_actions.rs:590 的类型或限额缺项均有设计覆盖。
- 复用宿主受保护的同句柄读取和页面解析器分工合理。无需路径接口、重复解析、迁移或模型上下文变更。413 走 16 MiB 提示，其他不可用回源，保留分区与权限。desktop-client.md:464–465 已覆盖本地优先与隔离，no spec delta 成立，同样行为的其他二进制读取实现不受限制。
- M1 单组无并行冲突。两桌面共享路径，其他端豁免合理。恢复既定交互，无原型决策。本轮只评设计，未运行客户端。

### Issues

- R1-C1 CRITICAL — design.md「本次审查安排」「Runbook for Reviewer」及 M1。卡片、面板、宿主回执与受保护正文跨组件，现有审查仅安排 React 测试和宿主检查，Windows 联验未纳入独立裁决，无法排除真实客户端未接通。补选 product-journey-review，安排审查者独立观察受审版本隔离桌面产物从原聊天下载、正文异常时重开显示真实单元格且正文零请求、副本失效恢复在线的证据。可用一个共享桌面平台完成并保留交接方 Windows 联验分工。
- R1-W1 WARNING — design.md「关键旅程录屏不另录」。正文故障时从错误变为可读表格属于可见缺陷修复。按关键旅程录屏规则安排同一步骤修前与修后短对照，请求记录另证来源。

### 历史问题闭环

首轮无历史问题。

### Author Resolutions
- R1-C1 accepted，审查安排、Runbook 及 M1 补入真实桌面二进制与页面旅程。
- R1-W1 accepted，补入同入口前后录屏与正文请求记录。

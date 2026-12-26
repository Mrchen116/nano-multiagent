# Delta Spec: im/agent-work

Target: `docs/specs/im/agent-work.md`

## MODIFIED Requirements

### Requirement: 系统维护保留独立可回溯轨迹

系统维护不进入模型管理目录时，仍在既有轨迹发起位置保留用途、父会话、范围、状态和真实会话入口；访问遵守既有 Work 权限。

#### Scenario: 维护效果不佳后回溯
- **GIVEN** 维护执行已完成、取消或失败，运行资源已经释放
- **WHEN** 用户在重启后打开该次轨迹
- **THEN** 可按需查看实际输入、模型与工具记录、输出和结束事实。历史 fork 的继承上下文保留；独立 Dreaming 展示显式输入，不伪造继承历史。
- **AND** 查看不恢复执行，不需要先遍历全部维护历史或使用 list_agents 找到它。

#### Scenario: Dreaming 部分完成与普通成功
- **WHEN** 用户查看 Dreaming 结果
- **THEN** 宿主回执区分本批交流处理、任务复盘生成/更新与已整合、实际保存、入口同步、版本记录、剩余材料及失败原因；模型正常结束或复盘生成不被当作全部记忆更新完成；预算省略不冒充原始历史全部已读。
- **AND** 普通成功仅更新已有工作记录，不发送聊天通知或新增用户待办。

#### Scenario: 从 Work 辨认 Dreaming 阶段
- **WHEN** 用户在 Web IM（及共享 WebView 的 Desktop）的设置页工作记录、聊天右侧栏只读工作流或执行轨迹里查看任意主引擎（DSH、Codex、Claude Code、Antigravity 或本地自定义 ACP）Global/PA 助手的 Dreaming 记录
- **THEN** Work（含设置页与聊天右侧栏）中提取执行显示「Dreaming · 提取任务摘要」，整合执行显示「Dreaming · 整合长期记忆」，DSH 与外部 CLI 均幂等内联投影工具调用、结果、推理/正文、失败与校验修复反馈（含 DSH `dreaming-git-status` 修复反馈），并在全部页可靠落盘后才封口结果回执与 `turn_end`；原生轨迹仅在 `native_trajectory_supported === true`（DSH）时显示「查看 Dreaming 轨迹」入口，外部 CLI 与未知态不显示死链按钮。两个执行均失败时也能区分，DSH 维护会话仍不进入 `session.work.children`、普通子执行目录、前台主会话列表或下一轮 Dreaming 输入。
- **AND** 当 Global/PA 助手的 Dreaming 在启动模型或子进程前即遭遇真实阻断或失败（例如源流存在未整理积压却因损坏无法推进、PA 来源权限刷新失败、外部引擎未登录/限流或自定义 ACP 未配置）时，系统仍在该助手既有的 Work Dreaming 记录列表中生成一条状态为 `failed`（若已有页落盘则为 `partial`）、`model_request_state: "none"` 且回执摘要清晰写明失败/阻断原因的记录；对尚未创建底层 DSH 会话文件的预启动失败条目，原生轨迹入口按既有「尚无可查看执行」温和降级，不报错。
- **AND** Web 工作记录（含设置页与聊天右侧栏）在维护条目查看已报告的模型、工具数和 token；没有模型调用与没有指标来源时分别如实呈现。普通的无新增量或低信息量攒批延后不产生误报失败记录；任何 Dreaming 失败均不向聊天发送告警提醒，也不在 Work 页面固定位置新增持久化失败横幅或独立状态面板。

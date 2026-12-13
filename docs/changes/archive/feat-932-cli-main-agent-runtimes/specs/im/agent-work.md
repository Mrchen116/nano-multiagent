# im/agent-work.md (delta for feat-932)

## MODIFIED Requirements

### Requirement: Work 提供工作记录与原生轨迹两种查看方式

此双视图要求适用于 Web 与 [Desktop 客户端](../../../../specs/im/desktop-client.md)（iPhone 提供原生 Crewden 工作记录与派工查阅，遵循原生 [iOS 客户端](../../../../specs/im/ios-client.md)契约）。`agent_work_sessions` 对 `global_main` 主会话同样记录 `runtime` 与热切换退场标记（`retired`）：对于使用本机外部 CLI 作为主运行引擎（`codex` / `claude` / `antigravity`）的会话，工作记录视图保持完整可读与持久回看，而 Web `trajectory/prepare` 与 Desktop 本地直读 `trajectory/authorize` 均返回结构化 `409 trajectory_unsupported_for_runtime` 响应并在界面呈现友好不可用说明（不报错、不白屏，也不伪造 DSH 轨迹）；跨主运行引擎热切换（同时支持 PA 与普通 Global Agent）完整保留历史会话记录及旧 DSH 会话的原生轨迹资格。

#### Scenario: 查看当前主执行或关联执行的原生轨迹
- **GIVEN** 全局 Agent 的 Work 已有主执行或关联执行（且对应执行会话属于 DSH 原生执行）
- **WHEN** 具备该 Agent Work 查看资格的用户（管理者本人，或在该全局普通 Agent 处于「团队公开」时的有效团队成员，或处于「项目级」时当前与其共享未解散私密群的有效团队成员）在 Work 内切换到原生轨迹，或从工作记录打开对应的轨迹及轨迹内工作区附件
- **THEN** 在原页面直接看到当前执行的原生轨迹及明确归属，可以检查已有记录的输入、输出、时间和已报告统计（无论该全局普通 Agent 创建于公司空间还是个人空间）
- **AND** 切回工作记录保留原有查看位置；切换执行不会混入迟到的其他执行内容；若该全局 Agent 处于「私有」、属于无共同私密群的「项目级」或属于 PA，非获权查看者请求准备/读取原生轨迹或轨迹附件均被拒绝，且当档位收紧或查看者退出最后一个共同私密群导致失权时，已打开的实时原生轨迹连接立即关闭。

#### Scenario: 保留官方轨迹检查能力
- **WHEN** 用户使用原生轨迹
- **THEN** 可以使用时长切换、轮次／调用折叠、工具栏嵌套子调用批量折叠／展开与点击已折叠摘要独立展开和搜索，以及输入／模型／工具时间概览与记录选择联动；搜索或定位命中被折叠的子调用时自动展开对应项。
- **AND** 系统提示词、用户、上下文注入、助手（含仅工具调用）、工具／嵌套调用和压缩按原生事实显示；相应检查器保留原文／来源、当时的提示词与工具目录、参数／结果／Schema、请求选项／用量／计时。
- **AND** 等待响应、流式输出与请求重试期间如实显示进行中计时及最近一次尝试错误；失败的工具调用在列表、详情与复制内容中保留工具返回的错误原文；历史缺失不借当前配置补造，桌面和窄屏均能检查完整内容。

#### Scenario: 对照查看存活会话实时工具原始结果与冷态降级提示
- **WHEN** 有权限的用户在原生轨迹中检查存活会话刚产生的工具调用结果
- **THEN** 检查器在只读边界内同时展示剥离未授权内联图片字节后的工具原始结构化结果与模型可见渲染结果。
- **WHEN** 用户检查冷态历史会话或已离开内存保留窗口的工具调用结果
- **THEN** 完整展示持久化的渲染结果，并明确说明原始结果仅对实时工具调用可用，不报错、不白屏，也不为此激活冷会话。

#### Scenario: 尚无可查看执行
- **WHEN** 用户进入尚未产生执行的 Agent 原生轨迹
- **THEN** 显示无可查看执行，不因此新建或启动 Agent。

#### Scenario: 外部 CLI 主 Agent 完整展示工作记录、在双入口返回结构化 409 原生轨迹不可用说明并跨引擎热切换保留历史会话
- **GIVEN** 一个当前使用外部 CLI 主运行引擎的全局 Agent 或 PA（含曾从 DSH 热切换至外部 CLI、或从外部 CLI 热切换至 DSH 的普通 Global Agent 与 PA）已产生主执行、派发的一级 Worker 或独立 Dreaming 记录
- **WHEN** 具备查看权限的用户在 Web 或 Desktop 打开该 Agent 的 Work 视图、查看某次工作记录、切换至原生轨迹页签，或 Desktop 发起本机原生轨迹授权（`trajectory/authorize`）
- **THEN** 工作记录视图完整展示每轮唤醒、模型文本、Nano 产品工具与外部 CLI 工具活动摘要、派工关联（点击可进入对应一级 Worker 的工作记录）及独立 Dreaming 回执，刷新页面或节点重启后记录不丢失
- **AND** 当目标会话的 `runtime` 属于外部 CLI 时，IM 服务端在 `trajectory/prepare` 与 Desktop `trajectory/authorize` 两处入口均返回结构化 `409 { code: "trajectory_unsupported_for_runtime", runtime, message }`（而非误导性 404/500），Web 与 Desktop 原生轨迹页签清晰呈现友好不可用空态与「返回工作记录」按钮
- **AND** 当普通 Global Agent 或 PA 经历 `DSH ↔ CLI` 热切换时，旧主会话平滑标记为 `retired`（不触发 `409 main_session_conflict`）并保留原 `runtime` 标记；切换前后的全部历史工作记录完整保留可回看，且此前 DSH 时期产生的历史 `retired` 会话仍可继续查看原生轨迹

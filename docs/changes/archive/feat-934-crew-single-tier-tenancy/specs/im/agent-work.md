# IM - Agent Work Delta Specification

> Unit: `feat-934-crew-single-tier-tenancy`
> Target: `docs/specs/im/agent-work.md`

## MODIFIED Requirements

### Requirement: 聊天沟通与全局工作轨迹分开呈现

#### Scenario: Agent 向聊天报告进展或结果
- **WHEN** 主 Agent 选择向某个群聊或单聊发送进展、问题或结果
- **THEN** 消息出现在它明确选择的聊天中
- **AND** 不附带与该聊天无关的整段全局执行轨迹

#### Scenario: 查看员工整体工作
- **WHEN** 全局 Agent 的管理者本人，或（当该全局普通 Agent 处于「团队公开」且其管理者为有效团队成员时）其他有效团队成员，或（当该全局普通 Agent 处于「项目级」且其管理者为有效团队成员时）当前与该 Agent 共享至少一个未解散私密群的有效团队成员进入该全局 Agent 的工作视图（完整权限边界见 [统一权限矩阵](../../../../../specs/im/auth-tenancy.md#requirement-agent-与个人助手按统一权限矩阵控制发现会话轨迹与披露审核)）
- **THEN** 可以查看主 Agent 跨聊天的连续工作轨迹，辨认其读取、执行及委派过程
- **AND** 若该全局 Agent 处于「私有」（`owner_only`）、处于「项目级」但查看者不在任何共同未解散私密群中、或属于个人助手（PA），非管理者访问其 Work 相关接口返回 404 且不接收其实时 `agent.work.updated` 事件。

#### Scenario: 深入查看 subagent 工作
- **GIVEN** 主 Agent 已委派 subagent 且查看者具备该主 Agent 的 Work 查看资格
- **WHEN** 用户查看这次委派对应的执行过程
- **THEN** 可以查看 subagent 的工作轨迹及当前结果，并辨认其与主 Agent 委派的关联，不要求是 Agent 管理者

#### Scenario: Work 内容完整可见，原聊天仍按会话范围访问
- **GIVEN** 主执行和子执行记录包含查看者未参与的聊天内容
- **WHEN** 有该 Agent Work 查看资格的用户查看 Work，或从中点击来源聊天及受保护附件
- **THEN** Work 的已有内容不按来源聊天过滤或遮盖；打开原聊天和受保护附件仍按[当前会话读取资格](../../../../../specs/im/auth-tenancy.md#requirement-数据面按登录身份聊天成员与资源管理归属确定访问)单独判定，Work 可见不额外授予来源访问权。

#### Scenario: 非管理者持续查看工作进度
- **GIVEN** 有效团队成员打开有权访问的「团队公开」或同项目「项目级」全局普通 Agent Work
- **WHEN** Agent 产生新的过程记录，或用户刷新、恢复可见页
- **THEN** 可继续看到更新后的完整记录；节点离线及尚未知的执行状态可辨认。

### Requirement: Work 提供工作记录与原生轨迹两种查看方式

此双视图要求适用于 Web 与 [Desktop 客户端](../../../../../specs/im/desktop-client.md)（iPhone 提供原生 Crewden 工作记录与派工查阅，遵循原生 [iOS 客户端](../../../../../specs/im/ios-client.md)契约）。`agent_work_sessions` 对 `global_main` 主会话同样记录 `runtime` 与热切换退场标记（`retired`）：对于使用本机外部 CLI 作为主运行引擎（`codex` / `claude` / `antigravity`）的会话，工作记录视图保持完整可读与持久回看，而 Web `trajectory/prepare` 与 Desktop 本地直读 `trajectory/authorize` 均返回结构化 `409 trajectory_unsupported_for_runtime` 响应并在界面呈现友好不可用说明（不报错、不白屏，也不伪造 DSH 轨迹）；跨主运行引擎热切换（同时支持 PA 与普通 Global Agent）完整保留历史会话记录及旧 DSH 会话的原生轨迹资格。

#### Scenario: 查看当前主执行或关联执行的原生轨迹
- **GIVEN** 全局 Agent 的 Work 已有主执行或关联执行（且对应执行会话属于 DSH 原生执行）
- **WHEN** 具备该 Agent Work 查看资格的用户（管理者本人，或在该全局普通 Agent 处于「团队公开」时的有效团队成员，或处于「项目级」时当前与其共享未解散私密群的有效团队成员）在 Work 内切换到原生轨迹，或从工作记录打开对应的轨迹及轨迹内工作区附件
- **THEN** 在原页面直接看到当前执行的原生轨迹及明确归属，可以检查已有记录的输入、输出、时间和已报告统计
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

### Requirement: 原生轨迹是既有 Work 权限下的只读检查

#### Scenario: 非管理者查看共享工作
- **GIVEN** 查看者是有权查看该 Agent Work 的有效团队成员但不是其管理者
- **WHEN** 查看该全局 Agent 的原生轨迹
- **THEN** 可以查看其真实主／关联执行；不会取得发送指令、审批、取消或配置权限。
- **AND** 原聊天和受保护附件仍按统一会话读取资格处理，不因原生记录中存在附件副本而绕过。

#### Scenario: 当前查看者失去访问资格
- **WHEN** 查看者退出登录、切换账号或被停用
- **THEN** 已打开的轨迹停止更新并清除该账号的显示内容，后续轨迹和附件读取被拒绝。

#### Scenario: 检查执行读取的工作区图片
- **GIVEN** 原生执行使用读图工具成功读取了所属工作区内的图片，且该图片确实被所选执行引用
- **WHEN** 有效 Work 查看者在原生记录中预览该图片
- **THEN** 可以查看图片；这类工作区来源不要求不存在的原聊天成员关系。
- **AND** 仅存在路径文本或来源无法证明时，不返回图片字节。

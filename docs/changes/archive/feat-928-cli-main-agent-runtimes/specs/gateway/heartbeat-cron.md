# gateway/heartbeat-cron.md (delta for feat-928)

## MODIFIED Requirements

### Requirement: 自动任务执行保留配置任务与实时人工同意的区别

#### Scenario: Cron 到期运行的来源
- **WHEN** 已保存的定时任务到期触发执行
- **THEN** 主模型与 Auto 看到真实定时来源和任务说明；与真人同轮到达时各段来源分开，不因共用主会话成为实时人类输入。

#### Scenario: Heartbeat与后台通知
- **WHEN** 周期唤醒、任务完成或失败信息进入会话
- **THEN** 它们不能充当待确认问题的回答；需要人工决定时按既有交互/无人值守分流处理。

#### Scenario: 调度操作与任务内动作分别审核
- **WHEN** Agent创建或更新定时安排，随后执行任务内工具
- **THEN** 审批可取得实际调度参数和指令；任务内动作单独走共享Auto，定时安排本身不授权任意副作用。

#### Scenario: 全局Heartbeat与普通全局运行区分交互
- **WHEN** Heartbeat复用global主会话，且审批无有效结论或达到拒绝阈值
- **THEN** 仍按原无人值守fallback处理：显式allow可执行，默认或显式deny不执行，结果区分配置决定和模型判断。
- **AND** 主会话的人工交互选择不覆盖本次自动来源；普通global wake和global child将未获准原因反馈主Agent，不能仅按session归属混用两类交互。

#### Scenario: 外部 CLI 主 Agent 未登录或订阅限流时暂停周期 Heartbeat 与主动规划唤醒直至恢复
- **GIVEN** 一个外部 CLI 主 Agent 启用了 Heartbeat 或主动规划，且底层外部 CLI 处于 `cli_auth_required` 或 `cli_rate_limited` 运行异常态
- **WHEN** 下一个 Heartbeat 或主动规划周期到期
- **THEN** 宿主自动暂停对该 Agent 的周期性 Heartbeat 与主动规划唤醒，避免在无有效凭据或限流窗口内循环刷错与浪费重试，同时保持原配置开关不变
- **AND** 当检测到 CLI 登录恢复、限流解除、用户重试成功或该 Agent 热切换至其他可用主运行引擎使健康态回归正常时，Heartbeat 与主动规划按原周期自动恢复运行（错过周期不补跑）

### Requirement: Cron SHALL 保护生效安排并兑现单工具操作

#### Scenario: Task 或 active 安排阻止关闭 Cron
- **GIVEN** Task Feature 开启，或该 Agent 存在 `active` 定时安排
- **WHEN** 用户关闭 Cron
- **THEN** 关闭被拒并说明需要先处理的依赖或安排，业务状态不被修改
- **AND** 到期但尚未完成的 `active` 一次性安排仍受保护，`paused` 与 `ended` 非激活记录不阻碍关闭

#### Scenario: Feature 关闭时单独创建提醒
- **GIVEN** Cron Feature 关闭且仅 schedule_create 工具被单独启用
- **WHEN** Agent 合法创建提醒并到达触发时间，包含重启恢复后
- **THEN** 该安排实际执行，Feature 保持关闭，不附带提供其他未选工具或 Cron 额外指导；原身份、来源与审批规则保留

#### Scenario: Heartbeat 与 Cron 独立关闭
- **GIVEN** Heartbeat 没有已接受或未确认的工作，Cron 也无开启 Feature 依赖、active 安排或相关在途调用
- **WHEN** 用户分别关闭这两项 Feature
- **THEN** 可分别关闭并按共享依赖规则调整关联工具，保留历史；HEARTBEAT 文件内容和未来 tick 不构成关闭阻碍

#### Scenario: 零 DSH 权威宿主 Cron 在零 API 节点、存量 DSH 升级与跨主运行引擎热切换后持续生效
- **GIVEN** 一个运行在零 LLM API 节点上的外部 CLI 主 Agent、一个升级后保留既有 DSH 定时存储文件的存量 DSH Agent，或一个刚完成 `CLI ↔ CLI` / `DSH ↔ CLI` 主运行引擎热切换的 Agent，名下存在有效的 `active` 一次性或周期定时安排（覆盖全部 7 种调度规则与 IANA TZID/DST）
- **WHEN** 节点启动完成存量定时自动幂等导入、在无 DSH 进程状态下运行至触发时间，或该 Agent 在热切换后到达下一个触发时间
- **THEN** 节点托管的零 DSH 唯一权威 `HostScheduler` 自动幂等导入既有 DSH 存储记录（保留原 DSH 文件不删以保回退），在不依赖 DSH 子进程的前提下按时触发该安排，并按 `agentId` 动态解析切换后的当前活跃主运行分区与最新根 `sessionId` 投递定时唤醒
- **AND** 既有定时安排 ID、触发规则、30 天投递历史、暂停状态、逻辑时钟测试能力与单次/周期错过恢复语义在跨主引擎热切换前后保持完全一致，原 DSH Agent 定时行为零退化

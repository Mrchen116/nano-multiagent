# feat-858: 事件源与外部查询工具边界及分批送达指导

## Relations

- Related: feat-828

## 原始需求

> 结合刚才聊的 `nano-event-source-development/SKILL.md` 和 `EventInboxStore` / `events` 工具，我想把「`events`（事件源）与 MCP / Skill / CLI 外部工具的关系」以及 **`silent_inbox` 的清晰使用边界** 补进 Skill 和提示词指导里，避免后续出现“双真源”和工具重叠感。
>
> 核心原则定成这两条清晰边界：
>
> 1. **已有完善查询能力（MCP / Skill / CLI）的状态型外部系统（如 Gmail、日历、飞书、GitHub 等）**
>    - 事件源的核心定位是「门铃」，主打 **源级忽略** vs **`immediate_wake`（真正值得主动介入的高优变化）**；
>    - **不要把全量非紧急内容冗余镜像进 `silent_inbox`**（因为原系统已有最新真态，用户在原 App 已读/归档/回复后，本地 `EventInboxStore` 里的静态快照会陈旧，还会让 Agent 纠结该查 `events` 还是查 MCP）；
>    - 仅当明确需要「对源级筛选出的一小撮增量做定时汇总（`silent_inbox + 专属 schedule`）」时才入箱，且在提示词/Skill 里明确：**事件正文只放轻量「摘要 + 外部 ID/链接指针」**，真正要深入判断、汇总确认或执行操作前，优先通过对应 MCP / Skill 回查原系统实时状态与关联上下文。
>
> 2. **纯推送 / 瞬时流式 / 无历史回查 API 或未配 MCP 的轻量事件源（如 Webhook、监控指标、价格/状态异动、30 行自定义本地脚本）**
>    - **`silent_inbox` 是刚需的本地缓冲区（留言机）**：这类瞬时事件过了就没有 MCP 可事后回查，用 `silent_inbox` 暂存，再按需通过 `events(list/read/ack)` 或专属 `schedule` 消费；高优异常走 `immediate_wake`（或脚本侧攒批聚合后发一条 `immediate_wake`）。
>
> 请你对照当前 `develop` 上这几个地方：
> 1. `packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md`（把这两条边界，以及前面提到的「什么时候选 `silent_inbox + schedule` vs 源侧聚合 `immediate_wake`」的实操指南一并补清楚）
> 2. `packages/dsh-integration/src/global-mode.ts` 里 `External event sources` 系统提示词与 `events` 工具描述（点明 `events` 是到达时刻的增量通知快照，涉及已有 MCP/Skill 的外部系统时，拿到事件线索要顺藤摸瓜查实时状态与全貌）
> 3. 顺便评估一下内置 Gmail 事件源默认把“其余所有收件箱邮件全走 `silent_inbox`”的策略，在用户已接 Gmail 工具/未接 Gmail 工具两种情况下有没有需要微调或说明的地方
>
> 先给我一份具体的改动方案和文案 diff 建议，确认后再改。

> 好的，方案一

> 走快修模式，改了验证完就能补文档提pr

## 澄清记录

- Q1: 分批送达是否需要引入新的平台投递级别，还是补齐常驻提示/工具说明与随包 Skill 引导？
  A: 不新增平台投递级别；先在常驻系统提示、工具说明及随包 Skill 里补齐「`silent_inbox + 专属 schedule`」与「源侧聚合 `immediate_wake`」的选型与实操指导，同时建立事件源与 MCP / Skill / CLI 外部工具的清晰职责边界。
- Q2: 针对内置 Gmail 事件源默认未命中唤醒规则的收件箱邮件全走 `silent_inbox`，本轮是按方案一仅补齐上下文/工具说明（保持未接 Gmail MCP 用户的默认开箱体验），还是同步走方案二新增 `non_wake_action` 配置项？
  A: 确认采用方案一（纯上下文、Skill、工具描述与唤醒文案对齐，不改动协议、存储或 UI），并走快速开发收尾流程验证后提 PR 至 `develop`。

## 用户场景

### 场景 1：Agent 处理外部事件时明确区分「到达快照」与「实时真态」

用户的 Global Agent 同时接入了外部事件源（如 Gmail、GitHub 或自定义监听）和对应的实时查询工具（MCP / Skill / CLI）。当一条外部事件唤醒 Agent，或 Agent 按用户要求读取未读事件摘要时，Agent 清楚 `events` 里保存的是「到达时刻的通知快照」而非原系统实时真态：遇到已有实时查询工具的系统，会顺着事件里的指针（如邮件/会话 ID、Issue/PR 链接）回查最新已读/回复/归档状态与完整上下文，避免把主人早已在原 App 处理过的事项当成待办重复汇报。

### 场景 2：为非本地脚本源（Gmail / Webhook）配置定期汇总

用户接入了 Gmail 或 Webhook 事件源，并希望每晚统一汇总一次常规静默事件。即使这次操作不需要编写本地脚本、不会加载 `nano-event-source-development` Skill，Agent 仍能从常驻指引与 `events` 工具说明中明确知道 `silent_inbox` 不会自动出现在心跳、主动复盘或无关定时任务中，从而主动创建专属的定期任务去拉取、必要时回查并确认（`ack`）事件。

### 场景 3：用户让 Agent 编写新的自定义本地监听脚本

用户向 Agent 提供某外部系统的 SDK 或本地 API 文档，要求编写并挂载本地监听插件。Agent 加载 `nano-event-source-development` Skill 后，先区分该系统是否已有实时查询工具：
- 已有实时查询工具的状态型系统：默认采用「门铃」定位（忽略 vs 及时唤醒，载荷只放轻量摘要和外部指针，不把全量常规流量镜像进静默收件箱）；
- 无历史回查 API 或未配查询工具的推送/流式源：把静默收件箱作为本地留言机缓冲常规变化；
- 需要分批/汇总时，按固定周期选「静默入箱 + 专属定时任务」，按突发窗口/防抖阈值选「脚本侧原子持久化聚合 + 单条及时唤醒」。

## 验收标准

### Requirement: 常驻提示、工具说明与及时唤醒文案明确区分外部事件快照与实时外部系统真态

Global 模式 Agent 根会话在不加载本地监听开发 Skill 的情况下，也能准确理解外部事件是到达时刻快照、理解静默事件与周期任务的正交关系，并在存在对应外部实时查询工具时按线索回查实时状态。

#### Scenario: Global 根会话获得清晰的门铃/缓冲边界与定期汇总指引
- **GIVEN** 目标 Agent 运行于 `global` 模式
- **WHEN** 根会话组装系统提示与固定工具定义
- **THEN** 常驻提示与 `events` 工具描述明确说明外部事件仅为到达时刻通知快照、非原系统实时真态；对已有实时查询工具的系统应以事件作门铃/指针并回查实时状态；对无回查工具的推送/瞬时源以事件箱作本地缓冲
- **AND** 明确说明 `silent_inbox` 不会自动注入心跳、主动复盘或无关定时任务，需要定期汇总时应创建专属定时任务拉取并确认（`ack`）

#### Scenario: 及时唤醒文案在临场提示回查实时状态
- **GIVEN** 目标 `global` 模式 Agent 收到 `immediate_wake` 外部事件
- **WHEN** 节点向根会话提交外部事件唤醒输入
- **THEN** 唤醒文本在保留不可信外部数据与审批/披露约束的同时，明确提示事件仅为到达时刻快照，若对应外部系统已有 MCP/Skill/CLI 查询工具应在深入判断或行动前按线索回查实时状态

#### Scenario: Gmail 提案配置说明同步元数据指针与过滤提示
- **WHEN** Agent 查阅 `propose_event_source` 的 Gmail 配置说明
- **THEN** 说明清晰指出 Gmail 事件仅发送轻量元数据指针（含 `gmail_message_id`、`thread_id`、`snippet`）、未命中唤醒规则的收件箱邮件默认入 `silent_inbox`，并提示可按需过滤高噪分类标签及在已配 Gmail 查询工具时回查正文与实时状态

### Requirement: 随包监听开发 Skill 提供两类外部系统边界与两种分批模式的实操指引

`nano-event-source-development` Skill 为编写本地监听插件的 Agent 提供明确的架构定位与分批实现规范。

#### Scenario: Skill 区分门铃与本地缓冲区并规范指针载荷
- **WHEN** Global Agent 加载 `nano-event-source-development` Skill
- **THEN** Skill 清晰区分「已有 MCP/Skill/CLI 的状态型系统（门铃定位、避免冗余镜像、指针载荷）」与「无回查 API/未配查询工具的推送或流式源（`silent_inbox` 本地缓冲定位）」

#### Scenario: Skill 提供定时批拉与源侧聚合的选型与防坑指引
- **WHEN** Global Agent 加载 `nano-event-source-development` Skill 处理分批/汇总需求
- **THEN** Skill 明确给出「`silent_inbox` + 专属 `schedule`（限定 `source_id`、0 未读静默结束、必要时回查实时态、完成后 `ack`）」与「源侧聚合 → 单条 `immediate_wake`（原子持久化窗口状态、确定性窗口事件 ID、遵守 64 KiB 行上限）」的适用场景与实现约束

## 范围与非目标

- 在范围：
  - 更新 `nano-event-source-development` 随包内置 Skill；
  - 更新 `global` 模式常驻系统提示、`events` 与 `propose_event_source`（Gmail 描述）工具说明，以及 `immediate_wake` 唤醒提示文案；
  - 补充对出站模型上下文与及时唤醒文本的自动化回归测试。
- 非目标：
  - 不新增平台第三级投递枚举（不引入平台级 `batched`/`digest` 调度器）；
  - 不修改 Gmail 驱动默认分类行为或 `gmailConfigSchema` 字段（`non_wake_action` 留作后续可选演进）；
  - 不改动 Web / Desktop / iOS 界面或 HTTP/WS 协议。

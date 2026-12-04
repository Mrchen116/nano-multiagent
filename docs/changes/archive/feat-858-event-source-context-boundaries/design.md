# feat-858: As-built Design

> 本文在实现完成后根据实际代码、diff 与已确认决定整理，描述最终落地设计（快速开发收尾）。

## 实现范围

- Base: `origin/develop` (`0a1274e16`)
- Head: 本分支 `unit/feat-858-event-source-context-boundaries` 最终提交（见 `review.md`）
- Commits: 1 个实现与文档收尾提交（先验证并独立审查，再归档交付）
- Included dirty files: 无外部无关 dirty 文件
- 受影响模块：
  - `packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md`
  - `packages/dsh-integration/src/global-mode.ts`
  - `packages/personal-assistant/src/global-agent.ts`
  - `packages/dsh-integration/tests/external-event-security.test.ts`
  - `packages/personal-assistant/tests/event-sources.test.ts`

## 最终结构

### 组件与职责

- **DSH Global 运行时装配层（`packages/dsh-integration/src/global-mode.ts`）**：
  - `nano-global-mode` 系统提示词的 `External event sources` 小节：向所有 `global` 根会话常驻声明「外部事件 = 到达时刻快照且不可信」，明确区分「已有 MCP/Skill/CLI 的状态型系统（门铃/指针 + 回查实时态）」与「无回查工具的推送/瞬时源（本地缓冲）」，并说明 `silent_inbox` 与 heartbeat、主动复盘及无关定时任务正交，定期汇总需自建专属定时任务（`schedule_create`）。
  - `events` 固定工具描述：在工具选择面同步 arrival-time snapshot、正交 `silent_inbox` 定时汇总与按指针回查实时态语义。
  - `propose_event_source` 工具 schema 的 `draft.gmail` 描述：说明内置 Gmail 驱动发送轻量元数据指针（`gmail_message_id`、`thread_id`、`snippet`）、未命中唤醒的收件箱邮件默认入 `silent_inbox`，提示按需扩展 `ignore_categories` 并在已配 Gmail MCP/Skill/CLI 时回查实时状态与正文。
- **Personal Assistant 唤醒装配层（`packages/personal-assistant/src/global-agent.ts`）**：
  - `GlobalAgent.wakeExternalEvents`：在 `immediate_wake` 的 `steer` 唤醒包装文案中补入一句“事件仅为到达时刻快照——若对应外部系统已有 MCP/Skill/CLI 查询工具，深入判断或行动前请按事件线索回查原系统实时状态”，在事件触发当下提醒模型不把到达快照误作最新真态。
- **随包内置监听开发 Skill（`packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md`）**：
  - 仅在 `global` 根会话默认可发现、编写/调试 `local_plugin` 时按需加载，承载两类系统定位（「门铃」vs「本地缓冲区」）、指针载荷规范，以及「`silent_inbox + 专属 schedule`」与「源侧聚合 → 单条 `immediate_wake`」的选型与防坑指引。

### 调用链与数据流

不新增或修改任何网络协议、RPC、数据库表或运行控制流，仅更新模型可见上下文消费链上的 4 个装配点：
1. Global 根会话初始化 → `global-mode.ts` 注入系统提示与 `events` / `propose_event_source` 工具定义 → 发往 LLM provider。
2. `immediate_wake` 事件到达 → `GlobalAgent.ingestExternalEvent` → `wakeExternalEvents` 组装唤醒文本 → `session.submit(mode: 'steer', source.channel: 'external_event')`。
3. 用户要求编写本地监听插件 → Agent 按需加载 `nano-event-source-development/SKILL.md` → 遵循两类系统边界与分批模式编写脚本并通过 `propose_event_source` 发起确认。

### 状态、数据与兼容性

- 零 schema / 存储 / Wire 协议变更；现有已挂载的 Gmail、Webhook、自定义本地监听插件与已持久化的 `EventInboxStore` 记录完全兼容。
- 既有的 `external_event` 不可信标记、fail-closed 审批与外部事件回合硬拒 `propose_event_source` 安全边界保持不变。
- 检查了 `packages/personal-assistant/assets/skills/nanoassistant-docs/`，当前未包含事件源条款，无需同步更新。

## 关键决策

| 决策 | 原因与约束 | 代码定位 |
|---|---|---|
| 常驻提示保持精炼，详细分批写法下沉到按需加载的 `SKILL.md` | 避免污染所有 `global` 根会话每轮 prompt token 预算，同时消除 Gmail/Webhook 不加载 `SKILL.md` 时的指引盲区 | `packages/dsh-integration/src/global-mode.ts`、`packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md` |
| 在 `wakeExternalEvents` 临场补一句实时态回查提示 | 唤醒回合远离系统提示顶部，在事件入口即时提醒最有效 | `packages/personal-assistant/src/global-agent.ts` |
| 本轮保留内置 Gmail 默认 `silent_inbox` 行为，仅补配置说明（不新增 `non_wake_action`） | 仓库目前暂无内置 Gmail MCP/Skill，未配 Gmail 工具的用户依赖 `silent_inbox` 元数据线索；`gmailConfigSchema` 为 `.strict()`，新增配置项需联动前后端与契约，留作后续独立演进 | `packages/dsh-integration/src/global-mode.ts`（`draft.gmail.description`） |

## 失败路径、风险与回滚

- **主要风险**：提示词措辞歧义导致模型在无 MCP 的纯推送源上误以为不能查 `events`，或在有 MCP 的系统上忽略 `ack`。已在系统提示与 `SKILL.md` 中对两类系统分列对照，并明示完成后调用 `events(action="ack")`。
- **回滚方式**：纯文案与测试改动，单个 commit 直接 `git revert` 即可无损回滚，无数据迁移影响。

## 与初始意图的差异

无；用户已确认方案一并选择快速开发收尾（`change-fast-close`）。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明/验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 本次仅调整 Node 侧 Agent 模型可见提示词、工具描述与随包 Skill，不涉及 `src/IM/frontend` 任何界面、状态或 HTTP/WS 协议 |
| `Desktop (macOS)` | `platform-exempt` | 不涉及桌面壳、WebView 界面或本地 IPC 变更 |
| `Desktop (Windows)` | `platform-exempt` | 不涉及 Windows 桌面壳、WebView 界面或本地 IPC 变更 |
| `iOS` | `platform-exempt` | 不涉及 `src/IM/ios` 原生界面、配置模型或推送协议变更 |
| `Node (macOS / Windows / Linux)` | `shared` | 改动集中在三系统共享的 `packages/dsh-integration` 与 `packages/personal-assistant` 运行时包，未修改 `apps/node/` 平台宿主或 CLI 代码；由 Node 三系统自动共享消费，通过受控 provider 出站上下文回归测试、PA 唤醒文本单测、全仓构建与类型检查验证 |

## 本次审查安排（按实际实现校正）

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 已有用户验收 / 证据定位与缺口 |
|---|---|---|---|
| 独立代码 + Context 联合审查 | ① diff 是否仅限确认范围、无安全边界回退、测试真实验证了受控 provider 出站输入；② 站在一轮 LLM 视角，常驻提示、`events`/`propose_event_source` 工具描述、唤醒文案与 `SKILL.md` 是否语义清晰、无内部术语泄露、无工具冲突、足以指导正确行动 | `change-code-review` + `agent-context-review`（独立 subagent，对照实际 diff 与受控 provider 测试输出） | 用户已在对话中逐项审查并确认具体文案 diff（方案一）；本轮补充受控 provider 出站请求与单测验证，记录于 `review.md`；不涉及新真实 LLM 多轮行为实验，按静态 + 受控出站输入边界如实声明 |

## 验证定位

- 用户验收：用户于本会话审阅完整改动方案与文案 diff，明确确认「好的，方案一」并要求走快修模式验证后补文档提 PR。
- 自动化测试：
  - `packages/dsh-integration/tests/external-event-security.test.ts`（含受控 `scripted-llm` 捕获真实出站 `options.messages` 中 `role === 'system'` 消息与 `options.tools` 断言）
  - `packages/personal-assistant/tests/event-sources.test.ts`（含 `GlobalAgent.ingestExternalEvent` / `wakeExternalEvents` 唤醒文本断言）
  - `packages/dsh-integration/tests/capabilities.test.ts`
  - `pnpm build`、`pnpm typecheck`、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`pytest tests/contract/test_runtime_dependency_contract.py`
- 运行证据：受控 provider 出站上下文与单测结果、独立审查记录详见 `review.md`。

## Canonical 文档影响

- Delta-spec：无（`no spec delta`）
- 归并目标：无
- 若无变更，原因：`docs/specs/gateway/event-sources.md` 已明确规定 `silent_inbox` 与 `schedule`/`heartbeat`/主动筹划正交解耦、按需拉取/专属定时任务/源侧聚合路径及 `nano-event-source-development` 默认向 `global` 可发现；本次改动不改变任何外部可观察 API、配置 schema 或运行时行为，属于对既有契约的模型可见指导精细化，无需修改 canonical spec。

# feat-858: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-858-event-source-context-boundaries/{spec.md,design.md}`
- 实际 `executed_base` / `validated_at`：`origin/develop` (`0a1274e16f99265892ab6228379cad73d40203dc`) + 分支 `unit/feat-858-event-source-context-boundaries` 全部改动（5 个源码/Skill/测试文件 + unit 归档文档）
- 最终 `effective_base` / `effective_through` 与保留依据：相对独立审查版本仅针对 2 条低严重度非阻塞 findings 对 `design.md` 两处定位笔误和 `SKILL.md` 内部术语/`schedule_create` 措辞做了纯文案微调，未改动任何 TS 逻辑或测试断言，补跑本地门禁确认全绿后保留原有独立审查结论。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 需求对齐、范围控制、安全边界与测试有效性 | `change-code-review`（独立只读 subagent `6546db74-5b00-4315-8606-346541760af6`，full diff） | pass | 核实全部 5 个改动文件严格限定于用户确认的方案一（无新投递枚举、无 schema/UI 变更、既有 fail-closed/不可信输入/外部事件回合禁 `propose_event_source` 边界未受影响）；文案引用的字段/参数/环境变量均与代码一致；独立复跑 `vitest` 14/14、`pnpm typecheck`、`./scripts/docs-check`、`check_platform_parity.py`、`test_runtime_dependency_contract.py` 15/15 全部通过。 |
| 模型可见 Context 质量（常驻提示、工具描述、唤醒包裹、动态加载 `SKILL.md`） | `agent-context-review`（独立只读 subagent `6546db74-5b00-4315-8606-346541760af6`，受控 provider 出站输入实证） | pass | 捕获并通读受控 `scripted-llm` 出站 `options.messages`（含 `system` prompt 与 `external_event` 唤醒消息）、`options.tools`（`events`、`propose_event_source`、`schedule_create`）及 `skill(name="nano-event-source-development")` 加载后的完整 `<skill_content>`；两类系统边界（门铃 vs 缓冲）与两种分批模式口径统一且无膨胀。限制：未运行真实线上 LLM 多轮端到端实验，模型在复杂多轮对话中的实际遵守率标为未实测。 |
| Canonical spec 校对（`no spec delta`） | `change-code-review`（独立只读 subagent） | pass | 对照 `docs/specs/gateway/event-sources.md`，`silent_inbox` 正交性、按需/专属定时/源侧聚合及 `nano-event-source-development` 默认发现契约已存在，无外部可观察 API/schema 变更，`no spec delta` 成立。 |
| 用户方案与文案验收 | 用户直接确认（本会话） | pass | 用户审阅完整方案与 diff 建议后明确确认「好的，方案一」并授权快速开发收尾提 PR。 |

## Findings 与关闭

- **R1-L1（low | CONFIRMED | RESOLVED）**：`design.md` 第 23 行误写 `nano-communication`（实际为 `packages/dsh-integration/src/global-mode.ts:117-172` 的 `nano-global-mode`），第 81 行误写捕获 `options.system`（实际为 `options.messages` 中的 `role === 'system'` 消息）。
  - **Resolution**：已按实况修正 `design.md` 两处定位描述。
- **R1-L2（low | CONFIRMED | RESOLVED）**：`packages/personal-assistant/assets/skills/nano-event-source-development/SKILL.md` 第 27 行出现内部 channel 名 `` `proactive_review` `` / `` `proactive_nightly` ``，且第 29–31 行用反引号泛称 `` `schedule` `` 而非真实工具名 `schedule_create`。
  - **Resolution**：已将内部 channel 名替换为自然语言（`heartbeat, proactive reviews/nightly runs, and unrelated scheduled jobs`），并将工具引用明确为 `schedule_create`（并注明定时任务关闭时的退路）。

**当前存活 Findings**：0 阻塞，0 非阻塞。

## 流程收口

- 重要目标和关键设计覆盖：门铃 vs 本地缓冲边界、指针载荷与实时态回查、`silent_inbox + schedule_create` vs 源侧聚合 `immediate_wake` 实操指引、以及 Gmail 元数据指针说明已全部覆盖并通过受控出站测试。
- 开放问题 / pending / inconclusive：真实线上 LLM 在复杂多轮中同时面对 MCP 与 `events` 的实际决策行为未做实测（属受控装配已验证、线上多轮未实测）；Gmail 增加 `non_wake_action` 纯门铃开关留作后续独立演进（方案二，用户已确认不在本轮范围）。
- 最终 delta 校对（适用时）：`no spec delta`，`docs/specs/gateway/event-sources.md` 无需改动。
- 版本变化后保留 / 补验的判断与依据：针对 R1-L1/R1-L2 仅修改 `design.md` 与 `SKILL.md` 文案后，重跑 `pnpm build`、`pnpm typecheck`、`./scripts/docs-check`、`check_change_unit_archived.py`、`check_platform_parity.py`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、事件源定向单测与架构契约测试，全部通过。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：独立审查产生的临时目录（`nano-ctx-inspect-*`、`nano-ctx-skill-*`）已当场清理；未启动常驻 E2E 服务进程；开发 worktree `.worktrees/feat-858-event-source-context-boundaries` 按 PR 合入前规则保留，待 PR 合入 `develop` 后清理。
- 交付范围与剩余事项：归档 `docs/changes/archive/feat-858-event-source-context-boundaries/`，推送分支 `unit/feat-858-event-source-context-boundaries` 并创建以 `develop` 为 base 的 PR。

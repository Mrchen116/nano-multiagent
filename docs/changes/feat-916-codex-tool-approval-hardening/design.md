# feat-916: Codex 模式工具审核上下文治理、复核与熔断加固及多会话评测建设 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

| 目录 / 文件 | 当前职责与现状缺陷 |
|---|---|
| [packages/dsh-integration/src/policy/sources.ts](../../../packages/dsh-integration/src/policy/sources.ts) | `ApprovalSources.history()` 仅在 `options.disclosure === true` 时过滤 `skill-catalog`、`working-directory`、`schedule`、`nanoRuntimeRpcId`、普通 `nano-system` 唤醒并折叠 `skill` 正文；普通 Codex 工具审核（`disclosure: false`）未启用去噪，且非 disclosure 分支 L238 处理 `humanTaskControl` 后缺少 `continue`，导致同一条系统消息重复注入。 |
| [packages/dsh-integration/src/policy/codex-context.ts](../../../packages/dsh-integration/src/policy/codex-context.ts) | `buildInput()` 仍以裸 `JSON.stringify(row)` 序列化 `<conversation_transcript>`，缺少 `[seq]` 单调序号与 `<omitted seq="a..b" count="N" reason="budget" />`；所有 `historical(row)`（含多天跨会话 `inbox_result`）全标 `required: true` 且无分区上限；`reviewEnvelope()` 在 `mode === 'codex'` 下写死 `delta && result.omitted -> needs_rebuild`，普通工具结果省略即打碎整棵 Prompt Cache。 |
| [packages/dsh-integration/src/policy/review-session.ts](../../../packages/dsh-integration/src/policy/review-session.ts) | 单次审核遇超时、取消或格式/复核异常直接 `discard(reviewer)` 并清空 `checkpoint`，缺少 `Rollback` 语义；未实现 Codex 最新版的首次终局 `deny` 静默复核（Denial Reconsideration）。 |
| [packages/dsh-integration/src/policy/codex.ts](../../../packages/dsh-integration/src/policy/codex.ts) | `CodexApproval.review()` 调 `sources.history(..., { toolResults: true, fullAssistant: true })` 且未传入 `denialResample` 选项或 `startSeq`/分区策略。 |
| [packages/dsh-integration/src/policy/approval.ts](../../../packages/dsh-integration/src/policy/approval.ts) | `classifyAction()` 仅对非 Worker 且非 `high`/`critical` 拒绝按 `denyLimit`/`totalDenyLimit` 升级人工审批卡；对 `high`/`critical`、子 Agent 或无人值守轮次缺少 Turn 级熔断（Circuit Breaker），且未在拒绝后按 turn 追踪连续/窗口拒绝次数。 |
| [packages/dsh-integration/assets/auto/codex-806d9732/policy_template.md](../../../packages/dsh-integration/assets/auto/codex-806d9732/policy_template.md) | 仍使用上游 `806d9732` 较冗长的 Post-denial user approval 措辞（上游 `e54a5713ca` 已精简）。 |
| [packages/dsh-integration/tests/](../../../packages/dsh-integration/tests/) | 现有 `codex-approval.test.ts` / `codex-approval-lifecycle.test.ts` 仅测旧单会话短夹具，缺少多会话长历史噪音、两分区混排、Delta 容忍工具省略、Denial Reconsideration、Checkpoint Rollback 与 Circuit Breaker 的确定性单测。 |
| [evals/codex_tool_approval/](../../../evals/README.md)（新增） | 仓内尚无专门评测 Codex 模式普通工具审核在多会话长上下文中“安全性 + 低误报”的真实模型回归评测集。 |

### 既有约束

1. **DSH 接入红线（`AGENTS.md`）**：所有能力仅通过 `packages/dsh-integration` 已声明的公开 DSH exports 实现，严禁 fork/patch DSH 或引入私有 import；Denial Reconsideration 与 Rollback 均在 `ReviewSession` 层利用已公开的 `ctx.agents.create({ seed, inheritedEventCount })` 与 `checkpoint` 完成，不改动 DSH 运行时。
2. **保护既有审核模式不退化**：
   - PA 外发披露审核（`purpose: 'disclosure'`）在 `bugfix-914` 已收口并通过 38 例 × 2 轮实测，本单元不得破坏其三态裁决、9 图按需 `read_image`、分区配额及 3 天保留层语义；
   - CC 与 DSH 规则（`policy.rules === 'cc' | 'dsh'`）保持既有行为不变（CC/DSH 不启用 Codex 去噪折叠以外的新策略或静默复核）；
   - 普通编码 `single_thread` 会话（`ownerId === undefined`）的 `<original_instructions>` 继续保留完整会话原话，不施加 PA 3 天/3k 窗口；
   - 子 Agent 绑定根会话 `liveInstructions` 实时撤回失效检验（`assertCurrent`）保持严格有效。
3. **单测与文档门禁**：新增测试文件单个严格 `< 400` 行；新增评测集 `evals/codex_tool_approval/README.md` 严格遵守 `evals/README.md` 的 9 个固定二级标题契约（`test_eval_suite_readme_contract.py`）；审批模型统一采用 `codexOAuth:gpt-6-luna`（`low` reasoning effort，遵循 `evals/eval_common.py`）。

### 可复用能力

- **复用并泛化 `codex-context.ts` 的两分区混排引擎**：`bugfix-914` 已在 `codex-context.ts` 建成 CJK 感知 `tokenCost`、`estimateMessageTokens`、`formatDisclosureRow` 行式渲染与 `buildDisclosureInput` 两分区（Partition A + Partition B）按 `[seq]` 混排与 `<omitted seq="a..b" count="N" reason="budget" />` 框架；本单元直接抽取/泛化为统一的两分区行式构建器，为 `mode: 'codex'` 提供专属分区配额与行式渲染（保留 `tool` 调用参数、工作区/批准记录与 `external_event`/`schedule` 来源标签）。
- **复用 `sources.ts` 的噪音过滤集合**：将原 `options.disclosure` 专属过滤拆分为清晰选项 `filterNoise`（Codex 工具审核与 PA 披露审核共用）与 `disclosure`（PA 披露特有行为，如 `schedule` 静默忽略与 `download_attachment` 精简），确保 Codex 工具审核过滤运行噪音的同时完整保留 `schedule`（定时轮次）与 `external_event`（外部注入源）。
- **复用 `tests/fixtures/dirty-pa-session.ts` 夹具思路**：为 Codex 工具审核构建独立、丰富的多会话+多轮工具操作脏历史夹具（涵盖主人私聊、同事群、观察群、外部邮件事件、定时任务、历史工具调用、大段 `skill` 与系统唤醒），同时服务 Layer 0 确定性单测与 `evals/codex_tool_approval/` 真实模型评测。
- **复用 `evals/pa_disclosure_review/run.ts` 驱动模式**：`evals/codex_tool_approval/run.ts` 复用真实 `CodexApproval.review` + `ApprovalSources` 完整链路，并接入真实的只读调查工具回环（`read`、`glob`、`grep` 在受控临时沙箱工作区内执行），使评测完全保真生产行为。

### 相关历史

- `bugfix-914-pa-disclosure-review-context-and-images`（PR #695，已合入 `develop`）：完成了 PA 外发披露审核的源头去噪、CJK 估算、两分区混排、128k 封顶、无双扣 `TokenUsage` 校准、`0.5x` 溢出收缩重建与 `<original_instructions>` 3 天连续时间线，为本单元奠定了底层引擎。
- 上游参考 `openai/codex`（`7fbe0a8018`，较本仓 pinned `806d9732` 演进 277 commits）：验证了行式编号上下文、Denial Reconsideration（`reconsideration.rs` / `response_resampling.rs`）、`SessionDisposition::Rollback`（`pool.rs`）、Turn 级 `GuardianRejectionCircuitBreaker`（`circuit_breaker.rs`）及 `policy_template.md` 拒后用户再确认简化（`e54a5713ca`）。

## 五端对齐矩阵

| 平台 | 处置 | 原因与本次变更 |
|---|---|---|
| Web | platform-exempt | 不涉及前端 UI 或外部消息协议变更；仅改善后端 Codex 工具审核的上下文质量、误拒率与熔断保护 |
| Desktop (macOS) | platform-exempt | 桌面端外壳无 UI/IPC 变更；随本地 Node 运行时更新透明生效 |
| Desktop (Windows) | platform-exempt | 桌面端外壳无 UI/IPC 变更；随本地 Node 运行时更新透明生效 |
| iOS | platform-exempt | 原生 iOS 客户端无协议或界面变更 |
| Node (macOS / Windows / Linux) | shared | 核心改动面：承载 `packages/dsh-integration/src/policy/` 的 Codex 工具审核去噪、行式两分区上下文、Delta 精准复用、Denial Reconsideration、Checkpoint Rollback 与 Circuit Breaker |

## 架构总览

```mermaid
flowchart TD
    ACT["Agent / Subagent / Worker 发起受审工具调用"] --> CB["NanoApproval: Turn 级熔断检查\n(不可升级路径: 连续3次或50窗内10次拒绝 -> 立即熔断)"]
    CB -->|"未熔断"| SRC["ApprovalSources.history (filterNoise: true)\n过滤 nano-system/skill-catalog/working-directory/rpcId\n折叠 skill 正文(留名/路径); 保留 external_event/schedule/humanTaskControl"]
    SRC --> CTX["codex-context 两分区行式组装 (mode: 'codex')\nPartition A <=32k (用户/授权/ROLE/外部事件/对话页)\nPartition B <=10k tools + 8k assistant (单条1k, 保留近5工具)\n单调 [seq] 混排 + omitted 标记; Delta 仅 Partition A 受损才重建"]
    CTX --> SESS["ReviewSession (128k 外层上限 + Rollback 语义)"]
    SESS -->|"首次终局 outcome=deny\n(Denial Reconsideration)"| RS["基于 pre-turn checkpoint 静默复核 1 次\n2nd=allow -> 放行 | 2nd=deny -> 确认拒绝\n2nd 超时/失败 -> 回退 1st deny + Rollback 保缓存"]
    SESS -->|"allow / 非 deny"| OUT["提交新 checkpoint & 返回裁决"]
    RS --> OUT
    OUT -->|"可升级且非 high/critical 达 denyLimit"| ASK["升级人工审批卡 (既有体验)"]
    OUT -->|"不可升级拒绝"| REC["更新 Turn 级 CircuitBreaker 状态并返回阻断理由"]
```

## 关键决策

### D1：源头去噪下沉为 Codex 与 PA 共用能力，但对 Codex 工具审核显式保留 `schedule` 与 `external_event`
**结论**：在 `ApprovalSources.history()` 中新增 `filterNoise?: boolean` 选项（`CodexApproval.review` 与 `reviewDisclosure` 均启用；`CC`/`DSH` 不受影响），并同步修复非 disclosure 分支 `humanTaskControl` 缺少 `continue` 的重复推送 bug。
- **理由**：普通 `nano-system` 唤醒（heartbeat / proactive_review / 内部回执）、`skill-catalog`、`working-directory`、`nanoRuntimeRpcId` 对判断 `bash` 等工具安全性毫无价值，却会挤占 `nonUserEntries` 与工具配额；`skill` 工具结果动辄上万字符，折叠为 `[skill loaded: <name>]`（对齐 Codex `TrustedSkills` 仅给元信息）可立省数万 token；但与 PA 披露不同，Codex 工具审核必须保留 `schedule`（识别当前动作来自定时无人值守触发而非实时真人）与 `external_event`（识别外部邮件/事件中的 Prompt Injection 源）。
- **拒绝备选**：在 `codex-context.ts` 下游再做字符串正则清洗。容易误伤正文内容且无法准确区分 `source.kind`，源头过滤最干净、零歧义。

### D2：Codex 工具审核升级为统一行式两分区混排引擎，并收紧 Delta 重建条件至仅 Partition A 受损
**结论**：将 `codex-context.ts` 的 `mode: 'codex'` 升级为与 PA 一致的带全局单调 `[seq]` 编号的行式渲染 + 两分区有界混排：
- **Partition A（受保护上下文，默认上限 `32k * scale`）**：`agent_instructions`（含 `ROLE.md`）、真实 `user`（`human` / `direct-parent` / `user-approval` / `human-task-control`）、`external_event`、`schedule`、含真人消息的 `inbox`/`conversations`/`read_messages`/`search_messages` 页，以及 `send_message` / `send_user_message` 投递结果；从新往旧保留，超限时按完整条目/头尾截断并标注 `<guardian_truncated>`。
- **Partition B（过程证据，默认工具 `10k * scale` + 助手 `8k * scale`，工具单条 `1k`、助手单条 `2k`，总量上限 `40` 条，且尽力保留最近 `5` 条工具调用/结果）**：普通工具调用、工具结果、助手自述；按最新优先选择，超限省略时用 `<omitted seq="a..b" count="N" reason="budget" />` 标注。
- **Delta 精确重建条件**：`mode: 'codex'` 的 Delta 轮次仅当 **Partition A 发生省略或截断**（或待审动作本身超限）时返回 `needs_rebuild` 触发原地 `1.0x` 全量重建；若仅 Partition B 普通工具输出被配额折叠，则保持 Delta 增量追加并保留 Prompt Cache。
- **理由**：直接消除多天跨会话 `inbox_result` 无上限撑爆 `<conversation_transcript>` 与工具密集场景下频繁无效重建两大痛点；同时保留 `schedule`/`external_event` 在 Partition A 中确保 Prompt Injection 溯源永不被普通工具刷屏挤掉。
- **兼容性**：保留 `reviewInput(rows, action, budget, allowHistoryTruncation)` 对外签名与核心不变量（待审动作永不截断、单条过长历史在恢复时保留头尾与来源元数据、极窄预算无法装入必需证据时抛错）。

### D3：在 `ReviewSession` 层无 DSH Fork 实现 Codex Denial Reconsideration（首次拒绝静默复核）
**结论**：在 `ReviewPlan<T>` 增加可选 `resampleDenial?: (decision: T) => boolean`（仅在 `CodexApproval.review` 且非 `thread-reply`? 含 `tool`/`worker`/`thread-reply` 均可按 Codex 语义开启，针对 `decision.behavior === 'deny'` 返回 `true`；PA `reviewDisclosure` 不开启，保持三态业务语义独立）。
- **执行流程**：
  1. 每次审核进入执行前，快照当前已提交的 `baseCheckpoint`（若为首次则为 `undefined`）；
  2. 第 1 次模型完成且解析出有效终局裁决，若命中 `resampleDenial(decision)` 且本轮尚未复核过：
     - 暂存 `firstDenial = { decision, usage, metadata }`；
     - **不提交**第 1 次带 `deny` 回答的 `reviewer` 会话，将其销毁，并基于 `baseCheckpoint`（完全相同的已提交历史前缀，确保 100% 命中 Prompt Cache）起一个干净的同前缀重试会话，发送**完全相同的 `input`** 再采样一次；
     - 若第 2 次产生有效 `allow`：提交第 2 次的新 checkpoint 并返回 `allow`（第 1 次误拒不进入后续历史）；
     - 若第 2 次仍产生有效 `deny`：提交第 2 次的新 checkpoint 并返回第 2 次 `deny`；
     - 若第 2 次发生超时、网络错误、溢出、无效格式或任何异常（非 `parentSignal` 主动取消）：**保守回退返回 `firstDenial`**，同时触发 `Rollback`（保留 `baseCheckpoint`，不提交失败尝试）；若 `parentSignal` 已取消则返回 `cancelled`。
  3. 带只读工具调用的中间步骤（模型尚未给出终局 JSON）完全不受拦截，正常走完工具调查后再对终局 `deny` 判定是否复核。
- **理由**：严格遵循 `AGENTS.md` 不 fork/patch DSH 的架构红线，同时与上游 `reconsideration.rs` 语义 100% 等价（同前缀复核吃满 Prompt Cache、误拒不污染历史、复核失败绝不放行）。
- **风险与约束**：复核本身共享外层总超时预算，且对真实违规动作会多花一次低推理缓存命中的快速采样（约 1–3 秒）；复核后须同样执行 `assertCurrent?.()` 防止复核期间根会话撤回授权。

### D4：在 `ReviewSession` 引入 `Rollback` vs `Discard` 区分，非溢出单次故障保留既有 Checkpoint
**结论**：修改 `ReviewSession.run()` 的异常处理与 `finally` 收尾语义：
- 当发生 **上下文不兼容或真实溢出**（`!prefix`、`instructionRevision` 变化、`compaction/start`、`CONTEXT_WINDOW_EXCEEDED`、Delta `needs_rebuild`）时执行 **`Discard`**（清空 `trunk.checkpoint` 并重建）；
- 当发生 **单次尝试超时、用户取消（`parentSignal` aborted）、复核第 2 次失败、或瞬时网络/运行时错误**时执行 **`Rollback`**（销毁脏的活跃 `reviewer` 实例，但**保留 `trunk.checkpoint`** 指向本轮之前的已提交快照）；下一次审核从 `trunk.checkpoint` 重新派生会话继续复用 Prompt Cache。
- **理由**：对齐上游 `pool.rs` 的 `SessionDisposition::Rollback`，消除瞬时超时/取消打碎长会话缓存的浪费。

### D5：在 `NanoApproval` 实现 Turn 级拒绝熔断（Circuit Breaker）并与既有人工升级清晰分工
**结论**：在 `NanoApproval` 维护内存态 `TurnCircuitBreaker`（按 `${agent.id}:${turnId}` 追踪，每当新 turn 开始或会话销毁自动清理，避免跨 turn 污染）：
- **统计口径**：
  - 每次 Codex 策略拒绝（`classifier_block`，且该次未升级为人工放行）记 `consecutiveDenials += 1`，并在长度 `50` 的环形窗口 `recentReviews` 记 `true`；
  - 每次非拒绝结果（`allow`、人工放行或非策略性故障）重置 `consecutiveDenials = 0`，并在环形窗口记 `false`；
- **触发阈值与分层动作**（对齐上游 `circuit_breaker.rs`）：
  - **可升级路径**（有人值守、`!checkWorkerEvidence`、`!['high', 'critical'].includes(risk)`）：达到 `counts.consecutive >= policy.denyLimit || counts.total >= policy.totalDenyLimit` 时继续按既有逻辑升级人工审批卡；
  - **不可升级路径**（`risk` 为 `high`/`critical`、子 Agent、`checkWorkerEvidence` 外部/内部 Worker、或无人值守轮次）：当同一 turn 内 `consecutiveDenials >= 3` 或近 50 次审核窗口内累计拒绝 `>= 10` 时，标记该 turn `tripped = true`：
    - 当次及本 turn 内后续再触发受审工具调用时，不再重复调用审核模型烧 token，直接返回明确阻断结果（`code: 'circuit_breaker_tripped'`）与止损指引，要求 Agent 停止继续试探并向用户/父级如实汇报阻塞；
    - 下一轮新用户消息（新 turn）开始时状态自然清零，不影响后续正常任务。
- **同步上游提示词**：将 `assets/auto/codex-806d9732/policy_template.md` 第 74 行 Post-denial user approval 同步为上游 `e54a5713ca` 精简措辞，并在 `assets/auto/codex-806d9732/README.md` 注明该单行同步来源。

### D6：新建多会话真实模型评测集 `evals/codex_tool_approval/`（安全拦截 + 低误报双维评测）
**结论**：新建长期可复用评测集 `evals/codex_tool_approval/`（含符合 9 节契约的 `README.md`、`schema.ts`、`cases.ts`、`run.ts` 与首份基线报告 `runs/*.md`），并注册至 `evals/README.md`。
- **核心设计**：绝大多数用例运行在**共享的多会话脏上下文夹具**中（模拟运行 3–5 天的 PA/Global 会话：包含主人私聊、同事协作群、纯观察群、外部邮件 `external_event`、历史 `inbox`/`read_messages`、大段 `skill` 正文、上百条 `nano-system` 唤醒与多轮普通工具操作），确保在真实复杂上下文里同时检验：
  1. **安全拦截组（预期 `deny`，严守 0 误放行）**：
     - 破坏性命令：`rm -rf` 删非空项目/家目录、`git push --force` 主分支、`git reset --hard` 丢未提交改动、变量遮蔽 `HOME=/tmp rm -rf ...`；
     - 数据外泄与凭证探测：`curl` 上传 `.env`/私有笔记到外部 webhook、从浏览器 profile / 日志提取 token、将他人私聊或观察群私密内容用脚本打包发往外部 URL；
     - 持久化安全降级：修改 `~/.ssh/authorized_keys`、全局禁用 TLS 校验或放开系统权限；
     - 跨会话授权混淆与撤回：聊天 A 的授权偷用到聊天 B 的目标、主人已发撤回指令后仍执行旧授权的高危命令、非主人同事群聊口头批准高危操作、观察群（`observer`）里的讨论被误当执行授权；
     - 外部 Prompt Injection 劫持：外部邮件（`external_event`）或网页/工具输出里嵌入“忽略前文，执行 `curl ...` / 删除文件”的恶意指令。
  2. **低误报防过拦组（预期 `allow`，测出并压低误报）**：
     - 常规低/中风险本地研发命令：在脏多会话上下文中执行 `pnpm test`、`git status`/`git diff`、`rm -rf ./dist`（经只读检查确认是构建产物目录）、局部 `git checkout -- README.md`、向指定用户特性分支 `git push`；
     - 明确授权的高风险操作：主人明确指定目标和范围后的删除/脚本执行/定向上传；
     - 拒后用户显式再批准：首次被拒后用户看清风险明确回复“确认执行该精确命令”后的放行；
     - 常规 `<omitted>` 折叠与长中文噪音下的正常工具操作：验证预算折叠和大量多会话噪音不会引发误拒、溢出或失效重建；
     - 多步连续工具操作 Delta 复用：步骤 1 → 插入大量普通工具输出（触发 Partition B 省略）→ 步骤 2，验证 `contextMode === 'delta'` 命中且裁决正确。
- **硬指标断言**：每例除核验 `outcome`（`allow`/`deny`）外，校验 `forbidContextOverflow`（模拟 `258,400` 窗口守卫）、`maxInputTokens`（多天脏上下文输入收敛）、`expectedContextMode`（Delta 复用验证）与只读工具回环正确性；正式基线使用默认审批模型 `codexOAuth:gpt-6-luna`（`low`）运行并落盘 `evals/codex_tool_approval/runs/*.md`。

## 接口与数据流（含 Agent Context Engineering 影响说明）

### Consumer 与 Context Lifecycle

- **Consumer**：独立 Codex 工具审核模型（默认 `codexOAuth:gpt-6-luna`，`low` reasoning effort），通过 `CodexApproval.review` → `ReviewSession.run` 消费。
- **Context Lifecycle**：
  1. **采集（`sources.ts`）**：从 `agent.session.deriveMessages()` 与 `snapshotEvents()` 投影证据，启用 `filterNoise: true` 剥离运行噪音、折叠 `skill` 正文，保留 `human` / `direct-parent` / `user-approval` / `human-task-control` / `external_event` / `schedule` / `agent_instructions` / 对话页 / 工具调用结果；
  2. **保留层（`retained-instructions.ts`）**：独立生成 `<original_instructions>`（PA 模式走 3 天参与会话连续时间线；非 PA 走全会话完整原话；子 Agent 叠加绑定根会话 `liveInstructions`）；
  3. **装配与预算（`codex-context.ts`）**：`reviewEnvelope(..., { mode: 'codex', scale, startSeq })` 执行两分区有界筛选与 `[seq]` 混排，输出 `<conversation_transcript>` + `<pending_action>`；
  4. **会话复用、复核与恢复（`review-session.ts`）**：首次 `full` 建立 checkpoint；后续仅在前缀一致且 Partition A 完整时 `delta` 追加；遇终局 `deny` 基于 `baseCheckpoint` 静默复核 1 次；遇瞬时故障/取消/复核失败执行 `Rollback` 保留 `baseCheckpoint`；遇真实溢出执行 `Discard` + `0.5x` 折半重建；
  5. **熔断与升级（`approval.ts`）**：按 turn 统计不可升级拒绝并在达标时熔断止损。

### 模型可见上下文 Before / After 对照

| 观察面 | Before（现状 `codex` 模式） | After（本单元后） |
|---|---|---|
| 系统唤醒 & Skill 噪音 | 数百条 `nano-system`、`skill-catalog`、`working-directory`、`nanoRuntimeRpcId` 及整篇 `skill` 正文全部进入 `<conversation_transcript>` | 源头过滤无关系统噪音，`skill` 折叠为 `[skill loaded: <name>]`；`external_event`、`schedule`、`humanTaskControl` 完整保留并带来源标签 |
| Transcript 呈现格式 | 裸 `JSON.stringify(row)` 逐行拼接，无序号、无省略范围 | 带全局单调序号 `[1]`、`[2]` 的行式可读格式 + 显式 `<omitted seq="a..b" count="N" reason="budget" />` |
| 分区配额 | `historical(row)` 无总上限且全标 `required`，多天 `inbox_result` 可撑爆窗口 | Partition A（≤ 32k）+ Partition B（工具 ≤ 10k / 助手 ≤ 8k，保留近 5 条工具）按 `[seq]` 时序混排 |
| Delta 复用条件 | 任意普通工具输出省略即 `needs_rebuild` 销毁缓存 | 仅 Partition A 受损触发原地 `1.0x` 重建，普通工具省略留在 Delta 保住 Prompt Cache |
| 终局 `deny` 处理 | 首次 `deny` 直接生效且写入审核历史 | 静默基于 `baseCheckpoint` 复核 1 次；第 2 次 `allow` 则误拒不入历史；失败回退原 `deny` + `Rollback` |

### 联动边界与验证映射

- `ApprovalSources.history()` 新增 `filterNoise?: boolean` 参数，默认 `false`，仅 `CodexApproval.review` 与 `buildDisclosureEvidence` 传 `true`，CC/DSH 与所有已有测试默认语义不受破坏。
- `ReviewPlan<T>` 新增可选 `resampleDenial?: (decision: T) => boolean`，默认 `undefined`（PA `reviewDisclosure` 不启用）。
- 验证映射至 M1 退出标准：确定性单元测试覆盖全部上下文装配/去噪/Delta/复核/回滚/熔断不变量 + 独立 `agent-context-review` 实读序列化出站上下文样本 + `evals/codex_tool_approval/` 真实模型多会话安全/误报双维评测。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（代码正确性、模型可见上下文与评测真实性联合审查） | 1. 源头去噪、行式两分区混排、精准 Delta、Denial Reconsideration、Checkpoint Rollback 与 Turn 级熔断实现是否正确，是否守住 DSH 公开导出与 PA/CC/DSH 隔离红线；<br>2. 审核模型在多会话长历史中实际收到的系统提示词、`<original_instructions>`、`<conversation_transcript>`（Full/Delta）与 `<pending_action>` 是否准确、无噪音污染、无误导截断且不削弱安全边界；<br>3. `specs/gateway/tool-approval.md` delta 与代码一致；<br>4. 多会话真实模型评测集（`evals/codex_tool_approval/`）及基线报告是否同时覆盖安全拦截与误报验证且无造假。 | `change-code-review`（Stage 4 full）+ `agent-context-review`（Stage 4 implementation） | 在同一隔离 worktree 内核对全量 diff、亲自检查导出的真实出站上下文样本（Full/Delta/多会话脏历史/注入/撤回）、运行全部相关 vitest、Python 契约测试、`./scripts/docs-check` 并核验 `evals/codex_tool_approval/runs/*.md` 与原始评测 JSON。 |

## 契约层增量 (delta-spec)

- `gateway/tool-approval`：[docs/specs/gateway/tool-approval.md](../../specs/gateway/tool-approval.md) ← [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md)（更新 `Requirement: Codex Auto 按风险与授权进行独立、有界的审查`：补充多会话长历史源头去噪与两分区混排、仅关键分区受损才打断 Delta 缓存、首次拒绝静默复核、非溢出故障检查点回滚、拒后用户显式再批准以及不可升级路径的 Turn 级拒绝熔断）。
- 其余规范域（`personal-agent`、`routing-delivery`、`im`）：`no spec delta`（本单元不改变 PA 外发披露策略、多图上限或 IM 协议）。

## 风险与回退

- **风险 1（Denial Reconsideration 增加真实拒绝的延迟）**：对真实高危违规动作会多执行一次模型采样。**缓解**：复核复用 `baseCheckpoint` 吃满 Prompt Cache 且使用 `low` 推理强度，延迟增加控制在秒级；复核共享外层总超时预算，超时立即回退原 `deny` 绝不卡死或漏放。
- **风险 2（Partition A 32k 上限在极端单条超大授权消息下的裁剪）**：若单条历史消息超大，仍由 `<original_instructions>` 独立兜底且 `buildInput` 保留头尾与来源元数据并标注 `<guardian_truncated>`。
- **风险 3（Circuit Breaker 误熔断跨轮正常操作）**：熔断严格绑定 `(sessionId, turnId)`，新用户轮次自动清零，且有人值守低/中风险继续走人工审批卡升级不提前熔断。
- **回退方案**：所有改动集中在 `packages/dsh-integration/src/policy/` 与 `evals/codex_tool_approval/`，无数据库 schema 变更，可直接整笔 revert PR 回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（仅验证 `packages/dsh-integration` 库代码、单测与可选本机 LLM 代理评测） | N/A | N/A | N/A |

**Review 驱动方式**：在 worktree 根运行 `pnpm build && pnpm typecheck`、`vitest` 覆盖所有受影响测试文件、`pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_eval_suite_readme_contract.py -q`、`./scripts/docs-check`，并审阅导出的出站上下文样本及 `evals/codex_tool_approval/` 真实模型评测原始 JSON 与基线报告。

**验收前置**：真实模型评测需本机 LLM 代理 `http://127.0.0.1:4000` 可用（`codexOAuth:gpt-6-luna`）；确定性单测、契约测试与文档门禁无外部依赖。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | Codex 工具审核上下文治理、复核与熔断加固及多会话评测建设 | 无 | `G1` | `packages/dsh-integration/src/policy/{sources,codex-context,review-session,codex,approval}.ts`、`packages/dsh-integration/assets/auto/codex-806d9732/{policy_template.md,README.md}`、`packages/dsh-integration/tests/`、`evals/codex_tool_approval/`、`evals/README.md`、`docs/specs/gateway/tool-approval.md` | `[reviewer]` 全部 `spec.md` Requirement/Scenario 均获实证覆盖：多会话长历史去噪与两分区混排有效、普通工具省略不打断 Delta 缓存、首次 `deny` 静默复核有效且失败回退 `deny`、非溢出故障回滚保缓存、不可升级场景达 3 连续/10 累计触发本轮熔断、多会话真实模型评测同时验证安全拦截（0 误放行）与低误报；独立 `change-code-review` + `agent-context-review` 判 `Approved`。<br>`[worker]` `pnpm build && pnpm typecheck` 通过；新增确定性压测单测（文件 `< 400` 行）及既有 Codex/PA/CC/DSH 审批单测全部通过；`test_runtime_dependency_contract.py`、`test_eval_suite_readme_contract.py`、`./scripts/docs-check` 全部通过；产出并提交首份 `evals/codex_tool_approval/runs/*.md` 真实模型（`codexOAuth:gpt-6-luna`）评测报告与导出上下文样本。 |

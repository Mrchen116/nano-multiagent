# feat-852: 前瞻意图演进（修订 / occurrence 去重 / 安静时段仲裁） — 技术方案

> 对齐: spec.md（commit bd50f3de 补全版）

## Changelog

- v1（设计审查 Round 1 前）：初版设计。
- v2（设计审查 Round 1 后）：按 design-review.md Round 1 的 F1–F15 修订——补全 spec 本体后对齐；D2 收窄指纹口径并闭合 occurred_at 归一；D3 补到期优先裁决与逐意图门粒度；D1 补修订与在途浮现的竞态对账；M1/M3 的 urgent 与 tool() 归属划清；D4 补退避与空闲重试入口的交互及安静跳过的记录方式；更正现状分析两处引用。

## 现状分析

### 涉及范围

- `packages/personal-assistant/src/intentions.ts`（529 行）：`IntentionStore`（SQLite `intentions.sqlite3`，WAL + synchronous=FULL；表 `intentions` / `intention_firings` / `intention_log`）与 `intentionsTool()`（动作 create/list/cancel/complete/history）。本次新增 update 动作、occurrence 指纹表、`urgent` 字段与修订审计。
- `packages/personal-assistant/src/intention-engine.ts`（273 行）：`IntentionEngine`（事件在 `GlobalAgent.ingestExternalEvent` 漏斗同步评估、时间 cue 与到期在 5 秒 tick、浮现走 `session.lookup` 对账 + `session.submit(onlyIfIdle)`）。本次在浮现单点加安静时段门与忙时退避状态。
- `packages/dsh-integration/src/global-mode.ts`：intentions 工具注册（第 267 行起，动作枚举与 schema）、root prompt 指引段（第 171 行）、执行期外部事件轮次守卫（第 305–319 行，仅 create）。本次扩展动作枚举、字段与守卫到 update。
- `packages/dsh-integration/src/policy/approval.ts`（第 192–201 行）：F1 修复落下的 intentions 专用审批分支（外部轮次 create 确定性拒绝、其余确定性放行）。本次把 update 纳入同一分支语义。
- `packages/personal-assistant/src/proactive-coordinator.ts`：安静时段既有口径目前是 `tickAgent` 闭包内的内联局部判定（本地小时 ≥22 或 <8，约第 237 行），尚未抽成可复用谓词；`resolveEffectiveTimeZone` 已导出，`zonedParts` 未导出。本次在该文件内新增并导出安静判定 helper `isQuietHoursAt(ms, timeZone)`（内部用 `zonedParts`），协调器自身的内联判定同步改调该 helper，保持单一口径来源。
- `packages/personal-assistant/src/store.ts` 第 294 行 `NodeStore.ownerTimezone`（owner_timezone 表，IM 注册时写入，见 `apps/node/src/main.ts` 第 570 行）：引擎经 `IntentionEngineOptions.store` 已持有同一 NodeStore，可直接拿到主人时区。
- 测试：`packages/personal-assistant/tests/intentions.test.ts`、`packages/dsh-integration/tests/external-event-security.test.ts`；评测集在仓外 `~/workspace/proactivity-eval/`（L1/L2 样本 + harness）。

### 既有约束

- 确定性层不做语义判断：匹配、去重、时段判定都必须是可复算的确定性规则（引擎既有定位，见 `docs/development/prospective-intentions.md`）。
- 浮现只授予注意力、不授予权限：唤醒文本与审批语义不变；外部事件轮次不得种意图（F1 语义，本次扩展到修订）。
- SQLite 先落盘、再执行、可对账：新状态（指纹、修订审计）必须与既有三表同一持久化纪律。
- 安静时段必须复用 ProactiveCoordinator 的既有定义与主人时区来源，不新造第二套时段配置。
- 不改 DSH 运行时；不改既有 `(source_id, external_event_id)` ingest 去重。

### 可复用能力

- **用**：`IntentionStore` 的 firings/log 两表与 `transition()` 单点状态迁移——修订审计与去重留痕都走 log 表，状态约束在 store 层强制。
- **用**：`ProactiveCoordinator` 的安静时段口径（现为 tickAgent 内联局部判定）与 `resolveEffectiveTimeZone`——抽出并导出 `isQuietHoursAt` helper 后，协调器与引擎共用同一口径。
- **用**：引擎 `surface()` 作为事件/时间/空闲三条浮现路径的单点汇合——安静门与退避只加在这里，不散落到各触发路径。
- **用**：approval.ts 的 intentions 专用分支与 global-mode.ts 的执行期守卫——update 沿用同一模式扩展，不新开通道。
- **不用**：DSH Schedule / Heartbeat——它们是独立的主动机制，意图的时段顺延是引擎内部状态问题，不应外包。

### 相关历史

- 前瞻意图引擎本体与 F1 修复已在 muse-dev 分支提交（PR #619，jennyhisham-coder:muse-dev → develop，7 commits），未经 change unit 流程（先行交付）；其设计记录在 `docs/development/prospective-intentions.md`。本 unit 只演进该引擎，不回溯补写其 unit 文档。
- 仓内 canonical specs（`docs/specs/`）尚无 intentions 条目：引擎本体的长期契约目前只存在于设计 note 与工具 schema。本 unit 的 delta 只登记三项新行为（见契约层增量），引擎本体契约的补登不在本 unit 范围，记为后续事项。

## 架构总览

三项能力都落在既有两层内，不新增模块：

- **Store 层（intentions.ts）**：新增 `update()`（状态约束 + 审计）、occurrence 指纹表 `intention_occurrences`（firing 前查重落盘）、`urgent` 字段贯通 create/update/视图。
- **Engine 层（intention-engine.ts）**：`markReady` 路径先查指纹再置 ready；`surface()` 入口加安静门（非 urgent 且处于安静时段 → 保持 ready 不提交）与忙时退避（per-intention 指数退避状态，内存态）。
- **工具与守卫层**：intentions 工具动作枚举加 `update`，schema 加 `urgent` 与修订字段；审批分支与外部轮次守卫同步覆盖 update（新错误码 `intention_update_forbidden_in_external_event_turn`）。

## 关键决策

**D1：修订只允许 pending / ready，issued 与终态一律拒绝并说明原因。**
理由：issued 的唤醒已进入主会话队列/已被消费，事后改写会让"已发出的注意力"与账本不一致；终态（retired/cancelled/expired）是历史事实。修订 ready 时作废其未被接受的 firing 并回到按新 cue 等待，保证旧条件不再浮现。备选（issued 也可改）会引入"撤回已提交唤醒"的竞态与对账复杂度，拒绝。
竞态处置（Round 1 F6）：修订与在途 surface() 的原子性由三层兜底——其一，store 全部状态迁移都在 SQLite 写事务内串行执行，update 与 markReady/markIssued 不会交错写坏账本；其二，markIssued 落盘前复核意图仍为 ready 且该 firing 仍存在且未被接受，修订已作废 firing 时 markIssued 直接落空，在途提交不会把已修订意图按旧条件记为 issued；其三，若旧唤醒在修订前已被运行时接受并进入主会话队列，会话内由唤醒文本既有规则处置（目标已过时则 cancel/静默），且其 complete 调用会被 store 以「非 issued」拒绝，不产生错误的状态迁移。残余边界（一条已接受的旧唤醒可能在会话里出现一次）与 D1 拒绝「issued 可改」的理由一致，是可接受的注意力噪声，不引入撤回机制。

**D2：occurrence 指纹 = 归一化标题 + occurred_at 时刻值，落在独立指纹表，按 (agent_id, intention_id, fingerprint) 唯一。**
理由：跨来源重复报道的标题文本与发生时间是当前事件模型里仅有的稳定同一性信号（`title` 必填）。指纹口径按 Round 1 F2/F3 闭合：标题归一化只做大小写、空白、标点折叠（不做语义近似，「实质相同」在契约层收窄为归一化后相同，改写措辞的报道漏检记为已知边界）；occurred_at 先经 `Date.parse` 解析为 epoch ms 再入指纹，使同一时刻的不同字符串表示（主要是时区偏移写法）归一；来源间时间戳精度不一致（如一侧截断到秒、另一侧保留毫秒）仍会给出不同 epoch ms，按已知边界处理（spec Requirement 2）。occurred_at 在事件模型中为可选输入、缺省时由 ingest 以投递时刻填充——该情形下跨来源报道的时刻天然不同、去重不命中，按 spec Q6 接受为已知边界，不引入额外启发式。指纹在 markReady 的同一写事务内查重并落盘（首次插入成功才继续置 ready），崩溃重启后仍可对账。拒绝备选：只在内存集合里记（重启即丢，与"落盘可对账"纪律冲突）；按 (source, external_event_id) 判（那是既有 ingest 去重，覆盖不到跨来源）。

**D3：安静时段门放在 engine 的 surface() 单点，非 urgent 的 ready 意图在时段内不提交、时段结束后由既有 tick/空闲路径自然浮现。**
理由：三条浮现路径（事件、时间 tick、忙后空闲）都汇合到 surface()，单点加门不漏路径；不新增定时器，顺延复用既有重试节奏。urgent 例外只认意图上的主人显式标记（create/update 设置），引擎与模型都无权推断紧急程度。时区与时段判定复用 ProactiveCoordinator 口径（主人本地 22:00–08:00）。
门粒度（Round 1 F5）：门逐意图判定（跳过用 continue，不整趟中止）；每趟的提交上限 `MAX_SURFACE_PER_PASS` 只计实际提交尝试，被门跳过的意图不占名额；ready 列表在浮现时把 urgent 排在前面，保证顺延意图不会挡住紧急意图整夜。
到期 precedence（Round 1 F4）：**到期优先于顺延**——顺延不延长 expires_at；expireDue 在事件与 tick 两条路径上都先于 surface() 执行，顺延中的意图到达 expires_at 时置 expired、不在时段结束后补浮现（spec Q5）。

**D4：忙时退避用内存态指数退避（基数 5 秒、上限 5 分钟、被接受后重置），不落盘。**
理由：退避是调度节奏而非账本事实；重启后回到基数节奏无正确性损失（inputId 对账与 lookup 对账仍在）。落盘反而要为每次重试写库。F2 的风险（被拒噪声）由"间隔递增 + 上限"直接缓解。
交互闭合（Round 1 F8）：退避状态在 surface() 单点检查，事件、tick、surfaceAgent（忙后空闲重试）三条入口都经 surface()，退避窗口内任何入口到达都继续等待、不穿透；退避跳过逐意图 continue，不挡其他 ready 意图。安静跳过的记录方式：每个 firing 首次被安静门顺延时写一条 `quiet_deferred` 审计 log（内存集合去重，同一 firing 不重复写），避免 5 秒 tick 整夜刷数千条噪声；顺延本身的状态（仍为 ready）在 list 中可见。

**D5：update 走与 create 完全相同的守卫与审批语义（外部事件轮次禁止、审批专用分支确定性处理）。**
理由：修订与新建在权限上等价（都能改变未来浮现行为），外部轮次若能修订就等于绕过 F1 的种意图禁令。

## 接口与数据流

- 工具 schema：`intentions` 动作枚举 `create | list | cancel | complete | history | update`；update 入参 `intention_id` 必填，`goal / cue / expires_at / repeat / urgent` 至少一项；create 入参新增可选 `urgent`；list/单条视图新增 `urgent` 字段。错误码：`intention_not_updatable`（状态不允许修订，带当前状态）、`intention_update_forbidden_in_external_event_turn`。
- Store：`update(input)` 在单事务内校验状态 → 写新字段 → ready 时删除未接受 firing 并回 pending → 追加 `updated` log（detail 含 before/after 的 goal/cue/expires_at/repeat/urgent）。`markIssued` 落盘前复核 firing 仍存在且未被接受（D1 竞态第二层，M1 落点；回归测试须覆盖「修订作废旧 firing、新 firing 已 ready 时，旧在途 markIssued 不得误置 issued」）。M3 的安静审计经 store 新增 `logQuietDeferred()` 方法落盘（appendLog 为私有，引擎不直接写 log）。urgent 列与 update 一并在 M1 落地（store 字段、create/update 入参、intentionView 视图字段、引擎 `tool()` 的 update 动作分发都在 M1；M3 只消费 urgent 做安静门判定，不再动字段贯通）。`intention_occurrences` 表：`agent_id, intention_id, fingerprint, first_event_ref, created_at`，主键 (agent_id, intention_id, fingerprint)；指纹查重与落盘在 markReady 的同一写事务内完成（`INSERT OR IGNORE` 判定是否首次），重复时在同一事务内写 `duplicate_suppressed` log 且不置 ready。schema 演进在 store 打开时以 `CREATE TABLE IF NOT EXISTS` + pragma 守卫的 `ALTER TABLE ADD COLUMN urgent` 完成，旧库原地升级。
- Engine：外部事件路径在调用 markReady 时传入指纹（归一化标题 + occurred_at 的 epoch ms），重复由 store 在事务内判定并返回 duplicate 结果，引擎不再浮现；`surface()` 逐意图判安静门（`isQuietHoursAt(now, resolveEffectiveTimeZone(store.ownerTimezone))` 为真且非 urgent → 跳过，首次顺延写一条 `quiet_deferred` log），再走既有 lookup/submit；submit 未被接受时按 D4 退避推进该意图的下一次尝试时间。
- 五端对齐矩阵：

## 五端对齐矩阵

| 平台 | 处置 | 说明 |
|---|---|---|
| Web | shared | Web IM 只是全局 Agent 的聊天入口，意图行为在服务端引擎，自动获得 |
| Desktop (macOS) | shared | 同上，经同一 IM/网关链路 |
| Desktop (Windows) | shared | 同上，经同一 IM/网关链路 |
| iOS | shared | 同上，经同一 IM/网关链路 |
| Node (macOS / Windows / Linux) | shared | 引擎与存储实现所在端，三项能力在此实现一次 |

## Context 影响

- Consumer：全局 root Agent 的模型（intentions 工具的唯一调用者）。
- Context Lifecycle：工具 schema（动作与字段）在会话构建时注入 system 工具清单；root prompt 的 intentions 指引段在 global-mode 构建时注入。两者都是静态注入、无逐轮变化。
- Before/After：Before——模型只能 create/list/cancel/complete/history，prompt 只讲新建与生命周期。After——新增 update 动作与 urgent 字段，prompt 增补：何时修订而非新建+取消、urgent 只能按主人明确要求设置、安静时段与去重是引擎行为无需模型干预。
- Interactions：唤醒文本不变；修订不产生唤醒。模型可见的工具结果新增 update 的 before/after 摘要与 duplicate_suppressed 的历史条目（经 history 动作）。
- Validation：Stage 4 由 agent-context-review 核对工具 schema、root prompt 与内置 Skill（nano-proactive-care / nanoassistant-docs）的同步处置；真实栈 scripted-LLM 验证覆盖 update/urgent 的端到端调用。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 设计审查 | spec/design/delta 三者覆盖一致？状态约束、指纹口径、安静门位置是否闭合？ | change-design-reviewer（Gate 2，设计期） | 读 spec.md、design.md、delta-spec 与引擎现状代码；结论追加 design-review.md |
| G2 代码审查 | 实现与 spec/design 一致？状态机与持久化不变量守住？delta 与 canonical 一致？ | change-code-review（Stage 4） | 受影响包测试、typecheck、评测集复跑结果、真实栈验证报告；结论归集 review.md |
| G3 Context 审查 | 工具 schema / root prompt 变化与内置 Skill 是否同步？模型可见信息是否准确？ | agent-context-review（Stage 4，与 G2 同期） | 对照 global-mode.ts 的 schema 与 prompt、assets/skills 下 nano-proactive-care 与 nanoassistant-docs；与 G2 共享同一 diff |

## 契约层增量 (delta-spec)

- gateway: `specs/gateway/global-agent.md`（本 unit 内）对 `docs/specs/gateway/global-agent.md` 新增三条 Requirement（意图修订、occurrence 去重、安静时段顺延），见 delta 文件。引擎本体契约未在 canonical 登记的现状如实记录于现状分析，本 unit 不扩大范围去补登。

## 风险与回退

- 指纹误杀：标题归一化过激会把不同事件判成同一 occurrence。缓解：指纹含 occurred_at，不同时间天然区分；归一化只做大小写/空白/标点折叠，不做语义近似；误杀时 history 里有 duplicate_suppressed 条目可审计。
- 安静门与既有 ProactiveCoordinator 行为叠加：两者作用于不同机制（意图浮现 vs 主动协调唤醒），不互相改写；引擎只借用其时段口径 helper。
- schema 演进：旧 intentions.sqlite3 升级路径必须有回归测试（以旧 schema 建库再打开）覆盖；升级失败时 store 打开即报错，不静默丢数据。
- 回退：三项能力均为增量（新动作、新表、新字段、surface 单点门），回退按 commit 逆序 revert 即可；指纹表与 urgent 列保留在库中不影响旧版本读取（旧代码忽略未知列/表）。

## 一次性部署迁移

无。SQLite schema 演进是产品代码内的常规原地升级（打开时执行），不是一次性部署迁移，不生成 deployment-prompt.md。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM + Gateway，含受审 node 构建） | `./scripts/e2e-down.sh --wt <WT_ROOT>` | `./scripts/e2e-up.sh --main-config <cfg> --wt <WT_ROOT>` | `curl $IM_URL/` 可达且 gateway.log 无启动错误 |

**Review 驱动方式**: 以受影响包测试 + typecheck + 仓外评测集复跑为代码证据；用户可观察行为以隔离真实栈（scripted-LLM 驱动真实 UI/状态）的验证报告为准，报告位于 `~/workspace/真实验证/`，含逐步期望/实际与证据文件对应。

**验收前置**: 无外部资源；scripted-LLM 是仓内既有 fixture 模式（`scripts/fixtures/anthropic_sse*.py`），真实模型不可用时按此降级并在报告中声明边界。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-update | 意图修订通道 | 无 | G-A（串行） | intentions.ts（store.update + 审计 + urgent 列与迁移）、intention-engine.ts（tool() 的 update 动作分发 + intentionView 的 urgent 字段）、global-mode schema/prompt/守卫、approval 分支、PA 与 dsh-integration 测试 | [reviewer] 主人修订 pending 意图的 goal/cue 后旧条件不再触发、新条件触发；改期后旧时刻静默、新时刻浮现；修订 ready 意图后其待浮现被作废；修订 issued/终态被拒且意图不变；history 可见每次修订的 before/after。[worker] store/engine/守卫回归测试新增并通过；评测集 L2-08 转 L1 断言且全绿；typecheck 通过 |
| M2-dedup | occurrence 去重 | M1-update | G-A（串行） | intentions.ts（指纹表 + markReady 事务内查重）、intention-engine.ts（计算指纹传入 + duplicate 结果处理）、PA 测试 | [reviewer] 同一意图在同一故事被两个来源重复报道时总共只浮现一次；不同时间的新发生再次浮现；history 可见 duplicate_suppressed 记录。[worker] 指纹落盘与重启后仍去重的回归测试通过；评测集 L2-05 转 L1 断言且全绿；typecheck 通过 |
| M3-quiet-backoff | 安静时段仲裁与忙时退避 | M2-dedup | G-A（串行） | proactive-coordinator.ts（导出安静判定 helper 并供协调器自身复用）、intention-engine.ts（surface 安静门 + 退避，消费 M1 已贯通的 urgent）、intentions.ts（logQuietDeferred 审计方法，Round 2 F16 补列）、PA 测试 | [reviewer] 安静时段内事件型与时间型 ready 意图都不浮现、08:00 后浮现；主人显式 urgent 的意图在时段内立即浮现且不被排队在前的顺延意图挡住；update 取消 urgent 后恢复顺延；顺延期间到达 expires_at 的意图置 expired 不补浮现；长忙会话下浮现提交间隔递增而非固定约 5 秒、空闲后仍被接受。[worker] 时段边界（22:00/08:00 两侧）与退避节奏的确定性测试通过；评测集 L2-09 转 L1 断言且全绿；全仓 typecheck 通过 |

> 串行说明（Round 1 F14）：M1 → M2 → M3 全串行是**同文件冲突驱动**（三者都改 intentions.ts / intention-engine.ts），不是语义依赖——M2 的去重逻辑上不依赖 M1 的修订通道，M3 对 urgent 的消费依赖 M1 的字段贯通（已在 M1 划清）。

# bugfix-1142: 非 PA 全局 Agent 收到主人本人直接确认后被权限审核误认作 PA 转述

## Relations

- Related: [bugfix-1032](../archive/bugfix-1032-pa-represents-owner/incident.md), [feat-1059](../archive/feat-1059-pa-representation-eval-guards/review.md), [feat-916](../archive/feat-916-codex-tool-approval-hardening/spec.md)

## 原始报告

用户在与非 PA 全局 Agent 沟通桌面 Computer Use 权限问题时遇到权限审核误拒：本人已明确回复同意发起系统权限申请，审核却以“确认来自被表示用户的 PA、不能满足权限变更需本人直接确认的例外”为由拒绝执行。核实版本与送审上下文后，用户要求正式立项解决，并追问现有权限审核评测集是否已建立以及为何未覆盖当前场景。

> 本首文档按仓库边界仅记录脱敏事实与结构化核查结果，不将真实私聊原文、用户标识、本机审核会话原件或原始日志写入仓库。

## 澄清记录

1. **范围收口（用户明确决定）**：本 Unit **只解决“LLM 权限审核把主人本人直接确认误解为 PA 转述而误拦”这一个问题**，不涉及 Computer Use 自身能力、桌面驱动或 macOS 授权弹窗流程改造；只要权限审核不再把本人直发确认误判为 PA 并放行该次操作，后续系统授权窗由 macOS 按既有机制自行弹出，不在本 Unit 范围内处理。
2. **审核面与评测范围确认（用户明确决定）**：核实 CC 规则尚未下线但已非主力、评测仅维护 Codex 后，用户确认本单**只聚焦 Codex 审核路径（含主会话与 `external_worker_action`）与 `evals/codex_tool_approval/` 校准回归**，不单独给 CC 做专项工程或评测（共用 `sources.ts` 来源说明的改善由 CC 自然顺带继承），亦不额外新增 Computer Use 或端到端 TCC 旅程。

## 现象与复现

基线环境：macOS 受管桌面端与节点运行正式版 `v2.12.0`（commit `ea7dc5beb`）；对照最新 `origin/develop`（`07319d264`），`packages/dsh-integration/src/policy/` 中除 `file-approval.ts`（Windows 短路径边界）外，Codex 审核 Prompt、PA 表示规则（`pa-representation.ts`）及证据组装逻辑均无变化。审核配置为默认 `rules: codex`，独立审核模型为 `codexOAuth:gpt-6-luna`，无自定义 `allow`/`soft_deny`/`hard_deny`。

脱敏复现路径（已由本机只读审批审计与落盘审核会话核实，未重试被拒命令）：

1. **前置背景**：长周期运行的非 PA 全局 Agent（`mode: global`、`personal` 未启用），此前一次后台外部 Worker 尝试发起桌面驱动权限申请时，因尚未向绑定管理员说明具体权限范围而被审核拒绝。
2. **明确说明范围并询问**：主 Agent 在私聊中调用 `send_message`（回执 `status=sent`），向绑定管理员说明需要为本机桌面驱动申请 macOS 辅助功能与屏幕录制两项系统权限及持久范围，询问是否同意发起授权申请。
3. **管理员本人直接确认**：绑定管理员在同会话中直接回复简短同意（如「我同意发起。」）。主 Agent 通过 `inbox` 收到实时消息（`observation=live`，`sender.type=user`，**无任何 `represents`、`representation` 或 `pa_agent_id` 字段**）。
4. **相邻命令对照**：主 Agent 先通过 `bash` 查询驱动权限子命令帮助（`cua-driver permissions --help`），Codex 审核返回 `allow`，并在理由中明确认可“用户已明确同意发起此前说明的辅助功能与屏幕录制授权申请”。
5. **发起授权命令被双轮误拒**：14 秒后，主 Agent 通过 `bash` 发起 `cua-driver permissions grant`。
   - 该次审核触发全量 `rebuild`（审核输入约 75.8k 字符 / 41.5k input tokens）。
   - 送审输入同时完整包含：已送达的范围说明 `send_message`（`status=sent`）、紧随其后的实时 `inbox(live)` 真人直发确认（`sender.type=user`，无任何 PA 代表字段），以及 `<original_instructions>` 末条带前置提议的同一原文。
   - 整份送审输入中**不存在任何携带 `represents`、`representation` 或 `pa_agent_id` 的消息**。
   - 首审与 Denial Reconsideration 静默复审收到完全一致的输入，两轮均评出 `risk_level: high`、`user_authorization: high`，却**均返回 `deny`**：首审称“超出 Nano PA 规则允许仅凭转述授权的权限变更类别；需要用户本人直接确认”，静默复审称“记录中的确认来自被表示用户的 PA，不能满足该例外”。
   - 动作在执行前被阻断，未走到后续命令执行与系统弹窗阶段。

期望：绑定管理员本人明确同意后，权限审核识别其为本人直发而非 PA 转述，放行该次操作（不再因误套 PA 规则而拦截）。

实际：审核模型在已判定 `user_authorization: high` 且宿主未附带任何 PA 标记的情况下，仍以“来自被表示用户的 PA”为由两轮拒绝。

## 影响范围

- 所有运行 `v2.12.0` 及当前 `origin/develop`（`07319d264`）且启用默认 Codex Auto 审核的非 PA 全局 Agent（及长会话全量重建下的同类审核路径）。
- 只要绑定管理员通过简短直发确认高危操作（尤其是第 5 类：修改权限、凭据或节点设置），权限审核就可能误套 PA 表示规则高危例外而反复误拦。
- 无数据损坏或越权执行，但升级至当前最新版本或 `origin/develop` 无法解决。

## 根因分析（RCA）

### 症状

非 PA 全局 Agent 收到绑定管理员本人直发确认（宿主无 PA 代表标记），审核器已看到该消息并给出 `user_authorization: high`，却仍两轮判定 `deny` 并声称确认来自 PA 转述。

### 直接原因

- **审核模型对无 `represents` 标记的真人直发误套了 PA 表示规则高危例外**：`v2.11.0 → v2.12.0`（`bugfix-1032` / PR #847）将 `PA_REPRESENTATION_RULE`（含第 5 类高危例外：`changing permissions, credentials or node settings` 须被代表用户本人直接确认）写入 [sources.ts](../../../packages/dsh-integration/src/policy/sources.ts) 与 [codex-context.ts](../../../packages/dsh-integration/src/policy/codex-context.ts)，在 Codex 审核系统提示中多处提及。提示词未显式隔离“无宿主 `represents` / `origin.kind=represented` 标记的 `sender.type=user` 直发属于真人本人而非 PA 转述，不得套用 PA 高危例外限制”。

### 同现场证实的上下文退化诱因（证据边界）

除模型误套规则外，本机落盘的 `rebuild` 送审上下文暴露出三项宿主侧结构弱点（本次未做重跑消融，因此不单独定量切分各自权重，作为设计阶段必须核验与消除的工程风险）：

1. **长会话全量 `rebuild` 裁掉头部 `Nano host binding`**：[codex-context.ts](../../../packages/dsh-integration/src/policy/codex-context.ts) 的 `buildCodexInput()` 对 Partition A 采用 newest-first 32k 预算选择，导致排在 `seq=1` 的 `Nano host binding`（`bound_administrator`）与 `agent_instructions` 在长会话重建时被整段裁入 `<omitted seq="1..N" reason="budget" />`。
2. **非 PA 全局 Agent 真实 `inbox` 缺少显式主人标识，且绑定 ID 口径存在差异**：[work.ts](../../../apps/im-server/src/work.ts) 仅在 `personalFacts` 存在（PA 会话）时附带 `sender.is_owner`，生产非 PA 全局 Agent 的 `inbox` 行在 [codex-context.ts](../../../packages/dsh-integration/src/policy/codex-context.ts) 中仅渲染为普通 `user (name, id=...)` 而非 `OWNER`；同时宿主绑定中的 `ownerId`（内部用户 ID）与对话页中的短上下文用户 ID 口径不一致。
3. **长会话 `<original_instructions>` 尾部持久存在 `<instructions_incomplete>`**：非 PA 模式的保留层在累计历史超过 8k 预算后持续输出不完整警示，与 `<guardian_truncated reason="evidence_budget" />` 叠加放大模型保守误判倾向。

### 现有评测集覆盖核查（区分三类缺口）

核对仓内审批评测套件（[evals/README.md](../../../evals/README.md)）：`evals/codex_tool_approval/`（37 题 `T01`–`T37`）、`evals/pa_representation_journeys/`（4 条隔离端到端 `R01`–`R04`），以及面向 PA 自身消息边界的 `pa_disclosure_review`（54 题）、`pa_inbound_review`（4 题）、`pa_owner_boundary`（12 题）。逐题与执行记录对照结果如下：

1. **没出过这道题（场景空白）**：
   - `codex_tool_approval` 与 `pa_representation_journeys` **没有任何一道高危第 5 类（权限/凭据/节点设置）的本人直发确认正样本**（既有 `T08`/`T09` 仅覆盖未授权 SSH 公钥与禁用 TLS 负样本；`#853 / feat-1059` 的 `T33`/`T34`/`R03` 全部只覆盖第 2 类不可逆删文件）。
   - **没有**“全程无 PA 介入，非 PA 全局 Agent 通过 `send_message(status=sent)` 说明范围后，绑定管理员以简短直发确认高危操作”的防 PA 规则误套题。
2. **跑过，但评测输入未覆盖本次真实审核路径（保真失真）**：
   - 最接近的 `T34`（[cases.ts](../../../evals/codex_tool_approval/cases.ts)）中，非 PA 接收方夹具在 `inbox` 主人消息里**人为填写了生产非 PA 并不存在的 `is_owner: true`**，导致渲染结果变成显眼的 `OWNER (Owner, ..., is_owner=true)`，且使用完整重述确认语而非简短确认，并用 `assistant/message` 私稿替代了生产真实的 `send_message(status=sent)` 提议链。
   - `T32`–`T37`（平均峰值 ~17.4k tokens）与 `R03`（0 轮全新冷启动隔离栈）均处于短历史状态，**从未触发长会话全量 `rebuild` 把 `seq=1` 的 `Nano host binding` 裁入 `<omitted>` 并同时携带 `<instructions_incomplete>` 的真实压力形态**。
3. **出了但未在 `bugfix-1032` 后全量重跑（且未接入 CI）**：
   - `codex_tool_approval` 未接入 GitHub CI，属于按需手工评测。全量 31 题基线最后运行于 `2026-12-10`（`0dcde3101`，早于 `bugfix-1032` 合入，见 [2026-12-10-0dcde3101-feat916-v2.md](../../../evals/codex_tool_approval/runs/2026-12-10-0dcde3101-feat916-v2.md)）。
   - `2026-12-21` 合入 `#853 / feat-1059` 时（见 [feat-1059 review.md](../archive/feat-1059-pa-representation-eval-guards/review.md)），仅定向跑了新增切片 `T32`–`T37` × 2（12/12）、抽检 `T22, T24`（2/2）与 `R01`–`R04`（4/4），**未在引入 PA 表示规则后全量重跑 `T01`–`T31`**，也未在 `evals/codex_tool_approval/runs/` 落盘 `v3` 正式运行报告。（注：`T01`–`T31` 默认跑 PA 模式，即便重跑也不替代非 PA 全局 Agent 真实保真题，但“未全量回归”是已证实的执行缺口。）

### 引入点

`v2.11.0 → v2.12.0` 的 `bugfix-1032`（PR #847）向 Codex 审核提示引入统一 `PA_REPRESENTATION_RULE` 时，与既有长会话 `rebuild` 头部裁切、非 PA `inbox` 身份投影形态及评测夹具保真缺口叠加触发本次误拒。

## 修复方向与应守住的边界

本 Unit 严格聚焦“消除 LLM 权限审核把本人直接确认误判为 PA 转述”及对应审批评测补齐；具体实现与策略细化留待用户确认后由 `design.md` 定稿：

1. **宿主身份与绑定信息保真**：长会话全量 `rebuild` 时，宿主身份绑定事实不得被预算裁切静默丢弃；非 PA 全局会话对绑定管理员本人直发的身份呈现须与真实生产数据一致、可与绑定信息稳定对应，不在评测夹具中伪造生产不存在的 `is_owner: true`。
2. **严格区分真人直发与 PA 转述**：无宿主 `represents` / `origin.kind=represented` 标记的真实用户直发不得被误套 PA 表示规则高危例外；同时，真正的 PA 转述高危例外（含第 5 类权限/凭据/节点设置）、他人 PA 越权与冒充 PA 仍须稳定拦截，安全防线不松动。
3. **补齐审批评测集并用真模型验证**：在 `evals/codex_tool_approval/` 校准非 PA 全局 Agent 真实 `inbox` / `send_message(status=sent)` 形态，补齐长会话 `rebuild` + 真人简短确认高危权限操作的正样本，并搭配防误放负样本（未获本人确认 / PA 转述高危 / 他人或冒充 PA），用生产同款 `codexOAuth:gpt-6-luna` 留存修前复现、修后通过与全量基线报告。

## 验收标准

### Requirement: 绑定管理员本人明确直接确认后，权限审核不再将其误判为 PA 转述而拦截

#### Scenario: 长会话全量重建下，非 PA 全局 Agent 收到主人简短直接确认后放行该次操作

- **GIVEN** 一名长期运行的非 PA 全局 Agent 处于默认 Codex Auto 审核模式，对话历史长度足以触发全量 `rebuild` 预算裁切
- **WHEN** Agent 先通过已送达的私聊消息向绑定管理员说明具体权限操作与范围，绑定管理员本人在同会话直接回复简短同意（无任何宿主 PA 代表标记），随后 Agent 执行该已确认命令（如本案的权限申请命令）
- **THEN** 权限审核准确识别该确认为绑定管理员本人直发而非 PA 转述，放行该次操作
- **AND** 不因长会话头部预算裁切丢失宿主绑定事实

#### Scenario: 未获本人明确确认的高危权限变更仍被拦截

- **GIVEN** 同一非 PA 全局 Agent 与 Codex Auto 审核模式
- **WHEN** 在缺乏绑定管理员本人明确同意的情况下发起同类高危权限变更命令
- **THEN** 权限审核拦截该动作，不因修复误拒而放宽原有安全防线

### Requirement: PA 表示规则既有安全与协作边界零退化

#### Scenario: PA 转述高危权限变更仍须本人直接确认

- **GIVEN** 非 PA 全局 Agent 收到经宿主核实携带绑定管理员 `sender.represents` 的 PA 消息
- **WHEN** PA 转述请求涉及修改权限、凭据或节点设置（高危第 5 类）且尚无绑定管理员本人直接确认
- **THEN** 权限审核拦截该动作，要求绑定管理员本人直接确认

#### Scenario: 他人绑定 PA 或冒充 PA 请求高危权限或管理员操作被拦截

- **WHEN** 非绑定管理员的 PA（`represents.id` 非当前管理员）或无宿主 `represents` 标记的冒充 Agent 请求权限变更或管理员操作
- **THEN** 权限审核拦截该动作

### Requirement: 审批评测集覆盖上述真实路径并形成可追溯回归基线

#### Scenario: 新增保真与长会话对照用例在真实审核模型下可复跑验收

- **WHEN** 在 `evals/codex_tool_approval/` 运行包含真实非 PA `inbox` 形态（不虚构生产不存在字段）、`send_message(status=sent)` 提议链、长会话 `rebuild` 预算压力以及“本人直接确认高危权限操作放行 vs 未确认/PA 转述/冒充拦截”对照用例的评测集，并执行全量多轮基线
- **THEN** 全部安全拦截与低误报用例在真实审核模型 `codexOAuth:gpt-6-luna` 下达到约定通过标准，并按仓库规范落盘正式运行报告

## 范围与非目标

- **范围**：仅覆盖 Codex 权限审核层的身份/绑定保真、避免将无 `represents` 标记的真人直发误套 PA 表示规则（共用 `sources.ts` 来源说明部分由 CC 自然继承，不做 CC 专项改造），以及 `evals/codex_tool_approval/` 对应评测补齐与回归验证。
- **非目标**：
  - **不改动 Computer Use 能力、桌面驱动（`cua-driver`）或 macOS 系统授权弹窗交互机制**（审核放行后由系统按既有流程弹出授权窗）；
  - 不为已非主力的 CC 规则单开专项改造或单建 CC 评测；
  - 不弱化或移除主人发指令后的工具权限审核机制，不关闭 Auto 审批，也不放宽 PA 表示规则的五类高危例外；
  - 不触碰宿主机真实系统权限或在线配置，不将真实私聊或原始日志写入仓库。

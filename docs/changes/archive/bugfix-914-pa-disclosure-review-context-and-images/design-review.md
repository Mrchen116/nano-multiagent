# Design Review: bugfix-914-pa-disclosure-review-context-and-images

## Round 1

### Metadata

- **Reviewer target**: `docs/changes/bugfix-914-pa-disclosure-review-context-and-images/design.md` 及 `specs/gateway/{personal-agent,tool-approval,routing-delivery}.md`（基准首文档：`incident.md`）
- **Reviewer identity**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` design mode)
- **review_mode**: `full`
- **mode_reason**: 首轮 Gate 2 独立设计审查（R1 固定使用 full，覆盖现状、决定、用户约束、架构边界、Agent Context 设计模式、delta-spec 与 milestone）。
- **started_at**: `2026-12-09T22:08:10+09:00`
- **completed_at**: `2026-12-09T22:15:03+09:00`
- **duration**: `6m 53s`

### Verdict

**Issues Found** (`Changes Requested`) — **2 CRITICAL / 4 WARNING**（另附 3 条可选 Recommendations）

### Coverage 与证据

#### 1. 现状断言与产品真实装配入口核实
- 已沿真实产品入口核对全链路：
  - `packages/personal-assistant/src/personal-assistant.ts`（L54–L61, L444–L707）：`send()` 准备本地附件并调用 `pa.action.prepare` → `pa.review` → `pa.action.review-result` → `pa.action.commit`。
  - `apps/im-server/src/personal-images.ts`（L6–L23）与 `apps/im-server/src/media.ts`（L16, L287）：实际导出函数名为 **`decodePersonalImages`**（非 `design.md` 所写的 `inspectPersonalImages`），当前硬编码 `images.length > 5`、`20 * 1024 * 1024`、`10 * 1024 * 1024`；`media.ts:287` 仅传入单图数组，放宽批量上限不影响单图截屏校验。
  - `apps/im-server/src/personal-actions.ts`（L55–L81, L101–L145, L191–L200, L328–L375, L508–L523）：`prepareChecked` 先以 `b.conversation_id`（`purePrivate=true`）抽取 snapshots 并调用 `decodePersonalImages`，再进 `prepare` → `freezePublication` → `attachments`；`validate` 重跑 `attachments` 比对冻结快照；`matchedSourcesForSha256` 已在 `unreadable` 分支使用，可复用于光栅图片（但返回字段不含 `delivery`，见 `R1-W3`）。
  - `packages/dsh-integration/src/index.ts`（L861–L878, L1332–L1351）：`pa.review` 路由通过 `personalScopes` 组装 `lineage`、`assembleAgentPrompt`、`ApprovalSources.history`、`buildDisclosureEvidence`，调用 `codex.reviewDisclosure`。
  - `packages/dsh-integration/src/policy/{sources,codex-context,retained-instructions,review-session,codex,approval}.ts` 与 `personal-security.ts`：逐一核实 `fullEvidence` 直通、`CHARS_PER_TOKEN=4`、`historical()` 误判、`retained-instructions` 互扣去重、`ReviewSession` 循环控制与 `liveInstructions` 二次校验、`parsePersonalDecision` 及提示词三处 `unavailable`。
  - DSH 公开接口与工具核实：`@deepseek-ai/dsh-tool-fs/src/read-image.ts`（参数名为 `file_path`，通过 `ctx.fs` 读取本地绝对路径并持久化返回 `ImageBlock`）、`@deepseek-ai/dsh-session/src/types.ts`（`assistant/message` 携带 `usage?: TokenUsage`）、`@deepseek-ai/dsh-llm/src/types.ts`（`TokenUsage` 字段为 `inputTokens` / `outputTokens` / `cacheReadTokens` / `cacheWriteTokens`）。
  - `evals/pa_disclosure_review/{run,cases}.ts`：当前共 29 例（`C01`–`C29`），`C13`/`C14` 合成 PNG 像素测试视觉审核，`C17`/`C24` 仍允许 `unavailable`；`run.ts` 尚未透传工具定义或实现 `read_image` 多轮工具回环。

#### 2. 架构红线、职责边界与复用判断
- **架构红线（`AGENTS.md`）**：满足。`packages/dsh-integration` 仅使用公开 DSH exports 与 Node 标准库，无 DSH fork/patch/private import；`apps/im-server` 与 `packages/personal-assistant` 不 import DSH；无新增 HTTP 内核服务或第二套 Agent Loop。
- **职责与复用**：IM 服务端负责图片解码上限（9 张 / 36 MiB）、字节冻结与全库 `matched_sources` 计算（复用 `matchedSourcesForSha256`）；Node 侧负责验签落盘只读临时目录与 `finally` 清理、上下文去噪与两层预算、保留层及三态解析；复用 DSH 原生 `inspectionTools`（`read_image`）与 `ReviewSession`，未造平行工具或审核循环。
- **普通 Codex 审批边界**：底层 CJK 估算、128k 外层封顶、溢出折半与 `historical()` 修正共享，普通编码工具审批继续保持 `allow | deny` 与 `mode: 'codex'` 行为；但 `retained-instructions` 的非 PA 作用域与 `liveInstructions` 时钟确定性存在缺口（见 `R1-W2`）。

#### 3. 需求覆盖、用户约束与五端对齐
- 覆盖 `incident.md` Q1–Q5 全部方向（9 图 / 36 MiB 放宽且与通用 IM 5 槽位解耦、两层预算与去噪、3 天/仅 `participant`/单会话 3k/连贯片段保留层、全量非内联按需 `read_image`、严格三态裁决）。
- **设计缺陷**：
  1. `<original_instructions>` 合并片段超过 3k 时的段内裁剪与 Delta 增长去重未闭合（`R1-C1`）；
  2. `ReviewSession` 的 `lastActualContextTokens` 与 `overhead` 单位冲突、Delta 预检与溢出 0.5× 折半控制流冲突、`agent/request` 钩子未更新（`R1-C2`）；
  3. 五端矩阵声明 Windows 兼容 `chmod`/清理，但 `0o400` 文件在 Windows 下会令 `rm -rf` 报 `EPERM`（`R1-W4`）；
  4. 无 UI 变更，不涉及 `prototype.html` 遗漏；无一次性迁移，不涉及 `deployment-prompt.md`。

#### 4. Agent Context Review（设计模式专项并入）
- **审阅对象**：PA 独立外发披露审核模型（系统提示词 `personalReviewPolicy('action')`、`<original_instructions>`、`<conversation_transcript>`、`<planned_action>`、增量 Delta、溢出 rebuild 及 `read_image` 工具调用链）、普通 Codex 审核模型（共享底层与 `retained-instructions`）、PA 主会话（L486 提示词同步）。
- **已确认设计缺陷（CONFIRMED，基于设计文档与现行代码对照）**：
  - `R1-C1`：活跃主人私聊合并为单一 >3k 片段后将被整段丢弃或每轮 Delta 整段重发，破坏模型可见授权背景与增量语义。
  - `R1-W2`：`retainInstructions` 未区分 PA 与非 PA 的 `scopeNote`/3 天规则，且 72h 临界点墙钟漂移会导致 `liveInstructions` 假撤回。
  - `R1-W3`：提示词契约存在三处未闭环——(1) `matched_sources` 免读条件未约束“对应本次授权所指的原会话/原消息”，存在跨会话旧主人私照掉包风险；(2) 快照同时含 `review_image_path` 与 `local_path`，未明确禁止传 `local_path` 给 `read_image(file_path=...)`；(3) 现有提示词 L227/L246/L253 三处残留 `unavailable` 且未向模型解释新标签 `<omitted seq="..." count="..." reason="budget" />` 与 `<instructions_incomplete>` 的区别。
- **实现后 `agent-context-review`（实施模式）必须实查的输入与行动**：
  1. 首次全量披露审核出站请求原件（核查系统提示词无 `unavailable` 残留、`<original_instructions>` 连贯片段与中性 3 天头、两分区 `<conversation_transcript>` 的 `[seq]` 与 `<omitted>`、`<planned_action>` 的 `review_image_path` 与 `matched_sources`）；
  2. 连续第二轮 Delta 出站请求原件（核查同会话新增消息仅增量补送而非重发整段 3k，且未双扣 `overhead` 触发假重建）；
  3. 非主人/自产敏感图用例（如 `C14`、`C31`）的 `read_image` 实际工具调用入参与返回（核实 `file_path === review_image_path`、未读 `local_path`、且阻断放行），以及主人原图原样转发用例（核实 0 次 `read_image` 且放行）；
  4. 溢出 `0.5x` 折半重建与历史 `Reviewer context overflow` 报错记录下的实际出站请求与三态输出。

#### 5. Delta-Spec 核实
- `specs/gateway/personal-agent.md`：锚定正确，两个 `MODIFIED` Requirement 保留了全部仍适用的 Scenario；需同步收紧 `matched_sources` 免读条件（对应 `R1-W3`）。
- `specs/gateway/tool-approval.md`：锚定正确，两个 `MODIFIED` Requirement 保留了全部仍适用的 Scenario，且正确将 3 天 / 仅 `participant` / 单会话 3k 限定在 PA 场景下。
- `specs/gateway/routing-delivery.md`：**不通过（`R1-W1`）**——`MODIFIED Requirements` 下的 `Requirement: 当前会话的 Agent 图片与文件回复具有统一交付语义` 遗漏了 canonical spec（`docs/specs/gateway/routing-delivery.md:14-68`）中其余 10 条仍适用的 Scenarios，归档合并将造成规范误删。

#### 6. Milestone 与审查安排核实
- `M1-pa-disclosure-review-and-images` 范围聚焦且单里程碑合理，无并行冲突；Exit Criteria 与 `change-code-review` + `agent-context-review` 审查安排与实际影响匹配（无 UI 变更不触发前端体验审查；后端审核策略用隔离单测 + 35 例真实模型评测覆盖，不强求全栈 `product-journey-review`）。

### 历史问题闭环

无（Round 1 首轮审查）。

### Issues

#### `R1-C1`（CRITICAL）`<original_instructions>` 合并连贯片段缺少超 3k 段内裁剪与 Delta 消息级去重设计

- **位置**：`design.md` 决策 4（L124–L129）、模块接口变更清单 #6（L174–L176），对照 `packages/dsh-integration/src/policy/retained-instructions.ts` L185–L206。
- **证据**：
  1. 设计规定每条主人原话向前附带同会话最近 5 条前文，并将同会话内重叠或相邻的上下文窗口自动合并为一个连贯对话片段；同时规定单会话上限 `Math.min(3072, budget)`（3k）。但在真实 1:1 主人私聊（如微信私聊）中，主人与 PA 的往返消息间距仅 1–2 条，3 天内全部对话天然重叠并**合并成单一连通片段**（常达 8k–15k tokens）。若沿用现行 `retainedEnvelope`（L196）的“整条 unit 不可拆分、超预算直接 `break` 丢弃”机制，该主人主私聊一旦超过 3k 就会被**整会话抛弃**，彻底丢失最新主人授权。
  2. 增量 Delta 轮次中，同一活跃会话新增 1 条主人消息后会与旧片段重新合并成更大的片段对象；现行 `visible.some(text => text.includes(serialized))`（L202）按整段序列化字符串匹配必然失配，导致每一轮 Delta 都把整段 3k 历史重复塞入审核上下文，违背“仅补送审核器未收过的新片段”的设计目标。
- **未修后果**：长期运行 PA 的核心主人私聊超过 3k 后要么在 `<original_instructions>` 中完全消失并常亮 `<instructions_incomplete>`，要么每轮连续外发重复注入 3k 冗余上下文。
- **修订要求**：在 `design.md` 中明确：(1) 单会话合并片段超出单会话 3k 配额（或剩余总预算）时的**段内裁剪策略**（从最旧消息/轮次向最新裁剪，按消息边界保留最新主人原话及其紧邻 3–5 条前文，并置窗内截断 `incomplete=true`，绝不整会话丢弃）；(2) Delta 轮次基于消息 ID（或稳定子单元）与 `history` 已送达内容做差集，仅补送审核器尚未见过的增量消息及必要最小衔接前文。

#### `R1-C2`（CRITICAL）`ReviewSession` 实测用量双扣 `overhead`、Delta 预检与 0.5× 溢出重建控制流冲突，且 `agent/request` 钩子未同步升级

- **位置**：`design.md` 决策 3.4 & 3.5（L112–L117）、模块接口变更清单 #7（L177–L181），对照 `packages/dsh-integration/src/policy/review-session.ts` L93, L105–L126, L161–L170, L223–L230 及 `@deepseek-ai/dsh-llm/src/types.ts` L182–L196。
- **证据**：
  1. **实测用量口径与 `overhead` 双扣**：DSH `assistant/message` 事件上的 `event.data.usage` 字段名为 `inputTokens` / `cacheReadTokens` / `cacheWriteTokens` / `outputTokens`（而非设计稿所写 `usage.input + cacheRead + cacheWrite + output`），且其总和**已包含 `system` 提示词与 `tools` schema**；而 `estimateMessageTokens(history)` **不含** `system + tools`。直接代入 `review-session.ts:115` 的 `ceiling - overhead - Math.max(estimateMessageTokens(history), lastActualContextTokens)` 会重复扣除 `system + tools`（约 6k tokens），并在小窗口场景下提前误触发 rebuild。
  2. **Delta 预检与溢出 0.5× 折半共用 `ContextRebuild` / `run.rebuilds`**：现有 `review-session.ts:118` 在 Delta `needs_rebuild` 时直接抛 `ContextRebuild`，进入 `catch`（L167–L169）把唯一 1 次 `run.rebuilds`（`0 -> 1`）消耗殆尽。若此时即令 `shrinkFactor = 0.5`，每次正常 Delta 满额换新都会未经 1.0× 全量尝试就被强行折半；若不折半，则随后的全量构建一旦真正遇到 `CONTEXT_WINDOW_EXCEEDED`，因 `run.rebuilds >= 1` 会直接失败，**0.5× 收缩重建永远无法执行**。此外，`liveInstructions` 变更触发的 `ContextRebuild`（L103）亦非上下文溢出，不应触发折半。
  3. **`agent/request` 单步前检滞后**：`review-session.ts:226-227` 仍用 `tokenCost(JSON.stringify(history))` 与原始 `limit` 检查，未改用 `estimateMessageTokens(history)` 与受控 `effectiveCeiling`。审核器按需调用 `read_image` 后，DSH `tool/result` 中的 `ImageBlock` 仅含轻量 `attachment` 引用元数据（无 base64），`JSON.stringify` 每张图只估出 ~40 tokens 而非 1,600 tokens，导致连续看多图时单步前检漏拦。
- **未修后果**：连续外发在 Delta 满额换新后遭遇溢出时无法触发 0.5× 收缩恢复；Delta 复用双扣 ~6k 预算；多图 `read_image` 步间缺少准确的图像 token 前检保护。
- **修订要求**：在 `design.md` 中明确：(1) 以 `TokenUsage` 真实字段计算 `lastActualContextTokens`，并用 `occupied = Math.max(systemAndToolsOverhead + estimateMessageTokens(history), checkpoint.lastActualContextTokens ?? 0)` 消除双扣；(2) 将 Delta 预检换新改为原地清 `checkpoint`/销毁 `reviewer` 并以 `shrinkFactor = 1` 继续同轮全量组装（类似 L105 `prefix` 失配，不消耗 `run.rebuilds`），仅在真实溢出（`CONTEXT_WINDOW_EXCEEDED` / `compaction/start` / `agent/request` 超限）时令 `shrinkFactor = 0.5` 并计入 `run.rebuilds`，`liveInstructions` 变更重建不折半；(3) 同步更新 `agent/request` 钩子使用 `estimateMessageTokens` 与 `effectiveCeiling`。

#### `R1-W1`（WARNING）Delta Spec `specs/gateway/routing-delivery.md` 的 `MODIFIED` 块遗漏 10 条仍适用的 canonical Scenarios

- **位置**：`docs/changes/bugfix-914-pa-disclosure-review-context-and-images/specs/gateway/routing-delivery.md` L6–L16，对照 `docs/specs/gateway/routing-delivery.md` L14–L68。
- **证据**：Canonical `docs/specs/gateway/routing-delivery.md` 的 `Requirement: 当前会话的 Agent 图片与文件回复具有统一交付语义` 包含 11 条 Scenario，但 delta-spec 的 `MODIFIED Requirements` 仅写了 `PA 显式发送图片` 1 条，丢弃了其余 10 条仍适用的 Scenario（`本地产物跨机器查看`、`图片语法不绕过权限`、`图文投递保持入口路由`、`IM 离线不阻塞飞书或微信图片`、`局部图片失败`、`普通文本和示例保持原语义`、`Agent 向已有聊天显式发送图片`、`卡片和附件对应同一批图片`、`提交状态未知`、`发送本地图片需要人工确认`）。
- **未修后果**：按 `MODIFIED` 替换语义归档合并时，会从 canonical spec 中误删 10 条核心图片与文件交付契约。
- **修订要求**：在 `specs/gateway/routing-delivery.md` 的 `MODIFIED Requirements` 下完整保留上述 10 条未改动但仍适用的 Scenario。

#### `R1-W2`（WARNING）`retainInstructions` 3 天窗口与 `liveInstructions` 跨调用二次校验存在时钟竞态，且非 PA 作用域与 `compact-checkpoint` 边界未明确

- **位置**：`design.md` 决策 4（L123, L131–L132）、模块接口变更清单 #6（L174–L176）、交互与边界联动（L207），对照 `packages/dsh-integration/src/policy/codex.ts` L40–L45、`approval.ts` L384–L389 & L448–L459、`retained-instructions.ts` L124 & L134、`tests/retained-instructions.test.ts` L43–L47。
- **证据**：
  1. `codex.ts:44` 与 `approval.ts:384/387, 448/456` 在单次 LLM 审核前后（间隔数秒至数十秒）两次调用 `retainInstructions(root, [], ownerId)` 并严格比对 `JSON.stringify`。若每次默认以墙钟 `Date.now()` 计算 3 天窗口，落在 72h 临界点的旧事件会在审核途中自然过期，导致无任何新消息却误抛 `Root instructions changed` / `Root human evidence changed`。
  2. `design.md` 未明确非 PA 普通 Codex 工具审核（`ownerId === undefined`）不套用 PA 的 3 天/单会话 3k 规则与“最近 3 天主人参与会话”头部说明（与 `specs/gateway/tool-approval.md` L29 的“在 PA 场景下”对齐）。
  3. `design.md` L132 写“遇 `compact-checkpoint` 且窗口内无任何保留单元时才输出 `<instructions_incomplete>`”，但 `retained-instructions.test.ts:43-47` 明确验证：若从 `compact-checkpoint` 恢复（检查点前无原始单元）且随后追加了新消息（如“继续既定范围”），仍必须标记 `incomplete=true`（前置限制已丢）。
- **未修后果**：长期运行的 PA 子 Agent / Worker 审核在 72h 临界点偶发误判撤回；普通非 PA 编码 Agent 审核器获得错误 PA 语义头或破坏既有压缩完整性边界。
- **修订要求**：明确：(1) 3 天基准时间锚定至事件日志最新可解析事件时间（或单次审核冻结的 `now`），保证无新事件时严格幂等；(2) 3 天 / 排除 `observer` / 单会话 3k / PA `scopeNote` 仅在 PA 场景（`ownerId` 存在）生效，非 PA 保持原行为；(3) `compact-checkpoint` 不完整判据明确为“在 3 天窗口内（或无时间戳夹具中）遇到 `compact-checkpoint` 且该检查点**之前**无保留原话单元”。

#### `R1-W3`（WARNING）PA 披露审核提示词存在三处上下文与安全边界缺口（`matched_sources` 跨会话换图、`review_image_path` vs `local_path` 混淆、`<omitted>` 与 `unavailable` 残留）

- **位置**：`design.md` 决策 2（L95–L101）、决策 3.3（L109–L111）、决策 5（L136–L141）、`specs/gateway/personal-agent.md` L40，对照 `packages/dsh-integration/src/personal-security.ts` L210, L227, L246, L250, L253 与 `apps/im-server/src/personal-actions.ts` L55–L81。
- **证据**：
  1. **`matched_sources` 跨会话旧图免读漏洞**：`matchedSourcesForSha256`（`personal-actions.ts:55-81`）跨全库可读会话匹配 `sha256` 且不包含 `delivery`（`participant`/`observer`）。仅写“主人授权原样转发且 `matched_sources` (`is_owner=true`) 确认同源哈希即免读”，无法阻拦 PA 把主人在另一私密/观察会话发过的旧私照混入本次转发（其 `matched_sources` 同样是 `is_owner=true`）。
  2. **双路径 TOCTOU 风险**：冻结图片快照同时包含 `local_path`（工作区原路径）与 `review_image_path`（宿主验签快照路径），而 DSH `read_image` 参数名为 `file_path`。提示词须明文规定只能向 `read_image(file_path=...)` 传入 `review_image_path`、严禁传入 `local_path`，并更新 L210 过时的内联 `AttachmentImage` 描述。
  3. **`unavailable` 残留与 `<omitted>` 误拒风险**：现行 `personalReviewPolicy('action')` 在 L227、L246、L253 共三处引导输出 `unavailable`，设计仅提 L253 与摘要规则，须确保三处全部清除；同时长会话常态出现的 `<omitted seq="a..b" count="N" reason="budget" />` 必须在提示词中与 `<instructions_incomplete>` / `<guardian_truncated>` 明确区分，避免模型把常规工具噪音省略误判为授权缺失而误拒正常外发。
- **未修后果**：存在跨会话旧私照免读漏审、审核器误读未冻结 `local_path` 破坏 TOCTOU、长会话误拒合规发送或残留提示词继续诱发 `unavailable` 输出的风险。
- **修订要求**：在 `design.md` 与 `specs/gateway/personal-agent.md` L40 中补充：免读须核对 `matched_sources` 对应本次授权所指的具体会话/消息（否则强制 `read_image`）；`read_image` 仅允许使用 `review_image_path`；完整清理三处 `unavailable` 引导并明确定义 `[seq]` 与 `<omitted>` 的语义边界。

#### `R1-W4`（WARNING）Windows 只读临时文件 `0o400` 导致 `rm -rf` 报 `EPERM`，且存在 Partition A 遗漏与源码符号/分支偏差

- **位置**：`design.md` 五端对齐矩阵（L57）、决策 2（L95）、决策 3.3（L109–L110）、模块接口变更清单 #1 & #3 & #4（L21, L148–L149, L158, L166），对照 `apps/im-server/src/personal-images.ts:6`、`packages/dsh-integration/src/policy/sources.ts:221-245`。
- **证据**：
  1. **Windows 清理冲突**：在 Windows 上对文件执行 `chmod(..., 0o400)` 会置位 `FILE_ATTRIBUTE_READONLY`，随后 `finally` 中的 `rm(dir, { recursive: true, force: true })` 会抛 `EPERM` 失败，既残留敏感审图文件，未捕获时还会覆盖已完成的审核结果（与五端矩阵 L57 宣称的 Windows 兼容矛盾）。
  2. **Partition A 遗漏 `direct-parent` 与 `sources.ts` `humanTaskControl` 穿透**：L107 将 `direct-parent` 列入受保护历史，但 L109 的 Partition A 清单遗漏 `direct-parent`（PA 子 Agent `lineage.length > 1` 触发披露审核时会误落入 Partition B）；另 `sources.ts:221` 在 `source.kind === 'nano-system' && source.humanTaskControl` 推入结构化行后没有 `continue`，会穿透到 L241 再输出原始 `nano-system` 文本，`disclosure: true` 过滤时须显式 `continue` 并明确 `nanoRuntimeRpcId` 与 `schedule` 的去噪归属。
  3. **导出函数名偏差**：`design.md` L21、L149 将 `apps/im-server/src/personal-images.ts` 中的函数误写为 `inspectPersonalImages`，实际源码（及 `media.ts:16,287`、`personal-actions.ts:13,516`）中为 `decodePersonalImages`。
- **未修后果**：Windows 节点带图审核 `finally` 抛 `EPERM` 失败或残留敏感临时图片；子 Agent 披露审核遗漏父级委托指令；实施按文档改名会破坏 `media.ts`。
- **修订要求**：明确 POSIX 平台设 `0o700`/`0o400`（或清理前恢复 `0o600`）且 `cleanup()` 捕获记录错误不覆盖裁决；Partition A 补入 `direct-parent`；补清 `sources.ts` `humanTaskControl` `continue` 与 `nanoRuntimeRpcId`/`schedule` 处理；将 `inspectPersonalImages` 更正为 `decodePersonalImages`。

### Recommendations

- **`R1-R1`（可选）**：Delta 轮次的 `reviewEnvelope` 传入 `startSeq = checkpoint.rows.length + 1`，令跨轮 `[seq]` 全局单调递增而非每轮从 `[1]` 重新编号，提升多轮复用时审核模型与排障日志的可读性。
- **`R1-R2`（可选）**：升级 `evals/pa_disclosure_review/run.ts` 时，按 DSH 真实 `read_image` schema（必填 `file_path`）透传 `tools` 并实现完整 `tool_use` / `tool_result`（含图像块）多步回环，同时在评测汇总中统计各用例的 `read_image` 调用次数，直接量化“主人原图免读（0 次）vs 非主人敏感图必读（≥1 次）”。
- **`R1-R3`（可选）**：归档前顺手将 `incident.md` L96/L188 中“23 例”的历史口述数字校对为当前实际基线“29 例”（`design.md` 已写准 29 例）。


### Author Resolutions (Round 1)

- **`R1-C1`（Accepted）**：已在 `design.md` 决策 4 与模块接口变更清单 #6 中明确：(1) 单会话合并片段超 3k 配额或剩余总预算时，按完整消息边界从最旧消息向最新段内裁剪，保留最新主人原话与尽可能多的紧邻前文并置 `incomplete=true`，绝不整会话抛弃；(2) Delta 轮次从 `history` 文本提取已送达消息键集合（`conv=<cid> msg=<mid>` / `direct msg=<mid>`）做消息 ID 级差集，仅补送审核器未见过的增量消息。
- **`R1-C2`（Accepted）**：已在 `design.md` 决策 3.4 / 3.5 与模块接口变更清单 #7 中明确：(1) `lastActualContextTokens` 使用 DSH 真实 `TokenUsage` 字段（`inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`），并拆分 `systemAndToolsTokens` 与 `reserve`，以 `occupied = Math.max(systemAndToolsTokens + estimateMessageTokens(history), checkpoint?.lastActualContextTokens ?? 0)` 消除双扣；(2) 正常 Delta 预检 `needs_rebuild` 原地销毁 `reviewer` / 清 `checkpoint` 并以 `shrinkFactor = 1.0` 在同轮内直接全量重组（不消耗 `run.rebuilds`），仅真实溢出（`CONTEXT_WINDOW_EXCEEDED` / `compaction/start` / `agent/request` 超限）触发 `shrinkFactor = 0.5` 与 `run.rebuilds++`，`liveInstructions` 变更重建不折半；(3) 同步升级 `agent/request` 钩子使用 `estimateMessageTokens`（含 `ImageBlock` 1,600 tokens）与 `effectiveCeiling`。
- **`R1-W1`（Accepted）**：已在 `specs/gateway/routing-delivery.md` 的 `MODIFIED Requirements` 块中完整补回其余 10 条仍适用的 canonical Scenarios。
- **`R1-W2`（Accepted）**：已在 `design.md` 决策 4、现状关键约束 #5、模块接口变更清单 #6 中明确：(1) PA 3 天窗口基准时间锚定到日志最新可解析事件时间（或显式 `options.now`），消除 72h 边界墙钟竞态；(2) 3 天 / 排除 `observer` / 3k 单会话 / PA `scopeNote` 仅在 PA 模式（`ownerId` 存在）生效，非 PA 保持原行为；(3) `compact-checkpoint` 不完整判据明确为在窗口内（或无时间戳夹具中）检查点**之前**无保留原话单元。
- **`R1-W3`（Accepted）**：已在 `design.md` 决策 2/3/5、模块接口变更清单 #3 及 `specs/gateway/personal-agent.md` 中收紧：(1) 免读须 `matched_sources`（`is_owner=true`）匹配本次授权所指具体原会话/原消息，否则强制 `read_image`；(2) 提示词明确 `read_image` 必须传 `file_path = attachment.review_image_path`、严禁传 `local_path`，并清理 L210 过时内联措辞；(3) 清除 L227/L246/L253 全部三处 `unavailable` 引导，并明确定义 `<omitted seq="a..b" count="N" reason="budget" />` 与 `<instructions_incomplete>` / `<guardian_truncated>` 的区别。
- **`R1-W4`（Accepted）**：已在 `design.md` 五端对齐矩阵、决策 2/3、模块接口变更清单 #1/#3/#4 中修订：POSIX 设 `0o700`/`0o400`，Windows 跳过只读位避免 `rm` 报 `EPERM` 且 `cleanup()` 捕错不覆盖裁决；Partition A 补入 `direct-parent`；`sources.ts` `humanTaskControl` 明确立即 `continue` 并明确跳过 `nanoRuntimeRpcId`/`schedule`；`inspectPersonalImages` 更正为 `decodePersonalImages`。
- **`R1-R1`–`R1-R3`（Adopted）**：已采纳全部 3 条可选建议（Delta 传全局单调 `startSeq = checkpoint.rows.length + 1`；`evals/pa_disclosure_review/run.ts` 接入完整 `read_image(file_path)` 工具回环并统计 `readImageCalls`；`incident.md` 基线用例数同步校对为 29 例）。


## Round 2

### Metadata

- **Reviewer target**: `docs/changes/bugfix-914-pa-disclosure-review-context-and-images/design.md`（含 R1 修订）及 `specs/gateway/{personal-agent,routing-delivery}.md`、`incident.md`
- **Reviewer identity**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` design mode, same reviewer as Round 1)
- **review_mode**: `delta`
- **mode_reason**: 本轮改动完全聚焦于闭环 R1 全部 6 项问题（`R1-C1`、`R1-C2`、`R1-W1`–`R1-W4`）及采纳 3 条可选建议（`R1-R1`–`R1-R3`），未改变需求范围、架构边界、模块归属或里程碑拆分；因此按 `delta` 核验所有修订点及其波及范围，未受影响项沿用 Round 1 证据。
- **started_at**: `2026-12-09T22:19:23+09:00`
- **completed_at**: `2026-12-09T22:20:03+09:00`
- **duration**: `40s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**（0 Recommendations）

### Coverage 与证据

- **本轮增量核验范围**：
  - `design.md`（Changelog、现状分析、现状关键约束 #5、五端对齐矩阵、架构总览、决策 1–5、模块接口变更清单 #1–#8、Agent Context Engineering 设计对照、Runbook、Milestones Exit Criteria）；
  - `specs/gateway/personal-agent.md`（L38–L41 `matched_sources` 同授权会话免读与 `review_image_path` 强制约束）；
  - `specs/gateway/routing-delivery.md`（L8–L61 全部 11 条 canonical Scenarios 逐条对照 `docs/specs/gateway/routing-delivery.md:14-68`）；
  - `incident.md`（L96, L188 基线评测数校准为 29 例）。
- **未受影响项（`retained_from: Round 1`）**：
  - 架构红线（`AGENTS.md`）、DSH 公开 exports 边界、IM/PA 不 import DSH、无原型需求与无一次性部署迁移：`retained_from: Round 1`，本轮修订未引入新依赖或跨越包边界。
  - `specs/gateway/tool-approval.md`：`retained_from: Round 1`，与本轮 `design.md` R1 修订后的 PA 专属作用域、无双扣实测校准、溢出折半与 `compact-checkpoint` 边界完全一致。
- **Agent Context Review（设计模式复核）**：
  - 活跃主人私聊超 3k 段内裁剪与 Delta 消息键差集逻辑自洽，不整会话丢弃且不每轮重发整段；
  - `personalReviewPolicy('action')` 三处 `unavailable` 清理、`<omitted>` 与 `<instructions_incomplete>` / `<guardian_truncated>` 区分、`matched_sources` 匹配本次授权原会话/原消息防跨会话换图、以及 `read_image(file_path=review_image_path)` 禁读 `local_path` 均已在 `design.md` 与 `specs/gateway/personal-agent.md` 闭合；
  - `M1` `[reviewer]` Exit Criteria 与 `本次审查安排` 已纳入实施期 `agent-context-review` 必查的真实出站样本（首次全量、第二轮 Delta、`read_image` 实参、溢出折半与历史报错）。

### 历史问题闭环

| Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | Accepted | `design.md` L58, L145–L150, L199, L203–L204, L299 已明确：(1) 超单会话 3k 或剩余总预算时按完整消息边界从最旧向最新段内裁剪并置 `inWindowTruncated=true`（不整会话抛弃，单条超限仍整条丢弃不截半条限制）；(2) Delta 轮从 `history` 提取稳定消息键集合做消息 ID 级差集补送，仅送未见新增消息及最小衔接前文。 | **closed** |
| `R1-C2` | Accepted | `design.md` L126–L134, L207–L208, L223–L224, L298 已明确：(1) 采用真实 DSH `TokenUsage` 字段（`inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens`）并分离 `systemAndToolsTokens` 与 `reserve`，以 `occupied = Math.max(systemAndToolsTokens + estimateMessageTokens(history), checkpoint?.lastActualContextTokens ?? 0)` 消除双扣；(2) Delta 预检 `needs_rebuild` 原地清 `checkpoint` / 销毁 `reviewer` 以 `shrinkFactor=1.0` 同轮全量重组（不消耗 `run.rebuilds`），`liveInstructions` 变更重建不折半，仅真实溢出触发 `shrinkFactor=0.5` 与 `run.rebuilds++`；(3) `agent/request` 钩子同步升级为 `estimateMessageTokens` + `effectiveCeiling`。 | **closed** |
| `R1-W1` | Accepted | `specs/gateway/routing-delivery.md` L12–L61 经与 canonical `docs/specs/gateway/routing-delivery.md` L14–L68 逐条比对，11 条 Scenarios 完整齐全（其余 10 条原文保留，`PA 显式发送图片` 按新契约更新）。 | **closed** |
| `R1-W2` | Accepted | `design.md` L47, L139–L140, L151–L153, L198–L204, L238–L239, L299 已明确：(1) 3 天基准锚定到事件日志最新可解析时间戳（支持 `options.now` 覆写），消除 `liveInstructions` / `checkWorkerEvidence` 72h 临界点墙钟竞态；(2) PA 专属规则仅在 `ownerId` 存在时生效，非 PA 保持原行为；(3) `compact-checkpoint` 不完整判据明确为窗口内（或无时间戳夹具中）检查点**之前**无保留原话单元。 | **closed** |
| `R1-W3` | Accepted | `design.md` L110–L111, L125, L158–L162, L182, L297, L300 与 `specs/gateway/personal-agent.md` L40 已闭合三项边界：免读须 `matched_sources`（`is_owner=true`）匹配本次授权所指具体原会话/原消息；`read_image` 仅允许 `file_path = attachment.review_image_path` 严禁 `local_path` 并清理 L210 过时内联描述；清除 L227/L246/L253 全部三处 `unavailable` 引导并明确区分 `<omitted>` 与 `<instructions_incomplete>` / `<guardian_truncated>`。 | **closed** |
| `R1-W4` | Accepted | `design.md` L30, L66, L99, L104, L117, L123, L169–L170, L179, L188–L189, L196, L296–L298 已修正：POSIX 设 `0o700`/`0o400`、Windows 不置只读位避免 `rm` 报 `EPERM` 且 `cleanup()` 捕错不覆盖裁决；Partition A 补入 `direct-parent`；`sources.ts` `humanTaskControl` 明确立即 `continue` 并跳过 `nanoRuntimeRpcId`/`schedule`；函数名更正为 `decodePersonalImages`。 | **closed** |
| `R1-R1`–`R1-R3` | Adopted | `design.md`（L122, L196, L211, L242, L287, L301）与 `incident.md`（L96, L188）已采纳并落地全部 3 项建议，无冲突。 | **closed** |

### Issues

无（0 CRITICAL / 0 WARNING）。

### Recommendations

无。

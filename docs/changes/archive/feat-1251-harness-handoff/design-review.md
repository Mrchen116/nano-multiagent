# feat-1251 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/review1251，独立 Gate 2，组合 agent-context-review 设计模式及 product-journey-review 旅程检查。
- target: 7e5b58c534e03528fc990ee0f0d04b665dcf0281，代码基线 0e13530f9。含 spec、design、两个 Gateway delta 及 M1-harness-handoff/.gitkeep。
- review_mode: full
- mode_reason: 首轮，覆盖主引擎切换、恢复、模型历史与工具权限。
- started_at: 2026-12-29T19:29:03+09:00
- completed_at: 2026-12-29T19:31:41+09:00
- duration: 158 s

### Verdict

**Issues Found**，3 CRITICAL / 2 WARNING。

### Coverage 与证据

- 用户约束与六场景。无额外交接模型调用、短问答顺序、长工作保留用户修正、真实发言与未知动作、早期报错、跨聊天隔离、无历史或失权都有对应设计和 Runbook。用户未指定预算或算法。按事项在新输入到达时选择历史，适合多目标 Global。切换时原子保留前任关系也能覆盖中间引擎未发言的 A→B→C。
- 现状与职责。核对 apps/node/src/agent-configuration-service.ts:513–610 的普通与联合分支、packages/personal-assistant/src/configuration.ts 的 perform/pending、store.ts:515–555、apps/node/src/runtime-hosts.ts:218–241 和 packages/cli-runtime/src/runtime/cli-main-runtime.ts:1361–1388、2054–2116。旧配置重放与一次性摘要确有不同入口。由 Store 管轮换事务、PA 选材核权、Node 按旧分区读事件、integration 用公开观察接口，符合包边界。复用 apps/node/src/runtime-partitions.ts:578–599 的历史分区定位和 packages/dsh-integration/src/knowledge/memory-sources.ts:80–90 的 own 范围可避免激活旧会话。按根受限查回解决了原生 history 与 read_worker 都不覆盖的范围。
- Agent Context。packages/personal-assistant/src/inbox.ts:816–831 冻结提醒和 dispatch，1592–1631 可从已消费来源与 publication 找依据。apps/im-server/src/work.ts:689–725、863–865 校验当前根及来源。apps/node/src/runtime-product-bridge.ts:337–349 和 packages/dsh-integration/src/task-context.ts 的 prepare/commit 是可复用接点。design:90–98 对当轮新输入、历史顺序与部分材料给出明确示例。实施审查应亲读真实首次输入、回查后的下一请求和失权后的出站边界，核对不重复发言、不升级授权。
- Delta。逐段比对 current 与 MODIFIED，agent-capabilities 保留 5 个 Scenario、global-agent 保留 4 个，各仅修改一条旧交接表述。ADDED 未锁定具体预算和算法，同样能按权限找回记录的其他索引实现也能满足。IM 预告见 docs/specs/im/agents-nodes.md:1567，沿用现有界面成立。固定工具条款及回查可用范围见下。
- M1 单组无并行写冲突。新增关联随初始化建立，无需生产一次性迁移。Runbook 明确真实 Web 配置、IM 聊天、两端模型、跨进程、故障与录屏，兼顾 ACP 和五端。没有需要通过原型决定的交互。当前为设计审查，未运行待实现产品，未验证测试账号及模型资源。

### 历史问题闭环

首轮，无历史问题。

### Issues

**R1-C1 · PA 旧绑定凭据取错位置。** design:54–55、74 要沿用原绑定的 bindingId/epoch，但 packages/product-contracts/src/index.ts:56–63 的 SessionBinding 无这两个字段，packages/personal-assistant/src/global-agent.ts:391–396 建根也不写。身份在 AgentConfiguration.personal（index.ts:29–30），真实分区以二者共同定位（apps/node/src/runtime-partitions.ts:592–595）。当前回执只冻结引擎和会话集合，边只列 pa_binding_epoch。持久化目标后重放时无法按文中来源证明旧 PA 身份，可能拒掉合法接续或错用新身份。请在原配置仍可信时冻结完整身份，写清边如何持有或引用这对值，恢复与逐跳核验遇到缺失或不符时如何处理。覆盖 persist 后中断及同 epoch 不同 bindingId。

**R1-C2 · 外部命令中断也会生成成对的结果事件。** design:72、83、143 将发起和返回配对，未定义如何区分驱动代为收尾的结果。packages/cli-runtime/src/drivers/drivers.ts:88–96、288 和 work-details.ts:116–130 在断连或中断时对所有未结工具合成带 reason_code 的 tool_end。runtime/cli-main-runtime.ts:2750–2782 写账本时只留 callId、isError 与内容，丢失该区分。一个已发出但结果未知的命令可呈现为已确认失败，进而误导重试。明确新记录保留何种终结依据、旧记录缺证明时如何判 unknown，优先使用独立业务回执。补一条工具已开始且未见真实返回就断连的验证，与明确的非零退出区分。仅中断 IM 回执不能覆盖此路径。

**R1-C3 · 无受控工具入口的引擎缺少查回路径。** design:84–86 允许只提供首屏和可用聊天引用，但 spec:58–62、78 及 delta agent-capabilities:51–54 要求覆盖已支持 ACP，允许找回仅存于执行日志的旧错误。apps/node/src/worker-models.ts:1241–1257 的自定义 ACP 就绪判断没有验证工具消费，packages/cli-runtime/src/drivers/acp-driver.ts:640–658 传入 MCP 配置也不能证明调用可用。错误若只在被裁掉的工具结果里，聊天引用不能找回。请收口该分支，说明受支持引擎如何获得可执行的受限查回，或明确无法调用时的能力边界并同步需求和契约。验证须区分可实际调用的 ACP 与仅握手成功的情况。

**R1-W1 · 已交付材料与待发送材料的撤销边界不明确。** design:97 要求原生清理覆盖历史块，含无法局部撤下时整块失效。现有 packages/dsh-integration/src/chat-scope.ts:261–267 明确跳过已送达记录，packages/cli-runtime/src/runtime/cli-main-runtime.ts:1391–1403 只处理 Dreaming 与 pending，原生 session 还能继续复用。docs/specs/gateway/personal-agent.md:333–347 也明确保留原始历史。请区分准备后发送前、已送达原生历史、以后新注入与回查三种情况，明确哪些能阻止、哪些仅能停止后续取用，覆盖恢复后的失权复验。否则验收可能把已读历史未消失判成失败，或把待发撤销遗漏掉。

**R1-W2 · 新固定工具未同步既有契约和随包说明。** design:86、120–121、150 计划固定提供 read_handoff。docs/specs/gateway/agent-capabilities.md:490–501、904–926 对根固定项及显式白名单例外已有约束，现有 delta 未覆盖。实际由 packages/product-contracts/src/capabilities.ts:231–244、apps/node/src/capabilities.ts:146 及 CLI runtime/catalog-inspector.ts:139–165 等共同决定。packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:83 仍告诉模型切换时写入精简摘要，skills-tools-memory.md:37 列固定工具。请按 docs/development/change-workflow.md:82–89 纳入 M1，更新受影响条款和手册，明确空白名单、子会话与没有前任时的可见及调用规则，并核对配置目录和实际模型工具。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。SessionBinding 仅含 ownerId 等，见 design §1。旧配置完整身份对进入回执与前任边，缺失或任一不符均断开，Runbook 3 加重放验证。
- R1-C2 accepted。WorkerTurnDetails.end 的合成终结会丢掉来源，见 §3 终结依据。区分真实、合成与旧事件，补断连和非零退出对照。
- R1-C3 accepted。ACP initialize 不证明会调用 MCP。§4 与 Runbook 1 补正常请求中由宿主按引用或失败线索受限查询，覆盖只有执行事件保留的原文，delta 同步，保留原范围。
- R1-W1 accepted。按 personal-agent 的来源控制及 chat-scope 的 delivered 边界，在 §6、delta 和 Runbook 3 分开交付前撤销、历史保留和后续核验。
- R1-W2 accepted。修改 agent-capabilities 的两条固定工具契约，§4、M1 和 Runbook 1 纳入目录、运行时、白名单及随包手册核对。

## Round 2

### Metadata

- reviewer: Codex /root/review1251，同一独立 reviewer，组合 agent-context-review 设计模式和 product-journey-review 旅程检查。
- target: 6ef01b081243f4c1df7fc74ace75f7e681aee5a5，代码基线 0e13530f9。
- review_mode: full
- mode_reason: 新增外部引擎追问的交付分支、驱动终结来源及根工具契约，复核共享接口和六场景。与 Round 1 逐文件比对，代码、spec、global-agent delta 和 M1 目录未改，沿用同基线代码定位。
- started_at: 2026-12-29T19:34:42+09:00
- completed_at: 2026-12-29T19:35:35+09:00
- duration: 53 s

### Verdict

**Approved**，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- 约束与决定。用户将具体方案交予作者，保留不为交接调用模型、按聊天隔离和当前授权的约束。design:45–63、69–80、99–107 从前任链选取可验证事实，保留完整短问答和当次输入，超预算时区分原委托、真人修正、最近失败与未确认动作。无历史不妨碍独立任务，失权不再查回。复核长 CI 委托、短对话、早期错误、发送与切回、同词不同来源及缺失六场景。
- 组装与职责。Round 1 的真实切换路径、Store 事务、DSH 公开观察及新根权限查询仍适用。保留一处 PA 选材与授权，由 Node 按旧根分区读取，驱动只报告可观察的终结依据。CLI 的补充历史复用同一查询，未引入额外执行循环。单聊在发送前附加，Global/PA 在正常读取后附加，无需绕开 Inbox。与复制旧历史或跨引擎开放原生 history 相比，前任关联支持权限复核，数据归属和模型消费边界清楚。
- 契约。逐条提取 canonical 与 MODIFIED 的 Scenario 标题，agent-capabilities 三条分别保留 2、7、5 个，global-agent 保留 4 个，顺序一致。新增条款仍允许不同预算、选择算法及存储实现，明确根工具与外部引擎消费差异。IM 现行预告继续适用。无一次性部署迁移。
- M1 与验收。单组职责覆盖新增驱动字段、目录、随包帮助与运行时，未引入并行冲突。design:113–115、146–159 要求隔离 Web 真实聊天、实际模型输入和回查后的行动、跨引擎操作结果与录屏，故障注入单列。现有界面无待决交互，无需原型。本轮未实测产品，真实账号、ACP 行为及请求证据留在实施验收。

### 历史问题闭环

- **R1-C1 · closed**。Author Resolution 采用原配置身份对。design:54–55、152 明确在 persist 前冻结旧 AgentConfiguration.personal 的 bindingId 和 epoch，ownerId 来自 SessionBinding，重放及逐跳比较完整身份，缺失时不补造。与 packages/product-contracts/src/index.ts:29–30、56–63 和 apps/node/src/runtime-partitions.ts:592–595 一致。验收包含单字段不符。
- **R1-C2 · closed**。Author Resolution 区分真实与合成终结。design:74、152 覆盖 packages/cli-runtime/src/drivers/work-details.ts:116–130 的批量收尾、product-contracts/src/index.ts:148–151 引用的 WorkToolFields 及 cli-main-runtime.ts:2750–2782 落账。合成结束与旧库缺少证明均不能推导执行结果，真实退出码和独立送达回执各有判断标准，断连与非零退出分开验证。
- **R1-C3 · closed**。Author Resolution 增加按引用或失败线索查回。design:92–95、150 的 SingleThread 路径可从真人追问定位只存在于执行日志的失败。Global/PA 的 packages/cli-runtime/src/mcp/host-gateway.ts:824–867 分开组装 mcpContent 与 traceContent，913–924、1160–1186 只从当前消息收集授权。仅向模型附加独立历史可保持 packages/personal-assistant/src/inbox.ts:1707–1720 的原摘要匹配。必验项已分开工具直调、无回查调用的 ACP 续页和 Inbox 交付，握手不计完成。
- **R1-W1 · closed**。Author Resolution 区分交付前拦截、已送达保留和后续取用重验。design:106、152 与 delta:117 一致，符合 personal-agent 来源控制、chat-scope.ts:261–267 及 cli-main-runtime.ts:1391–1403 的已送达边界。
- **R1-W2 · closed**。Author Resolution 同步固定基础项与白名单例外。design:88–90、150、159 和 agent-capabilities delta 的前两条明确无前任、空白名单、停用换窗和子身份场景，覆盖共享 fixedTools、两端目录与实际调用，以及 web-im-and-agents.md、skills-tools-memory.md 的既有说明。

### Issues

无。

### Recommendations

无额外建议。

### Author Resolutions

R2 无新增问题。核对 R1 五项修订与 6ef01b081 的差异、四个 MODIFIED 条目的 18 个原场景及 M1 验证安排，接受本轮结论。受审方案与契约未再修改。运行时、真实模型、ACP 和录屏属于实施验收。

## Round 3

### Metadata

- reviewer: Codex /root/review1251，独立 Gate 2，使用 agent-context-review 设计模式和 product-journey-review 的旅程检查。
- target: f5f61fbe2146ed7c37fcf67f4e1e2b5ee4d609b5，代码基线 0e13530f9。
- review_mode: delta
- mode_reason: 本轮补充模型可见的交接文案、示例和行为对照。新内容明确既有根工具的参数组合，未改变取材授权、运行时分工或 M1 范围。重点核查 design §7 与 §2、§4–6、Runbook 4、M1 和两端真实输入的衔接。
- retained_from: Round 2。比较 6ef01b081..f5f61fbe2，spec、两个 delta、M1 目录、运行时代码和历史来源均未变。沿用 R2 对轮换恢复、原记录读取、权限、工具契约及录屏的判断。
- started_at: 2026-12-29T19:41:29+09:00
- completed_at: 2026-12-29T19:42:28+09:00
- duration: 59 s

### Verdict

**Issues Found**，0 CRITICAL / 1 WARNING。

### Coverage 与证据

- 对照 packages/personal-assistant/src/global-agent.ts:996–1001、packages/dsh-integration/src/global-mode.ts:200–206、234–236 和 packages/cli-runtime/src/runtime/prompt-builder.ts:97–128。Global/PA 收到的是来源提醒，读取相应话题全部相关页后才能判断新要求。SingleThread 已有当前正文，直接处理。新开场按触发条件选择，不迫使独立工作为普通提醒停下，不改变发言渠道。CLI 在 cli-main-runtime.ts:2060–2116 有独立上下文区和当前输入，保留同引擎恢复提示可行。
- design:124–170 的历史数据和规则分开，命令非零退出、实际回复及未知操作有不同证据，历史主人消息不提供本轮 request_ref。受控工具可由索引或引用开始，用 next_cursor 续页，无工具时不提供无效调用指令。截短优先退到有来源的索引。模型可从 H7 两段结果找到 401，也可仅凭 sent 记录回答已回复内容。转义保护结构，日志内恶意指令仍需按 Runbook 4 观察真实行为。
- design:227–236 已要求观察首次请求、Inbox 后续页、回查、实际回复和动作次数。实现时还应对照已暂停任务不续做、未知结果不重跑、直接回答无需查回三类路径。本轮只作设计判断，未运行待实现产品。

### 历史问题闭环

R1-C1、R1-C2、R1-C3、R1-W1、R1-W2 均沿用 Round 2 的 Author Resolutions 核验与 closed 结论。新开场及示例不替代原身份核验、合成终结判定、无工具 ACP 路径、撤权规则或固定工具注册。R2 无新增问题。

### Issues

**R3-W1 · 跨话题对照的预期首步与真实提醒冲突。** design:175 为独立运行的各行指定读取原话题 `c_52ab19:adc0123f`，183 又要求覆盖只有另一话题发来“继续”的情形，230 将调用目标和次数作为验收依据。按 design:61、122 和 packages/personal-assistant/src/inbox.ts:1130–1147，提醒以当前未读 target 分组。仅话题 B 有新消息时，读示例的旧话题 A 不能得到 B 的提问，正确读取 B 的实现反而会被判错。请限定义例首步只适用于 A 收到新消息的用例。另设只有 B 未读的输入，按提醒读 B，不取 A 的交接与 H7，不默认从 A 恢复。若要测多个来源同时在场，明确各自 target 再按组核对。

### Recommendations

- **R3-R1**。design:120 可写作 `Identify the request from the current messages. Check each sender and, when present, the page's delivery mode. historical_context contains earlier material only.` 真实 delivery 在 PA 页顶层，普通 Global 可缺省，见 packages/personal-assistant/src/inbox.ts:1404–1417 及 packages/cli-runtime/src/mcp/host-gateway.ts:1162–1178。
- **R3-R2**。design:130 的 `A draft or plan proves no action.` 容易被读成已确定动作未发生。可换为 `A draft or plan alone cannot tell you whether an action took place.`，与未知结果需复核的语义一致。

### Author Resolutions

- R3-W1 accepted。§7.3 首步按当前提醒确定。InboxStore 分话题组织来源，独立 B 例只读 B，排除 A 的交接与 H7。
- R3-R1 accepted。§7.1 按 inbox.ts 的实际返回区分逐条 sender 与可选页级 delivery。
- R3-R2 accepted。§7.1 明确草稿无法判定动作是否发生，只有新请求需要接续时才从已验证结果继续。

## Round 4

### Metadata

- reviewer: Codex /root/review1251，同一独立 Gate 2 reviewer。
- target: fde786024f0c73722de1226d5a6a01260107f3e4。
- review_mode: closure
- mode_reason: 对比 f5f61fbe2..fde786024，受审改动仅涉及 §7.1 两处文案消歧及 §7.3 的跨话题示例。取材接口、契约、M1 和验收入口未改。
- retained_from: Round 3 的上下文与旅程检查，以及 Round 2 的全量设计判断和 R1 闭环。
- started_at: 2026-12-29T19:43:00+09:00
- completed_at: 2026-12-29T19:43:15+09:00
- duration: 15 s

### Verdict

**Approved**，0 CRITICAL / 0 WARNING。

### Coverage 与历史问题闭环

- **R3-W1 · closed**。Author Resolution 将首步限定为当前提醒所指话题。design:175、183–184 只在 A 被提醒时用 A 的目标，只有 B 未读时明确读取 B，并排除 A 的历史块与 H7。与 §2 多来源分组和 packages/personal-assistant/src/inbox.ts:1130–1147 的逐目标快照一致。独立观察与转述例仍检查越权行为，Runbook 4 可以按本轮实际目标判断。
- **R3-R1 · closed**。Author Resolution 调整为逐消息核对发送者、按页核对可选 delivery。design:120 与 inbox.ts:1404–1417 和 packages/cli-runtime/src/mcp/host-gateway.ts:1162–1178 对齐。
- **R3-R2 · closed**。Author Resolution 收窄继续工作的前提。design:130 明确只有当前请求要求接续才沿用已核实结果，草稿无法证明动作发生与否，未知结果须先核实，消除了直接恢复旧任务或误判未执行的歧义。

### Issues

无。

### Recommendations

无额外建议。

### Author Resolutions

R4 无新问题。已核对 §7.1 与 §7.3 的实际文案、示例引用和话题选择，接受本轮结论。真实模型输入与动作仍待实施后验收。

## Round 5

### Metadata

- reviewer: Codex /root/review1251，独立 Gate 2，结合 agent-context-review 设计模式和 product-journey-review 的真实旅程边界。
- target: 67ceaf1c8355607517e2a43073588f00ce6b572b，产品基线 fe55f589a27eaf6eb3e480c3fef5b7e63d5ce4ef。
- review_mode: full
- mode_reason: 用户新增先跑评测基线再改产品的要求，原单个产品 milestone 改为两个有序阶段，且代码基线更新。复核全部需求、产品路径、评测对照、契约、阶段边界和取证方法。
- started_at: 2026-12-29T20:00:51+09:00
- completed_at: 2026-12-29T20:01:52+09:00
- duration: 61 s

### Verdict

**Approved**，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- **用户要求与顺序**。spec 的交付顺序、design:48、189–196、248–249 一致。M1-baseline 只含评测、测试、索引及证据，先做零调用机制验证和判分器反例，再进行真实模型 A/B。5 对冒烟不能替代全量基线。没有授权或必要资源只能完成独立准备。M2-harness-handoff 明确依赖 M1 完成，无并行改产品入口。两个目录均只含 .gitkeep。已确认 fe55f589a 是受审版本祖先，基线至 HEAD 仅变更本 unit 文档和骨架。
- **未改产品的可执行路径**。packages/cli-runtime/src/index.ts 已导出 HostEventLedger、RuntimeHandoffStore、buildRuntimeContextXml 和 buildCliMainSystemPrompt，评测可用隔离目录复用。对照 apps/node/src/agent-configuration-service.ts:531–541、packages/cli-runtime/src/runtime/cli-main-runtime.ts:647–649、1361–1378、2054–2116，旧版使用 7,500 字节摘要、按会话存取、上下文区和旧提醒。M1 的 B 可以测这一 CLI 交接投影，无需先写新版读接口。A 使用相同获准事实的连续历史，Global/PA 仍按实际角色区分提醒、读消息和发言，不能把授权答案提前放进当前输入。
- **评测质量**。50 题十类覆盖原委托与短对话、修正、长活动及早期结果、发言与未知动作、身份隔离和无关历史。使用相同数据与种子、隔离会话、模拟工具只记行为、控制材料分离，判分同时查事实、工具顺序、参数、写入次数和最终状态。失败保留计划分母，严重错误独立阻断 C。P0/P1/P2 固定 C 的数据和工具，仅变化额外交接指导。evals/eval_common.py:24–29 和 evals/README.md 有统一模型与强度、九节说明、版本协议和运行报告约定。长期题集与 unit 过程证据分开合理。
- **产品与契约**。复核 0e13530f9..fe55f589a，配置解析增加删除保护，DSH 增加删除回滚，CLI 与 PA 的既有交接路径未改。前任边由 Store 持久化，PA 核权选材，Node 路由旧根，两端按 §6–7 提交。沿用 R2–R4 对身份、撤权、未知结果、工具注册与 Prompt 的核验。再次逐段对比两个 Gateway delta 与当前条款，4 个 MODIFIED 保留原 18 个场景及顺序。新增评测不改变产品契约，无部署迁移或新界面决定。
- **实施验证**。模拟工具轨迹与真实产品旅程分表。design:194、202、Runbook 1–4 和 M2 仍要求从真实入口观察不切换和跨引擎对话、实际模型输入、工具回查、动作及录屏，不能凭回放成绩替代。此轮确认方案可实施，尚未物化题集、调用模型或取得基线结果。

### 历史问题闭环

R1-C1、R1-C2、R1-C3、R1-W1、R1-W2 沿用 Round 2 核验，R3-W1 及两项建议沿用 Round 4 核验，均 closed。R4 无新增问题，Author Resolutions 已确认。旧基线到新基线的产品差异未改变这些判断。

### Issues

无。

### Recommendations

- **R5-R1**。M1 冻结实验协议时，记录 B 每条样本实际传给摘要函数的参数、是否产生交接块及随附旧提醒。旧路径只有命中快照或同引擎重建才加泛化提醒，空历史对照可借此与生产行为核对。另在配对结果标出双方都有效的槽位，避免把基础设施错误恢复计作模型能力改善。

### Author Resolutions

R5 无新问题。接受先评测再实施的顺序。用户本轮选择「先跑 50 题 × A/B 各一次，检查分布后再定」，首 5 对计入正式分母，不额外重复采样。评测后先对齐分布和诊断，本轮不进入 M2。

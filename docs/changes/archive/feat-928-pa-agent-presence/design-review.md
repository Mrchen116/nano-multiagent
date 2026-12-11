# feat-928 Design Review

## Round 1

- reviewer: change-design-reviewer（独立 Gate 2 审查者，未参与 spec / design 写作；同轮以设计模式加载 agent-context-review）
- target: `docs/changes/feat-928-pa-agent-presence/`（`spec.md`、`design.md`、`specs/gateway/personal-agent.md`、`specs/im/personal-agent.md`、`M1-pa-presence-query/.gitkeep`），分支 `unit/feat-928-pa-agent-presence`，基线提交 `d0b9a6eb8`，unit 目录为未跟踪工作区内容
- review_mode: full
- mode_reason: R1 首轮审查，需完整覆盖现状断言、设计决定、用户约束、delta-spec、milestone 与审查安排
- started_at: 2026-12-11T00:33:36+00:00
- completed_at: 2026-12-11T00:38:39+00:00
- duration: 5m03s

### Verdict

**Issues Found** — CRITICAL: 2，WARNING: 2。

方案的落点、职责划分和契约改法基本可行，但证据安排预先把模型理解和跨进程旅程降级为受控 provider 加 `product.call` 手写桩，不足以在设计阶段放行；delta 的“不含模型名”条款过宽；在线输入来源与界面不同而未记录。

### Coverage 与证据

亲自打开的文件：

- 流程与能力：`/agent/repos/dev-workflow-skills/skills/change-design-reviewer/SKILL.md`、`references/report.md`、`skills/agent-context-review/SKILL.md`、`docs/development/agent-context-engineering.md`、`docs/development/skill-composition.md`、`docs/development/change-workflow.md`（关键旅程录屏）；本仓 `docs/development/agent-context-engineering.md`、`docs/development/change-workflow.md`（五端矩阵、随包 Skill 同步、阶段 4）、`docs/development/journey-recording.md`、`docs/development/e2e-critical-paths.md`、`docs/development/llm-integration.md`（真实模型任务入口，第 92 行）、`.claude/skills/prod-fleet-deploy/SKILL.md`（发布顺序）。
- 审查对象：上列五个文件全部读完。
- 代码：`apps/im-server/src/personal-agent-management.ts`（`list` 第 555–594 行、`get` 第 599–657 行）、`apps/im-server/src/agent-health.ts`（全文）、`apps/im-server/src/agent-settings.ts`（`settingsConnection` 第 25–30 行）、`apps/im-server/src/gateway.ts`（`disconnect` 第 196–206 行、订阅补发 presence 第 476–508 行、`node.heartbeat` 第 760–763 行）、`apps/im-server/src/contacts.ts` 第 14 行、`apps/im-server/src/control-routes.ts` 第 415–444 行、`packages/product-contracts/src/agent-health.ts`（全文）、`packages/product-contracts/src/im-gateway-results.ts`（全文）、`packages/product-contracts/src/im-chat-frames.ts` 第 150–193 行、`packages/channels/src/index.ts` 第 270–290 行、`packages/personal-assistant/src/personal-assistant.ts` 第 70–77、460–466 行、`packages/dsh-integration/src/personal-security.ts` 第 655–691 行、`packages/personal-assistant/assets/personal-skills/nano-agent-management/SKILL.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 第 60 行、`src/IM/frontend/src/features/chat/components/avatar.tsx`。
- 测试：`apps/im-server/tests/personal-agent-management.test.ts` 第 1–150 行、`packages/dsh-integration/tests/agent-management-context.test.ts`（全文）。
- Current spec：`docs/specs/gateway/personal-agent.md` 第 340–354 行、`docs/specs/im/personal-agent.md` 第 149–163 行。

**现状断言核对。**

- `list` 的 `node_online` 与 `get` 的 `node.online` 都只来自 `settingsConnection`，文件内没有任何 health 读取：属实。
- `resolveRecipientDeliveryStatus` 在节点非 online 时给 `offline_queued`，online 且 degraded 时给 `degraded` 和类别，缺失类别时回退 `execution_failed`：属实。注意它读的是 `nodes.status`，不是 `settingsConnection`。
- `projectAgentHealthForViewer(…, true)` 会带出 `failed_model`、`last_failure_turn_id`、`detail`；`projectFailureNoticeForPeerAgent` 只带类别和 `failed_at`：属实。设计选择不复用主人投影是正确的。
- `resolveAgentPresenceStatus` 的语义与设计一致；Web 头像通过 `avatar.tsx` 第 15 行调用它：属实。
- 小偏差：`spec.md` 说常驻工具说明“只要求说明电脑离线”，实际 `agent_management` 的 description 没有任何在线或离线说法，只有 Skill 第 12、18 行提到在线状态和离线。这不影响方案，因为设计本来就要在两处补规则。
- `checkGatewayReply` 用的是非 strict 的 `z.object`：违反 refine 的回执会被拒绝，未知键会被忽略。`channels` 校验后 resolve 的是原始 frame（`index.ts` 第 280–289 行），`personal-assistant.ts` 第 76 行把原始 `response.payload.result` 交给工具，所以未声明的键会原样进入模型上下文。见 R1-R1。

**设计决定。** 以下决定合理：

- 新增必填 `presence`，仅 degraded 时附 `failure_category`。
- 保留 `node_online`、`node.online` 的原义，因为离线只读和写入闸门仍依赖它们。
- 不复用 `recipient_status` 或 `offline_queued`，因为查看不是发送。
- 不改 `update`、`get_role`、`update_role`。
- 常驻说明写短规则，六句人话放进按需 Skill。

职责落在 IM 的 `PersonalAgentManagement`，合并逻辑复用 product-contracts 的纯函数，节点侧只改工具说明，没有新增依赖方向，符合 `AGENTS.md` 的包边界。refine 写成“degraded 必须带类别、online 和 offline 不得带类别”，能被 `checkGatewayReply` 机械拒绝。唯一未收口的决定是在线输入来源，见 R1-W2。

**用户约束。**

- 离线优先于运行异常、运行异常优先于在线：已覆盖。
- 脱敏只到类别：已覆盖，但措辞过宽，见 R1-W1。
- 不碰 feat-730：已核实，`docs/changes/feat-730-message-replies/` 无改动，本分支只多出本 unit 目录。
- 三类回归测试：IM fixture 测试落点正确。现有 `call()` 走真实 `handle()` 和真实 `checkGatewayReply`，能机械拦住状态与字段回归。

**delta-spec。** 两份 delta 的锚点与 canonical 标题逐字一致，MODIFIED 都写了整条 Requirement。

- gateway：首个 Scenario 原 THEN 中“离线时如实说明…离线只读信息”已移入新的 AND，没有丢失；其余两个 Scenario 与现行逐字一致。
- im：首个 Scenario 把“在线状态”替换为“电脑是否仍连接”加 `presence`，保留了 ROLE.md 离线条款；另两个 Scenario 逐字一致。
- 我按一种同样满足目标的实现做了对照：正常返回 `default_model`、`model_fallbacks`、`capabilities.models`。delta 的“不包含模型名”会把它误判为回归，见 R1-W1。

**milestone。** 单个 M1、并行组 1、范围与文件清单闭合，归并 area 已写明，`M1-pa-presence-query/.gitkeep` 存在。`[worker]` 的机械退出条件可执行，`[reviewer]` 的行为条件需要真实模型证据，见 R1-C1。

**五端矩阵、原型、部署提示词。**

- 五端矩阵：Web、Desktop、iOS 填 `platform-exempt` 成立，因为本次改动不触达客户端协议、事件或界面，只改 IM 与节点之间的 `pa.agent.management` 结果。Node 填 `shared` 成立，因为工具说明在三系统共用，无按操作系统分叉的代码。
- 原型：没有需要视觉或交互对齐的设计决定，不需要 `prototype.html`。
- 部署提示词：`agent_health` 表已存在，无一次性迁移，不需要 `deployment-prompt.md`。

**审查安排与 Agent Context（设计模式）。**

- 消费者是根主 PA，常驻工具说明、按需 Skill、工具结果、手册四个 surface 的生命周期描述清楚。
- 模型可见样例能支持预期说法：`presence: "degraded"` 加 `failure_category: "auth_failed"`，由 Skill 映射为“运行异常，模型凭据失效或无权限”。
- `node_online: true` 与 `presence: "degraded"` 同时出现时，必须靠工具说明讲明 `node_online` 只表示电脑是否连着，设计已列入。
- 缓存前缀风险已沿用现有断言。
- 问题在验证方法，见 R1-C1、R1-C2。
- 录屏：本次改变了聊天中可见的 Agent 回答，录 1 条关键旅程与影响相称；但“无凭据即以出站请求替代”的豁免属于 R1-C1。

### 历史问题闭环

无（R1）。

### Issues

#### R1-C1 [CRITICAL] 模型理解证据预先降级为受控 provider 与手写 `product.call` 桩，真实模型端到端证据被事先豁免

- **位置**：`design.md` 的「本次审查安排」唯一一行，以及「关键旅程录屏」中“若实施结束时仍然没有凭据，按客观限制豁免录屏，替代证据是运行时发往模型端点的出站请求原件”。另见 Runbook「Review 驱动方式」「验收前置：无额外账号或密钥」，以及 M1 `[reviewer]` 退出标准中“说明为运行异常并带失败类别”。
- **证据**：
  - 本次改动新增工具返回状态字段（`presence`、`failure_category`），并修改行为引导 Skill 的决策逻辑：degraded 不得说成在线，离线覆盖历史异常。
  - agent-context-review 规定，这类改动的实施审查“默认必须取得代表性真实模型的端到端交互证据，不得…以单测、受控桩或静态投影豁免”。受控 provider 的出站输入只能证明纯格式、序列化或缓存前缀问题；缺少真实模型证据时须返回 `Blocked (Inconclusive)`。
  - 设计指定的证据装配就是 `agent-management-context.test.ts`：本地 recording provider，加上第 80–98 行 `client.rpc.handle('product.call', …)` 返回的手写结果。这正是受控桩。
  - 本仓 `change-workflow.md` 第 81 行规定，收费凭据限制只豁免对应的上游实调，不得打包豁免本地隔离端到端路径。`llm-integration.md` 第 92 行与 `journey-recording.md` 第 19 行给出了真实模型入口 `e2e-up.sh --profile daily`，涉及 Agent 行为时用该现场的真实模型。
  - “本云环境暂无主人凭据”是当前执行环境的限制，不能把它写成设计层面的替代证据。
- **未修后果**：spec 的四个 Scenario 都以“主 PA 把它说明为…”验收，属于模型行为。按现方案实施后，只能拿到“请求里有字段”的证据，主 PA 是否真把 degraded 说成运行异常始终未被观察。agent-context-review 届时只能返回 inconclusive，或被迫拿桩证据放行，二者都会让 Gate 3 实质走偏。
- **修订方向**：
  - 在审查安排中写明：实施审查须在隔离 `--profile daily` 现场用代表性真实模型，从主人与主 PA 的私聊发起三类询问（单个查看与一次列表），记录模型和版本、请求 locator、回复与 Work 轨迹。
  - 在验收前置中写明三态的造法，例如停掉某节点得到离线，配置失效凭据得到 `auth_failed` 的 degraded，以及所需测试模型凭据从何处提供。
  - 写明凭据缺失时 Context 结论为 inconclusive，并阻断 Approved 与归档，而不是以出站请求替代。
  - 亲读出站请求保留为必要的补充步骤，不作替代。录屏豁免条件同步改写。

#### R1-C2 [CRITICAL] 跨进程用户旅程没有安排 product-journey-review，模型输入证据也不来自真实 IM 输出链

- **位置**：`design.md` 的「本次审查安排」（只选了 `change-code-review` 加 `agent-context-review`），以及「Runbook for Reviewer」中的“不启动产品 Web 栈”。
- **证据**：
  - 用户目标是一条跨进程旅程：主人在聊天里提问，经 IM 中继到节点，DSH 根会话调用 `agent_management`，PA 经 `pa.agent.management` 请求 IM，IM 的 `PersonalAgentManagement.handle` 返回结果，节点上 `checkGatewayReply` 校验，结果原样交给模型，最后回复出现在聊天里。
  - 设计的两个证据 seam 互不相连。IM fixture 测试只覆盖 `handle()` 加契约。上下文测试的工具结果完全由第 80–98 行手写桩决定，与 IM 实际产出无关。其中“出站请求不含植入的模型名与原文”在桩上是同义反复：桩不写就不会出现。
  - 由于 `checkGatewayReply` 不剥离未知键，且 `personal-assistant.ts` 第 76 行原样转交 `payload.result`，模型实际看到的结果文本只有真实链路才能确定。
  - `skill-composition.md` 规定，跨进程用户旅程默认需要真实产物端到端证据，不能降级为内部 RPC 桩。`e2e-critical-paths.md` 第 7 行说明本仓已有真 IM、真 Node/DSH 加本地 recording provider 的全栈路径，不需要模型账号。所以没有凭据不能成为改用桩的理由。
- **未修后果**：IM 产出与模型实际收到之间的整段接线没有任何证据，包括新契约在节点侧的校验、字段是否原样进入上下文、离线时类别是否确实缺席。对“主人从聊天入口得到一致回答”这一目标，也没有从真实入口出发的判断方法。
- **修订方向**：
  - 增加 `product-journey-review` 编组，可与 R1-C1 共用同一 daily 现场和录屏，从真实 Web 入口覆盖三态与同列表混合三态。
  - 审查者读取的出站请求改为来自该真实栈，即真实 IM 输出经节点进入的工具结果。
  - `agent-management-context.test.ts` 保留为说明文字、Skill 正文与缓存前缀的机械回归，不作为模型输入的验收证据。

#### R1-W1 [WARNING] delta 写成“不含模型名”，会把 list/get 的正常配置字段误判为回归

- **位置**：
  - `specs/im/personal-agent.md` 首个 Scenario 第 3 个 AND：“该结果不包含模型名、上游报错原文、内部轮次、连续失败次数或失败时间”。
  - `specs/gateway/personal-agent.md` 首个 Scenario 第 2 个 AND：“查询结果只提供该失败类别，不提供模型名…”。
  - `spec.md`「主人询问运行异常原因」：“这次查看没有把模型名…交给主 PA”。
- **证据**：
  - `list` 现返回 `default_model`（`personal-agent-management.ts` 第 587 行）。
  - `get` 的 `agent` 含 `default_model`、`model_fallbacks`，`capabilities.models[].name` 也含模型名（第 91–92、156 行，契约 `im-gateway-results.ts` 第 171、185–186、199–200 行）。
  - 同一 Scenario 还要求返回“常规配置”。设计正文其实写得准确：“不含 `failed_model`、`detail`、轮次、次数、失败时间”，只是 delta 没有跟上。
- **未修后果**：归并后 canonical spec 自相矛盾。代码审查或后续 unit 依字面会认为返回 `default_model` 违约，或去删除仍需要的配置字段。真实场景里 `failed_model` 往往就是 `default_model`，“出站请求不含植入模型名”的断言也容易被写成错误形式。
- **修订方向**：三处统一收窄为“不包含失败记录中的模型名（`failed_model`）、上游报错原文（`detail`）、内部轮次、连续失败次数或失败时间”，并写明常规配置中的模型字段不受影响。

#### R1-W2 [WARNING] `presence` 的节点输入与界面来源不同，设计却声称与界面一致，且没有记录这一取舍

- **位置**：`design.md`「可复用能力」第 1 条、「接口与数据流」计算第 1–2 步（`connected = Boolean(settingsConnection(...))`）、「架构总览」“用界面同一函数得到 `presence`”。
- **证据**：
  - 界面三态的输入是持久化的 `nodes.status`：`contacts.ts` 第 14 行、`control-routes.ts` 第 418 行、WS 订阅补发 `gateway.ts` 第 486–504 行，前端 `avatar.tsx` 把它交给 `resolveAgentPresenceStatus`。发消息回执同样读 `n.status`（`agent-health.ts` 第 255 行）。
  - 设计改用 `settingsConnection`，即内存连接、socket `readyState === 1` 且 `gateway.valid()` 绑定有效。
  - `nodes.status` 只在当前连接 `disconnect()` 时写为 offline（`gateway.ts` 第 203 行），IM 启动时不重置，也没有心跳超时清扫。连接持有者被替换或绑定代际失效时，两者也可能不同。
  - 机制已由代码确认；实际发生频率限于状态行陈旧等边缘情况，属 PLAUSIBLE。
- **未修后果**：用户的明确约束是“不要让 PA 看到和界面不一致的状态”。例如 IM 重启期间节点断开后，界面仍是绿点，主 PA 却说离线；或者反过来。设计的“同一函数”表述会让实施者和代码审查都以为一致性已被保证，fixture 同时设置两者也测不出差异。
- **修订方向**：在关键决策中明确选定输入来源及理由。建议保留实时连接，与 `node_online` 和写入闸门一致，同时记录界面 `nodes.status` 可能滞后的已知差异及不在本 unit 修复的边界。若改用 `nodes.status`，需说明与 `node_online` 并存时的语义。delta 中的“电脑未连接”同步写清所指。

### Recommendations

- **R1-R1** 「风险与回退」中“契约精炼不包含这些键”不构成泄露防线：`z.object` 非 strict，节点原样转交结果，`failed_model`、`detail` 等多余键既不会被拒绝也不会被剥离。真正的机械防线是 IM fixture 测试中的字段缺席断言，建议改写该句。若想在契约层也拦住，可在 list 项与 `node` 上对 `failed_model`、`detail`、`last_failure_turn_id`、`consecutive_failures`、`last_failure_at` 声明 `z.never().optional()`。
- **R1-R2** 版本错配一句写成“旧节点若先于 IM 升级…按同一版本发布即可避免”，表述不准。实际风险是新节点先于 IM 升级：新契约要求 `presence`，旧 IM 不给，查看失败。IM 先升级则旧节点忽略新键，没有问题。生产顺序已是 IM → Gateway（`prod-fleet-deploy` 不变量），建议直接写明“IM 先于节点发布”。
- **R1-R3** gateway delta 中“不在主人以外的会话转述”对“主人本人在群聊中问主 PA”的情形含义不清：主人在场，但其他成员可见。建议写成按受众判断，例如“仅在只有主人可见的会话中说明运行异常与类别”或其他明确规则，避免实施与审查各自解读。

### Author Resolutions

- **R1-C1**：采纳。审查安排改为 daily 现场的真实模型回合；没有凭据时结论为 inconclusive，并阻断 Approved 与归档。夹具出站请求不再作为替代。录屏同一现场，录不成则不放行。
- **R1-C2**：采纳。同一编组加入 `product-journey-review`。模型读到的 list/get 必须来自真实 IM 经节点校验后的结果。`agent-management-context.test.ts` 只守卫说明、Skill 和缓存前缀。
- **R1-W1**：采纳。spec 与两份 delta 收窄为失败记录中的模型名、原文、轮次、次数和失败时间；常规配置里的默认模型、备用模型和能力目录保持可查看。测试标记字符串不得与 `default_model` 相同。
- **R1-W2**：采纳并选定 `nodes.status`（缺失视为离线），与界面头像和发送回执相同。`settingsConnection` 只保留为实时读写布尔。差异和“本 unit 不改状态维护”写进关键决策与 IM delta。
- **R1-R1**：采纳。禁止键在契约上声明为不可出现，fixture 再断言缺席。风险段已改写。
- **R1-R2**：采纳。风险改为“新节点先于 IM 升级才会让查看失败；生产顺序是 IM 先于节点”。
- **R1-R3**：采纳。只在只有主人能看见的会话里说明运行异常和类别；还有其他人时不在该会话转述。

## Round 2

- reviewer: change-design-reviewer（Gate 2 接手复审者；未参与 spec / design 写作，也未参与 Round 1。原审查者是 `bc-4beb35ef-4172-5be0-9cb8-e46f00764259`，后续通道失败，由本轮接手。历史报告即本文件 Round 1 与 Author Resolutions）
- target: `docs/changes/feat-928-pa-agent-presence/`（修订后的 `spec.md`、`design.md`、`specs/gateway/personal-agent.md`、`specs/im/personal-agent.md`），分支 `unit/feat-928-pa-agent-presence`；对照 `docs/specs/gateway/personal-agent.md`、`docs/specs/im/personal-agent.md` 的同名 Requirement，以及 `apps/im-server/src/contacts.ts`、`control-routes.ts`、`gateway.ts`、`personal-agent-management.ts`、`agent-settings.ts`、`agent-health.ts`
- review_mode: delta
- mode_reason: 相对 Round 1，实质变化有界：审查证据方法、`presence` 的节点输入、失败字段措辞、禁止键、发布顺序和受众规则。需求目标、包边界、milestone 文件范围和未点名的决定没有变。本轮核对了这些改动及其波及（`nodes.status` 与实时连接、delta 会不会把 `default_model` 判成回归、审查安排是否仍用夹具出站请求预豁免）。其余现状与架构结论 `retained_from: Round 1`，因为抽查它们所依赖的代码与 Round 1 记录一致。证据足够，不用 full
- started_at: 2026-12-11T00:42:00+00:00
- completed_at: 2026-12-11T00:56:00+00:00
- duration: 14m00s

### Verdict

**Approved** — CRITICAL: 0，WARNING: 0。

Round 1 的两条阻断和两条警告已经收口，三条建议也写进了设计和 delta。按一种同样满足目标的实现核对，正常返回 `default_model`、`model_fallbacks` 和能力目录里的模型名不会被判成回归。`presence` 明确改用 `nodes.status`，并写明了与实时连接的差异。审查安排不再用夹具出站请求代替真实模型或真实旅程。实施尚未开始，本轮不把尚不存在的 daily 现场或录屏当成失败。

### Coverage 与证据

`retained_from: Round 1`。包边界、职责落在 IM 的 `PersonalAgentManagement`、复用 `resolveAgentPresenceStatus`、不改 `update` / `get_role` / `update_role`、五端矩阵、不需要原型、不需要部署提示词、以及 feat-730 不在本 unit 内，这些结论没有被本轮改动推翻。本轮抽查：`git status` 只有未跟踪的本 unit 目录；`resolveAgentPresenceStatus` 仍是「空状态返回 null、非 online 为 offline、online 且 degraded 为 degraded」；`list` / `get` 的 `node_online` / `node.online` 仍只来自 `settingsConnection`；`checkGatewayReply` 校验失败会拒绝回执，成功时 channels 仍 resolve 原始 frame。

本轮展开的变化和波及：

- **证据方法。** 「本次审查安排」改为同一 daily 现场的 `product-journey-review`、`agent-context-review` 和 `change-code-review`。主人从 Web 私聊询问三态并做一次混合列表；审查者亲读该现场的模型请求、回复和 `.e2e-daily.json`；list/get 必须是真实 IM 经节点校验后的正文。没有凭据时结论为 inconclusive，并阻断 Approved 与归档。`agent-management-context.test.ts` 只回归说明、Skill 和缓存前缀。录屏同一现场，录不成则不放行，不用夹具请求替代。Runbook 写了三态造法，失败模型名必须不同于 `default_model`。设计模式判断：方案阶段还没有运行中的请求，不要求提前跑 daily；计划里的入口、身份和要读的原件足以在实施后判断，没有把模型理解或跨进程旅程降级成桩。
- **`presence` 输入。** 关键决策、数据流第 1–2 步和 IM delta 都改用 `nodes.status`，空值先收成 `offline` 再调用合并函数。聊天联系人（`contacts.ts` 的 `COALESCE(n.status,'offline')`）、设置列表（`control-routes.ts` 助手列表的 `n.status`）、订阅补发（`gateway.ts` 的 `COALESCE(n.status,'offline')`）和发送回执（`resolveRecipientDeliveryStatus`）用的是同一列。`settingsConnection` 仍只回答此刻能否读取或写入。设计写明 IM 重启后状态记录可能仍是上次的 online，而 socket 已经没有；本 unit 不改写入时机。`node_online` 与 `presence` 可以短暂不一致，工具说明要求向主人报告 `presence`。
- **delta 与脱敏。** 两份 delta 的 Requirement 标题与 canonical 逐字一致。gateway、im 各自未改的两个 Scenario 与现行逐字一致。查看 Scenario 收窄为「该次失败记录中的模型名」，并写明默认模型、备用模型和能力目录仍可查看。`spec.md` 同一 Scenario 同步。对照实现：list 仍返回 `default_model`（`personal-agent-management.ts`），get 的配置和 `capabilities.models[].name` 仍带模型名。这套返回满足新 AND，不会被判成回归。
- **禁止键、发布顺序、受众。** 风险段改为在 list 项和 get 的 `node` 上声明 `failed_model`、`detail`、`last_failure_turn_id`、`consecutive_failures`、`last_failure_at` 不可出现，fixture 再用不会撞上 `default_model` 的标记断言缺席。发布顺序改为新节点先于 IM 才会让查看失败，生产顺序是 IM 先于节点（`prod-fleet-deploy` 的依赖顺序是 IM → Gateway）。受众改为只在只有主人能看见的会话里说明运行异常和类别；`spec.md`、gateway delta 和 Skill 表面同一句。
- **milestone。** 仍是单个 M1。退出标准改成 daily 现场观察三态、失败记录字段缺席且默认模型仍在、以及 `nodes.status` 与实时连接不一致时 `presence` 跟随状态记录。上下文测试不再充当三态行为证据。

### 历史问题闭环

- **R1-C1**：Author Resolution 采纳，改为 daily 真实模型，没有凭据则 inconclusive 并阻断归档。本轮证据：`design.md`「本次审查安排」、录屏句、Runbook 和 M1 `[reviewer]` 都要求亲读真实请求与回复；夹具出站请求只被写成不可替代。全文没有剩下「无凭据则用出站请求豁免」的句子。实施尚未开始，不因现场还不存在而保持打开。**closed**。
- **R1-C2**：Author Resolution 采纳，加入 `product-journey-review`，模型输入必须来自真实 IM 经节点进入的结果。本轮证据：审查安排的问题包含「接线是否从真实 IM 的 list/get 进入节点再进入模型请求」，并禁止手写 `product.call` 桩；Runbook 改为启动隔离 daily 栈，不再写「不启动产品 Web 栈」。`agent-management-context.test.ts` 被限制为说明、Skill 和缓存前缀。**closed**。
- **R1-W1**：Author Resolution 采纳，三处收窄为失败记录字段，常规配置模型保持可查看。本轮证据：gateway delta 第二个 AND、im delta 第三个 AND、`spec.md`「主人询问运行异常原因」都同时写了「不提供该次失败记录中的模型名」和「默认模型、备用模型、能力目录仍可查看」。上面的对照实现不会被判成回归。测试标记与 `default_model` 分开，写在 Runbook 和 M1 `[worker]`。**closed**。
- **R1-W2**：Author Resolution 采纳并改用 `nodes.status`。本轮证据：关键决策写明输入、与实时连接的差异，以及本 unit 不改状态维护；数据流用 `nodes.status` 计算 `presence`，用 `settingsConnection` 保留 `node_online`；IM delta 写了缺失视为离线，以及实时连接布尔可以与 `presence` 短暂不一致。聊天、设置列表、订阅补发和发送回执确实读 `nodes.status`。**closed**。
- **R1-R1**：Author Resolution 采纳。本轮证据：风险段不再把「契约精炼不包含这些键」当成泄露防线，改为点名五个禁止键不可出现，并由 fixture 断言缺席。`checkGatewayReply` 在 schema 失败时抛错，channels 会拒绝该回执，所以这些键一旦出现，调用失败而不是原样进入模型。**closed**。
- **R1-R2**：Author Resolution 采纳。本轮证据：风险段写的是新节点先于 IM 升级才会校验失败，生产顺序是 IM 先于节点。这与 `prod-fleet-deploy` 的 IM → Gateway 顺序一致。IM 先升级时，旧 schema 不是 strict，新键不会让校验失败。**closed**。
- **R1-R3**：Author Resolution 采纳。本轮证据：`spec.md` 的非主人 Scenario、gateway delta 的受众 AND，以及设计里 Skill 表面，都写成只在只有主人能看见的会话里说明运行异常和类别；会话里还有其他人时不在该会话转述。**closed**。

### Issues

无。

### Recommendations

- **R2-R1** 关键决策里的「设置页头像」宜收窄。设置列表、聊天联系人和发送回执读 `nodes.status`。设置详情页头像的 HTTP 快照来自 `control-routes.ts` 设置接口的 `node.state`，也就是实时 `settingsConnection`，再交给 `agentPresenceStatus`。断连还没写入 `nodes.status` 时，详情页圆点可以和聊天圆点、以及本设计的 `presence` 不同。本 unit 可以继续对齐聊天和列表；建议写明详情页不在这次对齐范围内，避免以后用详情页圆点把正确实现判成不一致。
- **R2-R2** IM delta 最后一个 AND 仍写「目标电脑在线时同步返回实时能力目录……目标电脑离线时返回离线只读」。同一 Scenario 的上一 AND 已经说明实时连接才表示此刻能否读取，并且可以和 `presence` 不一致。建议把这句改成「实时连接可用时返回实时能力与 `ROLE.md`，不可用时返回离线只读」，归并后就不会被读成按 `nodes.status` 决定能不能读职责。

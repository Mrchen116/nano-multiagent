# feat-907: Global / PA Thread 直交 Worker 协作 — Design Review

## Round 1

### Metadata

- **Reviewer**: independent subagent (`change-design-reviewer` + `agent-context-review` design mode, conversation `d4a216da-0e50-4da2-87e2-e68263b9bf3a`)
- **Review Target**: `docs/changes/feat-907-thread-delegated-workers/` (`spec.md`, `research.md`, `design.md`, `specs/gateway/{global-agent,personal-agent,spec}.md`, `milestones/M1/.gitkeep`) on `unit/feat-907-thread-delegated-workers` @ `997063033`
- **Review Mode**: `full`
- **Mode Reason**: R1 首次 Gate 2 独立设计审查；变更横跨 `product-contracts`、`personal-assistant`、`dsh-integration` 与模型可见上下文/工具/审批边界，需完整核验生产组装入口、架构边界、Agent Context 设计与 delta-spec。
- **started_at**: `2026-12-09T13:49:43+09:00`
- **completed_at**: `2026-12-09T13:57:10+09:00`
- **duration**: `7m 27s`

### Verdict

**Changes Requested (Issues Found)** — `3 CRITICAL` / `3 WARNING` / `4 Recommendations`

> 总体方向（Node 侧 `NodeStore` 持有权威路由与护栏、复用既有 `delegate_worker` + `report-bridge.ts` 私有 Socket MCP、不注 `ROLE.md`/`MEMORY.md`、PA 首版收敛至主人 1:1 私聊、不新增前端 UI 与内核 HTTP 服务）契合 `spec.md` 与 `AGENTS.md` 架构红线。但回源核验生产组装入口、工具裁剪、审批与入站回执链路、OpenUI/短引用投影、逻辑时钟与 delta-spec 后，发现 3 项会直接导致功能失效或安全/状态失真的阻塞级缺口（CRITICAL）及 3 项须在进 M1 前收口的契约/验证缺口（WARNING）。

---

### Coverage 与证据

1. **架构边界与生产组装入口核验**：
   - 核对 `tests/contract/test_runtime_dependency_contract.py`、`apps/node/src/runtime-partitions.ts`、`apps/node/src/main.ts`、`packages/personal-assistant/src/runtime-assembly.ts` 与 `@deepseek-ai/dsh-subagent@0.2.2-rc.5` 公开 exports（`package.json`、`lib/types/index.d.ts`、`src/index.ts`、`src/manager.ts`）。
   - **架构判断（职责与复用）**：
     - 将权威路由表与未答队列放在 `packages/personal-assistant`（共享 `NodeStore` SQLite）、通过 `packages/product-contracts` stdio JSON-RPC 与 `packages/dsh-integration` 协同、复用 `report-bridge.ts` 私有 Unix Socket MCP 桥而非另造本地 HTTP 代理，职责归属清晰、无越界 import、符合 `AGENTS.md` 红线。
     - 核实 `packages/dsh-integration/src/knowledge/runtime.ts:150-155` 与 `document-memory.ts:163`：`KnowledgeRuntime.isWorkWorker(agent)` 对 Global 一级 DSH Worker 天然返回 `true`，`document-memory.ts` 确实跳过 `MEMORY.md` 与 `ROLE.md` 注入，设计声称的「无 `ROLE.md`/`MEMORY.md`」在 DSH 文档记忆层底座成立。
     - 核实 `apps/im-server/src/threads.ts:262-310` 与 `work.ts:325-353`：`conversation.query(action="thread_follow")` 支持在尚无回复的合法主时间线根消息上调用（直聊校验 `threadRootOrFail` 返回 `following: true`，群聊同时建立关注并校验 `is_member && can_write`），可复用为权威校验与群聊跟进入口。
     - 核实多分区路由（`apps/node/src/runtime-partitions.ts:250-292`）：新增 `node -> runtime` RPC 与 `runtime -> node` 通知携带根 `agentId` + `sessionId` 可通过 `resolve()` 与 `validateOrigin()`；但发现 `apps/node/src/main.ts:1226-1231` 逻辑时钟未传 `runBackground: true`（见 `R1-W2`），以及 `ToolSelection.refresh`、`personal-security.ts`、`NanoApproval`、`LocalWorkers.activate`/`stopRoot`、`GlobalAgent` 入站/回执/清理链路存在实质断口（见 `R1-C1`、`R1-C2`、`R1-C3`）。
2. **需求覆盖与用户约束核验**：
   - 对照 `spec.md` Q0–Q3 与 5 个场景：不注 `ROLE.md`/`MEMORY.md`（Q0）、PA 首版仅主人 1:1 私聊直交并拒绝外部群（Q1）、首版不改前端专属状态条（Q2）、停词硬打断与 2 分钟兜底（Q3）在设计目标上全部覆盖；但 OpenUI 卡片出站协议补齐与用户点击卡片 `interaction_reply` 入站回传在当前设计中漏接（见 `R1-C3`）。
   - **原型边界核对**：`spec.md` Q2 已明确首版不新增前端 UI，沿用既有 Thread、OpenUI 卡片与 Work 面板，无待视觉/交互拍板的 UI 设计决定，不生成 `prototype.html` 符合原型边界约定。
   - **一次性部署迁移核对**：新增 SQLite 表随启动 `CREATE TABLE IF NOT EXISTS` 自动建表，无存量迁移与生产演练需求，符合约定。
   - **五端对齐与内置 Skill 同步**：Web/Desktop `shared`、iOS `platform-exempt`（不改 IM HTTP/WS 协议与前端）、Node `native-sync` 准确；同步 `nano-ongoing-work`、`nanoassistant-docs` 且不手改生成的 `nano-interactive-ui` 合理；`cli-skills.ts:154` 提升 `nano-interactive-ui` 优先级可行。
3. **Agent Context 设计模式独立审查（`agent-context-review`）**：
   - 站在 **Global / PA 主 Agent（Root）** 与 **Thread 直交 Worker（DSH + Codex / Claude / Antigravity）** 当轮 LLM 可见输入角度逐条核验 `global-mode.ts`、`personal-security.ts`、`features/intelligent-ui.ts`、`nano-interactive-ui/SKILL.md`、`cli-skills.ts`、`tool-references.ts` 与 `design.md` §4：
     - 发现 PA DSH 直交 Worker 会收到 `personal-security.ts:449-450` 注入的矛盾指令、直交 Worker 加载 `nano-interactive-ui` 后遇到 `send_message` vs `thread_reply` 工具名错配（`R1-C1`）；
     - 发现入站直投文本遗漏 `interaction_reply`/`interaction_contexts`/`reply_to`（`R1-C3`）与群聊可 `@mention` 的短 `sender_id`（`R1-W3`）；
     - 发现 4 个模型侧直交工具 schema、空 `worth_remembering` 约定及 `global-mode.ts:151` 既有矛盾句未收口（`R1-W3`）。
   - 主会话 Prompt Cache Prefix 策略（`delegate_worker` 静态 schema、静态段更新、动态状态走 `inbox(check)`/`read_worker`/唤醒消息）方向正确，实现后需按 Group 1 实测真实出站请求验证。
4. **delta-spec 与文档完整性核验**：
   - 运行 `python3 scripts/docs_check.py` 通过（253 maintained Markdown sources, 75 required routes）。
   - 核对 `specs/gateway/{global-agent,personal-agent,spec}.md` 与 `docs/specs/gateway/{global-agent,personal-agent,spec}.md`：锚定 canonical target 正确、`spec.md` 计数 `26 -> 27` 一致；但发现 `MODIFIED Global 主 Agent 专属产品聊天工具` 意外删去了既有仍适用的 subagent/越权拦截句、未修订 `global-agent.md:434, 455` 与本需求直接冲突的两处既有条款，且 `/stop` 在被移交话题中的回流/确认语义与 `design.md` 存在偏差（见 `R1-W1`）。
5. **审查安排、Runbook 与 M1 退出标准核验**：
   - Group 1（`change-code-review` + `agent-context-review`）与 Group 2（`product-journey-review`）编组与风险相称、不冗余也不缺项；但 Runbook 中「逻辑时钟加速验证 2 分钟兜底」因 `apps/node/src/main.ts` 缺 `runBackground: true` 当前不可执行（见 `R1-W2`），且 Group 1 上下文实测观察点建议补齐 PA DSH 提示词、卡片点击回传与群聊审批请求体（见 `R1-R4`）。

---

### 历史问题闭环

无（R1 首轮审查）。

---

### Issues

#### `R1-C1` [CRITICAL] DSH 直交 Worker 的工具可见性、PA 矛盾提示词与 `NanoApproval` 群聊出站审校链路未闭合

- **具体位置**：
  - `design.md` §现状分析（line 17）、§关键决策 2 & 4（lines 112-113, 133, 136）、§接口与数据流 2.C & 4（lines 231-233, 304-316）
  - 真实代码：`packages/dsh-integration/src/capabilities.ts:102-118, 152-182`、`packages/dsh-integration/src/personal-security.ts:449-450`、`packages/dsh-integration/src/policy/approval.ts:31, 217-325, 448-460`、`packages/dsh-integration/src/policy/codex.ts:33-48`、`packages/dsh-integration/src/policy/classifier.ts:11-45`、`packages/dsh-integration/src/input-source.ts:26-29`、`packages/personal-assistant/assets/skills/nano-interactive-ui/SKILL.md:10, 16`、`@deepseek-ai/dsh-subagent/src/index.ts:465-470`
- **证据**：
  1. **工具会被 `ToolSelection.refresh` 全部裁掉**：当 Agent 配置了显式 `toolAllowlist`（生产 Agent 常态）时，`capabilities.ts:176-181` 仅保留 `selection()` + `fixedTools(mode, 'subagent')`。新增的 4 个 DSH 直交工具（`thread_read`、`thread_reply`、`parent_report`、`thread_handback`）既不在 `toolAllowlist`、也不在 `fixedTools('global', 'subagent')` 和 `nativeDefaults` 中，会被 `agent.ctx.tools.restrict` 直接过滤归零。同时设计未说明如何阻止直交 DSH Worker 派生的 depth-2 子代理/`worker-fork` 继承这 4 个工具，以及 `undelegate`/`handback` 后同会话转普通后台 Worker 时的工具与提示词回收/降级。
  2. **PA DSH 直交 Worker 拿到直接矛盾的提示词**：`personal-security.ts:449-450` 在 PresetScope 对所有 PA `isInternalExecution(agent)` 注入 `nano-personal-agent`，明文声明 *"Ask your parent for conversation facts or source-policy changes and return findings, drafts and evidence to it. Only the bound root PA queries product conversations, delivers public replies or represents the owner."* `design.md` 涉及范围与 M1 范围均遗漏 `personal-security.ts`。此外 `nano-interactive-ui/SKILL.md`（生成产物不修改）第 10、16 行均要求调用 `send_message(target, interactive)`，而直交 Worker 仅有无 `target` 的 `thread_reply`，设计未在直交指令与 `intelligent-ui.ts` 中写明该工具名映射。
  3. **`NanoApproval` 会误拦非发信直交工具且未闭合群聊 `thread_reply` 审核数据流**：
     - `approval.ts:31` 的 `safeTools` 不含 `thread_read`、`parent_report`、`thread_handback`，DSH 直交 Worker 每次调用它们都会被送入审批分类器（`!policy.enabled` 时直接被拒）；
     - `approval.ts:311-314` 仅对 `exec.name === 'send_message'` 调用 `send_message.context` 并做 `recipient.kind === 'owner'` 免审，而 `thread_reply` 既不叫 `send_message` 也无 `target` 参数；
     - `design.md:136` 声称把「`dispatchCtx` + 当前被移交 Thread 最近消息窗口 + `messageContext` + 待发 `thread_reply` 完整载荷」交给分类器，但现网 `ApprovalReviewRequest`（`policy/types.ts:10-18`）、`CodexApproval.review`（`codex.ts:33-48`）和 `classify`（`classifier.ts:11-45`）并无独立 Thread 消息窗口证据通道。更关键的是：DSH 侧经 `ctx.subagents.prompt` 投递的消息由 `@deepseek-ai/dsh-subagent/src/index.ts:465-470` 固定写入 `source = { kind: 'user', rpcId }`（无 `actorId`/`channel`/`messageId`），`input-source.ts:26-29` 的 `isHumanSource()` 返回 `false`（且群内其他 Agent/系统消息也会被标为 `kind: 'user'`）；外部 CLI 侧若沿用 `approval.ts:448-460` 的 `checkWorkerEvidence` 监控 `retainInstructions(root)`，主时间线一有新消息就会触发 `worker_evidence_changed` 误拒。同时未说明 Global `!policy.enabled`（手动审批）下非本人群聊 `thread_reply` 的 fail-closed 行为（应与 Global `send_message` 保持一致）。
- **未修后果**：带 `toolAllowlist` 的生产 Agent 无法在 DSH 直交 Worker 中使用任何 Thread 工具；PA 主人私聊 DSH Worker 被系统提示禁止发言；DSH Worker 读 Thread/报进展会被审批拦截；Global 群聊多轮直交回复会因缺少带可信来源的 Thread 证据或 `worker_evidence_changed` 持续误拒或漏审。
- **修订要求**：
  1. 在 `design.md` 明确 `capabilities.ts` 对活跃直交一级 DSH Worker（`globalWorkRole === 'worker'` 且 `workers.isThreadDelegated(agent.id)`）的 4 工具放行与 depth-2/fork 隔离规则，以及在 `startActivation` 前落盘直交标记、在 `undelegate`/`handback` 释放后刷新限制与冷恢复降级回普通 Worker 提示词的完整链路；
  2. 将 `personal-security.ts` 纳入改动范围，为 PA 直交 Worker 替换/消歧 `nano-personal-agent` 冲突段，并在直交 Worker 指令及 `intelligent-ui.ts` 中显式说明「`nano-interactive-ui` 中提到的 `send_message` 在本模式下一律改为无 `target` 的 `thread_reply(interactive={ source })`」；
  3. 明确 `NanoApproval` 完整方案：将 `thread_read`/`parent_report`/`thread_handback` 纳入 `safeTools`；为 DSH 与外部 CLI 的 `thread_reply` 统一提供宿主解析 `send_message.context(target=binding.threadTarget)`（本人私聊免审，`!policy.enabled` 时非本人群聊 fail-closed 返回 `manual_required` 拒绝，与 Global `send_message` 一致）；明确群聊 `thread_reply` 审核上下文如何携带**保留真实发送者身份（`user`/`agent`/`system`）的当前 Thread 有界消息窗口 + 初始派发授权**进入 `CodexApproval` / `CcApproval` / `classify`（不把 Agent/系统消息升格为人类授权，且不被无关主时间线消息触发 `worker_evidence_changed` 误杀）。

---

#### `R1-C2` [CRITICAL] 外部 CLI 跨轮续跑的审批上下文漂移 + `GlobalAgent` 入站回执、PA 双路去重与全生命周期清理未闭合

- **具体位置**：
  - `design.md` §现状分析（lines 16-17）、§关键决策 1, 2, 4, 5（lines 100-145）、§接口与数据流 2（lines 204-230）
  - 真实代码：`packages/dsh-integration/src/local-workers/manager.ts:810-848, 1068-1082, 1176-1206`、`packages/dsh-integration/src/policy/approval.ts:329-402`、`packages/dsh-integration/src/index.ts:1312-1327`、`packages/personal-assistant/src/global-agent.ts:210-222, 256-278, 356-384, 904-972`、`packages/personal-assistant/src/store.ts:258-291`
- **证据**：
  1. **外部 CLI 第 2+ 轮 `worker.thread.deliver` 会污染 `WorkerApprovals` 交互身份**：`manager.ts:1068-1082` 在外部 CLI 回合结束后自动 `close()` 进程；后续用户消息通过 `worker.thread.deliver` 唤醒时需再次 `activate()`，后者调用 `createWorkerDispatchContext(root, ...)`（`approval.ts:329-360`），读取的是 **`root.session.snapshotEvents().findLast(turn/start)`**！一旦期间主 Agent 执行过一次 `heartbeat`、`schedule`、`proactive_review` 或 `external_event` 回合，`dispatchCtx.interactive` 即变为 `false`（甚至 `externalEvent = true`），导致直交 CLI Worker 后续由真人触发的工具权限请求全部静默 `deny` 而不再弹出主人审批卡（违反 `spec.md` 场景 5「工具权限审批仍独立弹出由主人确认，不依赖主 Agent 空闲」）。同时，冷根会话收到 `worker.thread.deliver` 时，DSH（`dsh-subagent/src/manager.ts:635-639`）与 CLI（`activate`）均依赖活着的 `root` `Agent`，设计未明示先 `await this.agent(sessionId)` 保证根驻留。
  2. **主时间线 `/stop`（`session.cancel` → `workers.stopRoot`）会静音杀死直交 CLI Worker 并制造僵尸移交**：`dsh-integration/src/index.ts:1315` 调用 `workers.stopRoot(sessionId)`，`manager.ts:1180, 1197-1203` 会先 `this.muted.add(id)` 再 `close(id)`，导致 `onEnd` 被静音、不会发出 `worker.thread.terminated`，Node 侧 SQLite 中的 `thread_delegations` 永久残留 `status='active'`，用户后续消息将全部掉进失效路由直至 2 分钟超时。
  3. **停用、缩权、退群与删除遗漏清理移交状态**：`GlobalAgent.cancelAgent`（`global-agent.ts:210`）、`restrictToOwner`（`global-agent.ts:356`，如群聊直交中管理员把 Global Agent 设为 `owner_only`）、`revokeConversations`（`global-agent.ts:368`，被移出群/私密群解散）和 `NodeStore.purgeAgent`（`store.ts:271-291`，硬编码删表清单）均未设计清理 `thread_delegations` 与 `thread_delegation_pending_messages` 及中止对应直交 Worker。
  4. **绕过 `InboxStore` 后的 `relay_receipts`、PA 双路去重与投递失败即时回流未定义**：现网 `GlobalAgent.receiveAdmitted`（`global-agent.ts:266`）靠 `inbox.acceptRelay` 持久化 `relay_receipts` 并在 `turn/end` 发 `node.delivery_receipt`；PA 主人私聊消息同时经直连 Relay 与 `recoverPersonalObservations`（`pa_observation: true`）到达并依赖 `inbox` 表合并去重。设计未说明：① 直投给 Worker 的消息何时、如何结算 `relay_receipts`（`accepted` → `completed`）；② PA `pa_observation` 与直连 Relay 如何对同一 `message_id` 去重（防止同一条主人私聊消息重复直投 Worker 两次或回流冲突）；③ 当 `worker.thread.deliver` 发现目标 Worker 已失败/不可达（或返回 `delivered: false`）时应立即 `releaseAndReplay` 而不是把用户晾满 2 分钟。
- **未修后果**：主 Agent 后台跑一次定时/主动唤醒后，直交 CLI Worker 审批卡全部 fail-closed 不可用；主时间线 `/stop`、缩权、退群、停用或删除后产生僵尸路由或数据残留；PA 主人私聊可能每句话双投 Worker，IM 消息回执状态失真。
- **修订要求**：
  1. 在 `StoredWorker` 持久化/冻结直交 Worker 的初始派发上下文（至少保留 `interactive = true`、`externalEvent = false`、初始 `dispatchCallId`/`assignment` 与 `delegatedThreadTarget`），并在 `worker.thread.deliver` 续活外部 CLI 时复用该人类直连上下文（绝不读取主会话最新的 `heartbeat`/`proactive`/`external_event` 回合），且 `worker.thread.deliver` 先确保 `root` 已 `this.agent(sessionId)`；同时明确 `onEnd(completed)` 在活跃直交期间不发 `turn-end` 唤醒父级、仅在非预期 `failed`/`interrupted` 时发 `worker.thread.terminated`；
  2. 明确 `session.cancel`（主时间线 `/stop`）对活跃直交 Worker 的语义选择（按 `specs/gateway/global-agent.md:60-63` 隔离直交 Worker 不随主时间线 `/stop` 被 `stopRoot` 误杀，或者若停止则必须解除移交并按序回流），确保 Node 与 Runtime 状态严格一致；
  3. 补齐 `cancelAgent`（停用不回流、立即中止并释放）、`restrictToOwner` / `revokeConversations`（仅清退越权/失权会话的活跃移交并中止对应 Worker，不把失权消息回流主 Inbox）、`purgeAgent`（清理两张新表）的生命周期闭环；
  4. 明确直投消息的 `relay_receipts` 结算时机（入队即 `accepted`，`worker.thread.reply` 核销或回流后 `completed`）、PA `pa_observation` 幂等去重逻辑（依赖 `(agent_id, message_id)` 唯一键与 `inbox` 协同），以及 `worker.thread.deliver` 不可投递时的即时 `releaseAndReplay`。

---

#### `R1-C3` [CRITICAL] OpenUI 卡片收发双侧断链、`ToolReferences` 短引用契约遗漏与 PA 写锁绕过

- **具体位置**：
  - `design.md` §关键决策 1 & 6（lines 100-106, 151-152）、§接口与数据流 2.C & 4（lines 222-229, 298-299, 309-315）
  - 真实代码：`packages/product-contracts/src/interactive.ts:13-43`、`packages/dsh-integration/src/message-arguments.ts:38-60`、`packages/personal-assistant/src/tool-references.ts:36-41, 290-373, 600-723`、`packages/personal-assistant/src/global-agent.ts:1148-1191, 1564-1575`、`packages/personal-assistant/src/personal-assistant.ts:444-482`
- **证据**：
  1. **OpenUI 出站必败 + 入站丢失用户卡片点选**：
     - 出站：`interactiveResponse()`（`packages/product-contracts/src/interactive.ts:17`）硬性要求 `input.format === 'openui' && input.catalog_version === 'nano-iui-1'`。`send_message` 由 `normalizeMessageArguments()`（`message-arguments.ts:59`）自动补齐这两个协议字段并校验附件上限与绝对路径；`design.md` 仅传 `thread_reply(interactive={ source })` 而未声明对 `worker.thread.reply` 执行同等归一化，任何 OpenUI 交付都会被 `interactiveResponse()` 报错拒绝。
     - 入站：用户在 Thread 内点击 OpenUI 卡片选项/提交表单（`@SendToChat` / `Form`）时，载荷落在 `input.message.interaction_reply` 与私聊 `input.metadata.interaction_contexts`（现网通过 `withInteractionContext()` 拼入模型可见文本）；用户引用回复落在 `input.message.reply_to`。`design.md:309-315` 的直投消息格式只含 `<verbatim message text>` 和 `[Attachments: ...]`，完全丢失了卡片选择与引用目标，直接破坏 `spec.md` 场景 1「带多层切换与选项拍板的 OpenUI 交互卡片」核心体验。
  2. **`ToolReferences` 8 字符短引用双向映射全面漏接**：
     - `tool-references.ts:36-41` 的 `PROJECTED_RESULT_METHODS` 白名单不含 `thread_delegation.bind`、`thread_delegation.undelegate`、`worker.thread.read`、`worker.thread.reply`；
     - `arguments()` 不解析 `thread_target` 和 `download_attachment_id`，也不对 `worker.thread.reply` 的 `text` 执行 `resolveMentions()`（群聊 `<mention type="user" target_id="u_xxxxxx"/>` 无法还原）；
     - `result()` 不对 `worker.thread.read` 投影 `message_id`/`user_id`/`attachment_id`（导致 Worker 拿不到 `a_xxxxxx` 来调用 `thread_read(download_attachment_id=...)` 且暴露 36 位长 UUID 违反 `<= 8` 字符引用契约），也不对 `inbox(check)` 新增的 `delegated_threads[].target` 做短引用投影；
     - 且 `GlobalAgent.callAdmitted` 对 `worker.thread.*` 未明确：当调用方为 DSH 子会话（`call.sessionId !== call.rootSessionId`）时必须强校验 `call.sessionId === call.args.worker_id`，防止普通非直交子代理伪造直交 Worker 的 `worker_id` 越权读写回复。
  3. **PA 根 `send_message` 会直接绕过写锁**：`global-agent.ts:1569` 在 `send()` 最顶部即 `if (config?.personal) return this.personal.send(...)` 返回。若移交写互斥与 `fallback_reply_budget` 检查放在 `GlobalAgent.send()` 后续路径，PA 主会话向已移交的主人私聊 Thread 发送普通消息将完全不受写锁约束（且需兼容 `user:<ownerId>:<root>` / 短引用 / 规范 ID 的统一规范化）。同时需明确 `fallback_reply_budget` 仅在消息最终 `status === 'sent'` 时扣减 1 次（不因 `held_for_revalidation` 或临时失败白耗名额），且 `worker.thread.reply` 明确不误受主 Inbox 的 `held_for_revalidation` 阻塞。
- **未修后果**：直交 Worker 无法成功发送任何 OpenUI 卡片，且无法看到用户在卡片上提交的表单/点选状态；历史附件下载与群聊 `@mention` 失效；PA 主人私聊直交失去双向互斥保护。
- **修订要求**：
  1. 在 `design.md` 明确为 `worker.thread.reply` 复用/抽出公共消息参数归一化（注入 `format: 'openui', catalog_version: 'nano-iui-1'`、校验 `local_images`/`local_files` 绝对路径与最多 5 个附件及非空内容），并在直投给 Worker 的入站消息格式化中复用 `withInteractionContext()` 投影 `interaction_reply` / `interaction_contexts` 并附带 `reply_to` 短引用与摘要；
  2. 将 `thread_delegation.bind`、`thread_delegation.undelegate`、`worker.thread.read`、`worker.thread.reply` 纳入 `ToolReferences` 的 `arguments()` 与 `result()` 映射范围（覆盖 `thread_target`、`download_attachment_id`、`reply_to_message_id`、`interactive.supersedes_message_id`、`resolveMentions`、`worker.thread.read` 消息与附件 `a_xxxxxx` 投影、以及 `inbox(check)` 的 `delegated_threads[].target`），并明确 `GlobalAgent.callAdmitted` 对 `worker.thread.*` 的 `sessionId === worker_id`（DSH 子会话）与宿主可信 `row.workerId`（外部 CLI）身份校验规则；
  3. 将主 Agent 并发写互斥检查（含规范化目标解析与 `fallback_reply_budget` 原子扣减）前移至覆盖普通 Global 与 `PersonalAssistant.send()` 的统一前置入口，明确仅 `status === 'sent'` 扣减补答名额，且 `worker.thread.reply` 走独立直交投递路径不受主 Inbox `held_for_revalidation` 误拦。

---

#### `R1-W1` [WARNING] `delta-spec` 静默丢失既有仍适用条款、遗留与本需求冲突的规范句，且 `/stop` 语义与 `design.md` 存在偏差

- **具体位置**：
  - `docs/changes/feat-907-thread-delegated-workers/specs/gateway/global-agent.md`（lines 50-54, 65-77）
  - 对照 `docs/specs/gateway/global-agent.md`（lines 364-376, 420-471）与 `design.md`（lines 141, 273-277）
- **证据**：
  1. **MODIFIED 静默删除既有契约**：`docs/specs/gateway/global-agent.md:371` 原文包含 *"DSH 子代理保留原生 `agent`/`message` 内部通信及 `subagent`/`list_agents`/`interrupt_agent`，外部 CLI Worker 保留绑定的父级回报通道与既有审批桥，直接调用受限产品入口（含 `download_attachment` 与 `read_worker`）也不能越过主 Agent 身份限制。"* 在 `specs/gateway/global-agent.md:72` 的 `MODIFIED` 块中该句被整体遗漏。
  2. **既有条款未同步收窄导致归并后自相矛盾**：`docs/specs/gateway/global-agent.md:434` 规定 *"本轮协作纪律由 Prompt 与随包 Skill 指导，不新增宿主自动绑定原始消息、自动传附件或自动路由话题消息的机制"*，第 455 行规定 *"subagent 始终通过主 Agent 与用户沟通，不另开用户对话或通过其他工具绕过该入口"*。`specs/gateway/global-agent.md` 未对 `Requirement: 主 Agent 将完整独立事项交给单一内部执行者负责` 增加 `MODIFIED` 将上述条款限定为未移交话题的普通后台 Worker。
  3. **`/stop` 在被移交话题内的行为描述不一致**：`design.md:141, 273-277` 将 `/stop` 与自然语言停词合并，声称把「未答消息 + 本条 `/stop` 消息」回流主 Agent Inbox 并唤醒主 Agent；而 `specs/gateway/global-agent.md:53` 只写「按原始顺序回流未答消息交还主 Agent」且未明确是否沿用既有 `/stop` 的宿主确认回复；此外 `design.md` 未说明 `/new`、`/compact`、`/effort`、`/workflows` 等其他控制命令发在被移交话题内时归主 Agent 既有命令通道处理而不直投 Worker。
- **未修后果**：归并后 canonical spec 丢失普通 subagent 原生通信与越权直调拦截契约、且文档内部自相矛盾；实施阶段对被移交话题内的 `/stop` 及其他 slash 命令会出现歧义实现。
- **修订要求**：
  1. 在 `specs/gateway/global-agent.md` 的 `MODIFIED Global 主 Agent 专属产品聊天工具` 中恢复被误删的 DSH/CLI 原生通信、审批桥及越权直调拦截条款；
  2. 为 `Requirement: 主 Agent 将完整独立事项交给单一内部执行者负责` 增补 `MODIFIED` 块（保留全部既有 Scenario），将第 434、455 行的禁止直连/自动路由限定于普通未移交话题后台 Worker，并交叉链接本 unit 新增的直交 Requirement；
  3. 统一 `design.md` 与 `specs/gateway/global-agent.md` 对被移交话题内 `/stop` 的处理（明确是否发宿主停止确认、仅回流未答人类业务消息还是连同控制指令回流），并明确其他控制命令（`/new`、`/compact`、`/effort`、`/workflows`）继续走既有根控制命令路径而不发给 Worker。

---

#### `R1-W2` [WARNING] 生产逻辑时钟未开启 `runBackground`，导致 Runbook 的隔离节点 2 分钟兜底加速验证不可执行

- **具体位置**：
  - `design.md` §现状分析（lines 26, 32）、§Runbook for Reviewer（line 392）、§Milestones（line 405）
  - 真实代码：`apps/node/src/main.ts:1226-1231`、`packages/personal-assistant/src/runtime-assembly.ts:239-259`、`packages/personal-assistant/src/global-agent.ts:224-227`
- **证据**：`apps/node/src/main.ts:1227` 调用 `paRuntime.tickLogicalClock(nowMs, { runProactive: true, beforeProactive: ... })` 时未传 `runBackground: true`，而 `runtime-assembly.ts:244` 默认 `runBackground = false`。因此通过 `./scripts/e2e-up.sh --profile daily` 暴露的 `NANO_E2E_LOGICAL_CLOCK_SOCKET` 推进逻辑时钟时，根本不会调用 `globalAgent.tickBackground()`；且 `GlobalAgent.busy`（`global-agent.ts:224-227`）未包含已到期未触发的 2 分钟线程回弹条目，会导致 `LogicalClockController.advance` 提前结束等待。
- **未修后果**：Runbook 中声明的「逻辑时钟加速验证 2 分钟兜底路径」在隔离真实节点上不会触发，实施者将被迫突破声明的 M1 改动范围修改 `apps/node/src/main.ts` 或放弃逻辑时钟验收。
- **修订要求**：在 `design.md` 与 M1 范围中纳入 `apps/node/src/main.ts`（在 `tickLogicalClock` 传入 `runBackground: true`）或明确将 `GlobalAgent` 的 2 分钟到期检查挂入 `armBackground()`、`tickBackground()` 与 `GlobalAgent.busy` 并由 `tickLogicalClock` 在节点逻辑时钟推进时统一驱动。

---

#### `R1-W3` [WARNING] Agent Context 模型侧工具契约、主提示词一致性与 Claude MCP 凭据边界未完整收口

- **具体位置**：
  - `design.md` §关键决策 2（line 112）、§接口与数据流 2.C & 4（lines 226-229, 290-318）
  - 真实代码：`packages/dsh-integration/src/global-mode.ts:151, 168-174`、`packages/dsh-integration/src/local-workers/drivers.ts:484, 516`
- **证据**：
  1. **缺少模型可见的 4 个 Worker 工具精确 Schema**：§2.C 仅定义了带 `worker_id` 的内部 `product.call`，未给出暴露给 DSH / `nano-thread` MCP 模型的 4 个工具（`thread_read`、`thread_reply`、`parent_report`、`thread_handback`）的字段、描述与返回格式；尤其 `thread_handback` 强校验 `worth_remembering` 非空，若未在工具描述中明确「无新长期偏好/结论时填 `"none"` / `"无"`」，模型容易编造无效记忆建议。
  2. **主 Agent 静态系统提示词存在自相矛盾风险**：`global-mode.ts:151` 现有正文明确写着 *"All workers (DSH and external CLI alike)... have no access to Main-Agent-exclusive capabilities: IM chat history, attachment downloads, and public IM messaging..."*；若按 `design.md:293` 仅追加一段直交说明而不修订第 151 行与第 168–174 行 `Threads` 段（含说明主 Agent 若要发开场白应先发再 `delegate_worker(start, thread_target=...)`，否则会撞上自己的写锁），主 Agent 当轮将看到互相冲突的规则。
  3. **群聊多参与方直投缺少可 `@mention` 的短 `sender_id`**：`design.md:311` 仅展示 `sender=<display_name> (<human|agent>, <owner|member>)`，不含短 `sender_id=<u_xxxxxx>`，群聊直交 Worker 回复多人追问时无法直接构造 `<mention type="user" target_id="u_xxxxxx"/>`，且入站正文也需经 `ToolReferences.projectMentions` 处理。
  4. **Claude 驱动 `NANO_WORKER_THREAD_KEY` 凭据可能泄露到进程 `argv`**：`drivers.ts:484` 仅在 `(options.computer || options.plugins || usePromptFile)` 时把 `--mcp-config` 写入 `0o600` 临时文件（注释 `Keep MCP credentials out of argv`）；新增带随机鉴权密钥的 `options.thread` 时若不加入该条件，密钥将直接出现在 `claude` 命令行参数中。
- **未修后果**：模型对 4 个直交工具参数（如 `download_attachment_id`、`reply_to_message_id`、`worth_remembering`）与群聊 `@mention` 产生幻觉或误用；主 Agent 因提示词自相矛盾拒绝使用直交或频繁撞写锁；`claude` 命令行参数泄露本地 Socket MCP 密钥。
- **修订要求**：
  1. 在 `design.md` §接口与数据流补充 4 个模型可见直交工具的紧凑契约（含 `thread_handback.worth_remembering` 无沉淀时的约定值 `"none"` 与 `thread_read(download_attachment_id)` 引用说明）；
  2. 明确同步修订 `global-mode.ts:151` 与 `Threads` 段落以消除主 Agent 提示词冲突，并说明派发直交与开场白顺序；
  3. 在直投消息头中增加短 `sender_id=<u_xxxxxx>`（并对正文应用 `projectMentions`）；
  4. 将 `options.thread` 纳入 `drivers.ts:484` 的 `0o600` 临时文件条件。

---

### Recommendations

- **`R1-R1`**：在 `thread_delegation.bind` 中对所有受支持目标（私聊与群聊）统一调用既有 `conversation.query(action="thread_follow", target=canonicalThreadTarget)`，顺带复用服务端 `threadRootOrFail` + 成员/可写校验；并明确当 `bind` 时刻该 Thread 在主 `InboxStore` 中恰好已有刚到达的未读消息时的处置（拒绝或转交 Worker），避免主 Inbox 残留一条幽灵未读。
- **`R1-R2`**：明确 `worker.thread.terminated` 的幂等与去重边界（Node 侧按 `(agent_id, thread_target, worker_id)` 仅对当前 `status='active'` 行生效；Runtime 侧主动 `stop`/`release`/`handback` 置静音标记不重复发送），避免停词或交还瞬间与进程退出竞态产生重复告警。
- **`R1-R3`**：在 `packages/product-contracts/src/runtime-product-call.ts:25` 的 `inboxReplies.check` 中显式声明可选 `delegated_threads` schema，让 `checkProductCall` 在跨进程边界层即提供强类型与结构校验。
- **`R1-R4`**：在 Group 1 实施后的 `agent-context-review` 运行时观察清单中，显式补充 3 个高价值亲读检查项：① PA DSH 直交 Worker 首次请求中已无 `nano-personal-agent` 冲突句；② 用户在被移交 Thread 点击 OpenUI 卡片后 Worker 真实收到的 `interaction_reply` 文本；③ Global 群聊 `thread_reply` 进入 `NanoApproval` 分类器的真实审核请求正文与受众字段。


### Author Resolutions

- **`R1-C1`**: `accepted` — 已核实 `capabilities.ts:152-182`、`personal-security.ts:449-450`、`approval.ts:31,217-325`、`codex.ts:33-48` 与 `classifier.ts:11-45`。已在 `design.md` §现状分析、§关键决策 2/3/4、§接口与数据流 3.C 及 M1 范围/退出标准完整补齐：① `capabilities.ts` 按 `globalWorkRole==='worker' && isThreadDelegated` 保护 4 个 DSH 直交工具免受 `toolAllowlist` 裁剪、隔离 depth-2/fork 并在解除移交后刷新掩码与降级；② 纳入 `personal-security.ts` 消除 PA DSH 直交 Worker 提示词冲突，并在直交指令与 `intelligent-ui.ts` 显式映射 `nano-interactive-ui` 的 `send_message` → `thread_reply`；③ 将 `thread_read`/`parent_report`/`thread_handback` 列入 `safeTools`，为 `thread_reply` 统一接 `send_message.context`、本人私聊免审、`!policy.enabled` 非本人群聊 fail-closed，并新增 `worker.thread.reply.evidence` 向 `CodexApproval`（独立 `purpose: 'thread-reply'`，不扫无关主时间线防 `worker_evidence_changed` 误拒）与 `classify` 提供保留真实 `sender_type` 的有界 Thread 证据。
- **`R1-C2`**: `accepted` — 已核实 `manager.ts:810-848,1068-1082,1176-1206`、`approval.ts:329-360`、`index.ts:1312-1327`、`global-agent.ts:210-222,256-278,356-384,904-972` 与 `store.ts:258-291`。已在 `design.md` §关键决策 4/5 与 §接口与数据流 3 完整补齐：① 在 `StoredWorker` 持久化冻结初始人类 `threadDispatch` 供外部 CLI 跨轮续活复用，防心跳/主动/外部事件污染审批，并要求 `worker.thread.deliver` 先确保冷根驻留；② `session.cancel` 调 `stopRoot(rootId, { keepThreadDelegated: true })` 隔离主时间线 `/stop` 不误杀活跃直交 Worker；③ 补齐 `cancelAgent`、`restrictToOwner`、`revokeConversations` 与 `NodeStore.purgeAgent` 清理闭环；④ 补齐 `relay_receipts`（`accepted`→`completed`）、PA `pa_observation` 双路去重及 `worker.thread.deliver` 失败即时 `releaseAndReplay`。
- **`R1-C3`**: `accepted` — 已核实 `interactive.ts:13-43`、`message-arguments.ts:38-60`、`tool-references.ts:36-41` 与 `global-agent.ts:1569`。已在 `design.md` §关键决策 4/6 与 §接口与数据流 2/3/5 补齐：① `worker.thread.reply` 复用同源归一化补齐 `format:'openui', catalog_version:'nano-iui-1'` 及附件校验；入站直投复用 `withInteractionContext()` 投影 `interaction_reply`/`interaction_contexts` 与 `reply_to`；② 将 4 个新方法与 `delegated_threads[].target` 全面接入 `ToolReferences`（含 `a_xxxxxx` 与群聊 `@mention` 双向映射），并在 `callAdmitted` 强校验 DSH 子会话 `call.sessionId === call.args.worker_id`；③ 将写互斥前移至 `GlobalAgent.send()` 最顶部统一覆盖普通 Global 与 PA，明确仅 `status === 'sent'` 扣减 `fallback_reply_budget`，且 `worker.thread.reply` 不受主 Inbox `held_for_revalidation` 阻断。
- **`R1-W1`**: `accepted` — 已修订 `specs/gateway/global-agent.md`：① 恢复 `MODIFIED Global 主 Agent 专属产品聊天工具` 中既有 DSH/CLI 原生通道、审批桥与越权直调拦截句；② 增补 `MODIFIED 主 Agent 将完整独立事项交给单一内部执行者负责`（保留全部既有 Scenario，将禁止自动路由/禁止直连限定于未移交话题的普通后台 Worker）；③ 统一 `design.md` 与 `specs/gateway/global-agent.md` 对话题内 `/stop`（简短宿主确认、仅回流此前未答业务消息）、自然语言停词（连同停词原文回流）及其他根 slash 命令（走既有根通道）的语义。
- **`R1-W2`**: `accepted` — 已核实 `apps/node/src/main.ts:1226-1231` 与 `runtime-assembly.ts:244`。已将 `apps/node/src/main.ts`（`tickLogicalClock` 传入 `runBackground: true`）及 `GlobalAgent.busy` 纳入 `design.md` 涉及范围、关键决策 5、五端对齐矩阵与 M1 范围/退出标准。
- **`R1-W3`**: `accepted` — 已在 `design.md` §接口与数据流 2/5 与 §关键决策 2 补齐：① 4 个模型可见直交工具紧凑 Schema（含无记忆可沉淀时 `worth_remembering` 填 `"none"`）；② 明确同步修订 `global-mode.ts:151` 与 `Threads` 段落消除主提示词冲突并说明开场白顺序；③ 群聊直投消息头新增短 `sender_id=<u_xxxxxx>` 并投影 `@mention`；④ 将 `options.thread` 加入 `drivers.ts:484` 的 `0o600` 临时文件条件防密钥入 `argv`。
- **`R1-R1`**: `accepted` — 已写入 `design.md` §关键决策 4 与 `specs/gateway/global-agent.md`：`thread_delegation.bind` 对私聊与群聊统一调用 `thread_follow` 复用服务端校验，并在主 Inbox 该话题存在未读时返回 `thread_has_unread` 拒绝。
- **`R1-R2`**: `accepted` — 已写入 `design.md` §关键决策 5 与 §接口与数据流 3.B，明确 `worker.thread.terminated` 双端幂等与主动停止/交还静音标记。
- **`R1-R3`**: `accepted` — 已写入 `design.md` §现状分析与 §接口与数据流 3.C，在 `runtime-product-call.ts` 的 `inboxReplies.check` 显式声明可选 `delegated_threads` schema。
- **`R1-R4`**: `accepted` — 已将 3 项高价值亲读实测项写入 `design.md` §接口与数据流 5、§本次审查安排 Group 1、§Runbook 与 M1 退出标准。


---

## Round 2

### Metadata

- **Reviewer**: independent subagent (`change-design-reviewer` + `agent-context-review` design mode, conversation `d4a216da-0e50-4da2-87e2-e68263b9bf3a`)
- **Review Target**: `docs/changes/feat-907-thread-delegated-workers/` (`design.md`, `specs/gateway/global-agent.md`, `design-review.md`) on `unit/feat-907-thread-delegated-workers` @ `aff435ab8` (diff from R1 `997063033`)
- **Review Mode**: `delta`
- **Mode Reason**: R1→R2 整体架构与 M1 切分未变，但作者为闭合 3 CRITICAL / 3 WARNING 及 4 Recommendations 新增/扩展了多项具体接口与边界（`worker.thread.reply.evidence`、`CodexApproval` `purpose: 'thread-reply'`、冻结 `threadDispatch`、`stopRoot({ keepThreadDelegated })`、`apps/node/src/main.ts` 逻辑时钟接线、`thread_has_unread` 拒签、4 个模型侧直交工具契约与 `specs/gateway/global-agent.md` 新增 `MODIFIED` 块）；按 `change-design-reviewer` 规范采用 `delta` 模式核实全部历史问题闭环并重点回源审查新增接口与波及面。
- **started_at**: `2026-12-09T14:02:44+09:00`
- **completed_at**: `2026-12-09T14:05:50+09:00`
- **duration**: `3m 06s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `2 Recommendations`

> R1 全部 3 项 CRITICAL、3 项 WARNING 及 4 项 Recommendations 均已在 `aff435ab8` 实质闭环，且新增的跨进程接口、审批取证通道、冻结 CLI 上下文、统一前置写锁、逻辑时钟接线、模型可见 Context 与 `delta-spec` 经回源对照生产代码与 canonical spec 核验一致、无阻塞级缺口，满足 Gate 2 通过标准，可进入 M1 实施。

---

### Coverage 与证据

1. **变更与波及面独立回源核验（R2 Delta）**：
   - **DSH 工具隔离与 PA 提示词消歧**：回源核对 `packages/dsh-integration/src/child-role.ts:59-64`，确认 `globalWorkRole(agent, config)` 仅对 `depth === 1 && isOrdinaryChild(agent)` 返回 `'worker'`，depth-2 `subagent` 与 `worker-fork` 均不命中；配合 `StoredWorker.delegatedThreadTarget` 先落盘与 `ToolSelection.refresh` 放行 4 工具、释放后 `tools.update(agentId)` 与冷恢复降级，可完整防止 `toolAllowlist` 误裁与深层泄漏。`personal-security.ts:449-450` 纳入改动并按 `isActiveThreadWorker` 替换冲突句，`features/intelligent-ui.ts` 与直交指令补齐 `send_message` → `thread_reply` 映射，模型侧再无自相矛盾。
   - **`NanoApproval` 群聊有界证据审校与冻结 CLI 派发上下文**：回源核对 `packages/personal-assistant/src/global-agent.ts:1151, 1527-1553`、`packages/dsh-integration/src/product-bridge.ts:12-38`、`packages/dsh-integration/src/policy/{approval,codex,cc,classifier,review-session,types}.ts`：
     - `send_message.context` 不在 `callAdmitted` 的 root-only 列表内且通过 `splitThreadTarget` 支持 `<conversation_id>:<root_id>`，DSH 子会话与外部 CLI 均可复用；
     - `thread_read`/`parent_report`/`thread_handback` 列入 `safeTools`，`thread_reply` 统一经 `NanoApproval.reviewThreadReply` 判定本人私聊免审、`!policy.enabled` 非本人群聊 fail-closed 返回 `manual_required`、`policy.enabled` 时经宿主内部 `worker.thread.reply.evidence` 拉取保留真实服务端 `sender_type`/`is_owner` 的有界（≤15 条）Thread 窗口进入 `CodexApproval`（独立 `purpose: 'thread-reply'`，不挂 `liveInstructions` 扫主时间线）或 `classify`；
     - 外部 CLI 在 `StoredWorker` 持久化冻结初始人类 `threadDispatch` 并在 `worker.thread.deliver` 续活前先 `await this.agent(sessionId)`，彻底规避主会话后台心跳/主动唤醒污染 `WorkerApprovals`。
   - **入站控制命令、主时间线 `/stop` 隔离、统一前置写锁与全生命周期闭环**：回源核对 `packages/personal-assistant/src/global-agent.ts:256-278, 421-523, 1564-1570`、`packages/personal-assistant/src/inbox.ts:337-385`、`packages/dsh-integration/src/index.ts:1312-1327`、`packages/dsh-integration/src/local-workers/manager.ts:1068-1082, 1192-1206`：
     - 话题内 `/stop` 走独立分支（不触发 `taskStop`/`session.cancel`），主时间线 `/stop` 经 `stopRoot(rootId, { keepThreadDelegated: true })` 保留活跃直交 Worker；其他根 slash 命令（`/new`、`/compact`、`/effort`、`/workflows`、`/config`）继续走既有根控制路径；
     - `checkDelegatedThreadWriteLock` 前移至 `GlobalAgent.send()` 最顶部（`if (config?.personal) return this.personal.send(...)` 之前）并兼容 `user:<ownerId>:<root>` 规范化，仅 `status === 'sent'` 扣减 `fallback_reply_budget`，`worker.thread.reply` 不受主 Inbox `held_for_revalidation` 阻断；
     - `relay_receipts`、`pa_observation` 幂等去重、`worker.thread.deliver` 失败即时 `releaseAndReplay`、`cancelAgent`/`restrictToOwner`/`revokeConversations`/`purgeAgent` 与双端幂等 `worker.thread.terminated` 形成完整闭环。
   - **逻辑时钟与 Agent Context 细化**：回源核对 `apps/node/src/main.ts:1218-1238` 与 `packages/dsh-integration/src/global-mode.ts:151, 168-174`：`tickLogicalClock` 补齐 `runBackground: true` 且 `GlobalAgent.busy` 纳入到期 2 分钟回弹义务后，`LogicalClockController` 可确定性驱动 2 分钟兜底验收；4 个模型侧直交工具 schema（含 `worth_remembering: "none"` 约定）、`global-mode.ts:151` + `Threads` 段落同步、群聊直投短 `sender_id=<u_xxxxxx>` + `projectMentions`、`withInteractionContext()` + `reply_to` 投影、`normalizeThreadReplyArguments` 及 `drivers.ts:484` `options.thread` 入 `0o600` 临时文件均已完整落位。
   - **delta-spec 逐行对照**：回源对照 `docs/specs/gateway/global-agent.md:364-471` 与 `specs/gateway/global-agent.md:1-132`：恢复了被误删的 DSH/CLI 原生内部通道与越权直调拦截条款，增补 `MODIFIED 主 Agent 将完整独立事项交给单一内部执行者负责` 完整保留全部 9 个既有 Scenario 并精准限定冲突句于未移交话题的普通后台 Worker，`/stop` 与自然语言停词语义与 `design.md` 完全一致。
2. **未变更基线沿用（`retained_from: Round 1`）**：
   - `spec.md` Q0–Q3 约束与 5 个场景覆盖、原型边界（无新增前端 UI，免 `prototype.html`）、一次性部署迁移边界（SQLite 自动建表，无存量迁移）、`KnowledgeRuntime.isWorkWorker` 跳过 `ROLE.md`/`MEMORY.md`、`apps/im-server` `thread_follow` 服务端校验语义、`apps/node/src/runtime-partitions.ts` 多分区路由、`specs/gateway/personal-agent.md` 与 `specs/gateway/spec.md` 增量、五端对齐矩阵与架构红线检查 — 以上基线内容在 `997063033..aff435ab8` 未发生实质变更或仅做增量补强，`retained_from: Round 1`。
3. **文档校验**：运行 `python3 scripts/docs_check.py` 通过（254 maintained Markdown sources, 75 required routes）。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` §关键决策 2（lines 116-118）、§关键决策 3（line 134）、§关键决策 4（lines 148-154）、§关键决策 6（line 190）、§接口与数据流 3.C（line 276）与 §Milestones（line 455）已完整补齐 `capabilities.ts` 放行与 depth-2/释放隔离、`personal-security.ts` 消歧、`nano-interactive-ui` 工具名映射、`safeTools`、`send_message.context`、`!policy.enabled` fail-closed 与 `worker.thread.reply.evidence` + `purpose: 'thread-reply'` 审校链路；经核 `child-role.ts:59-64`、`global-agent.ts:1151,1527-1553` 与 `codex.ts`/`classifier.ts` 成立 | `closed` |
| `R1-C2` | `accepted` | `design.md` §关键决策 4（line 156）、§关键决策 5（lines 167, 173-179）与 §接口与数据流 3.A/B（lines 259-267）已补齐冻结 `threadDispatch`、冷根 `this.agent(sessionId)`、活跃 `onEnd(completed)` 不唤醒父级、`stopRoot({ keepThreadDelegated: true })`、`cancelAgent`/`restrictToOwner`/`revokeConversations`/`purgeAgent`、`relay_receipts`、PA `pa_observation` 幂等去重与投递失败即时 `releaseAndReplay`；经核 `manager.ts`、`index.ts:1315`、`global-agent.ts` 成立 | `closed` |
| `R1-C3` | `accepted` | `design.md` §关键决策 4（lines 146-147）、§关键决策 6（lines 186-189）与 §接口与数据流 2/3.C/5（lines 249, 273-281, 360-364）已补齐 `normalizeThreadReplyArguments`（`openui` + `nano-iui-1`）、入站 `withInteractionContext()` + `reply_to`、`ToolReferences` 全量双向映射与 `callAdmitted` `sessionId === worker_id` 强校验、覆盖 Global 与 PA 的 `GlobalAgent.send()` 顶部统一前置写锁、`status==='sent'` 原子扣减及 `worker.thread.reply` 免受主 Inbox `held_for_revalidation` 阻塞 | `closed` |
| `R1-W1` | `accepted` | `specs/gateway/global-agent.md`（lines 44-130）已恢复 `docs/specs/gateway/global-agent.md:371` 原文条款、增补 `MODIFIED 主 Agent 将完整独立事项交给单一内部执行者负责`（保留全部 9 个既有 Scenario 并收窄原第 434、455 行冲突句），并与 `design.md:164-166` 完全统一 `/stop`（简短宿主确认、仅回流此前未答业务消息）、自然语言停词（连同停词原文回流）与其他根 slash 命令语义 | `closed` |
| `R1-W2` | `accepted` | `design.md` §现状分析（line 18）、§关键决策 5（line 171）、§五端对齐矩阵（line 380）与 §Milestones（line 455）已将 `apps/node/src/main.ts`（`tickLogicalClock` 传 `runBackground: true`）与 `GlobalAgent.busy` 纳入范围；经核 `apps/node/src/main.ts:1226-1232` 可直接驱动逻辑时钟 2 分钟兜底验收 | `closed` |
| `R1-W3` | `accepted` | `design.md` §接口与数据流 2（lines 242-252）、§接口与数据流 5（lines 342, 360-365）、§关键决策 2（line 121）与 §Milestones（line 455）已补齐 4 个模型可见直交工具契约（含 `worth_remembering: "none"`）、`global-mode.ts:151` + `Threads` 同步与开场白顺序、群聊直投短 `sender_id=<u_xxxxxx>` + `projectMentions` 及 `drivers.ts:484` `options.thread` 写入 `0o600` 临时文件 | `closed` |
| `R1-R1` | `accepted` | `design.md`（lines 143-144, 273）与 `specs/gateway/global-agent.md`（lines 13, 15, 20）已统一 `thread_follow` 校验并新增 `thread_has_unread` 拒签 | `closed` |
| `R1-R2` | `accepted` | `design.md`（lines 177, 260, 267）已明确 `worker.thread.terminated` 双端幂等与主动停止/交还静音标记 | `closed` |
| `R1-R3` | `accepted` | `design.md`（lines 15, 281）已在 `runtime-product-call.ts` 的 `inboxReplies.check` 显式声明可选 `delegated_threads` schema | `closed` |
| `R1-R4` | `accepted` | `design.md`（lines 368, 398, 441, 455）已将 3 项高价值亲读实测项纳入 Group 1、Runbook 与 M1 退出标准 | `closed` |

---

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

---

### Recommendations

- **`R2-R1`**：实施 `CodexApproval` 的 `purpose: 'thread-reply'` 时，同步将 `'thread-reply'` 加入 `packages/dsh-integration/src/policy/review-session.ts:17` 的 `ReviewPlan['purpose']` 联合类型以及第 56 行 `ReviewSession.release()` 的遍历数组中，确保 Agent 配置变更或销毁时同步释放 `'thread-reply'` 审核会话（`design.md` M1 文件清单当前列举了 `policy/{approval,codex,classifier,types}.ts`，实施时一并覆盖 `policy/review-session.ts` 即可）。
- **`R2-R2`**：实施 `GlobalAgent.receiveAdmitted`（`packages/personal-assistant/src/global-agent.ts:266`）的直投截流时，注意现网 `this.options.inbox.acceptRelay(...)` 会同时写入 `inbox` 表（`consumed = 0`）与 `relay_receipts`；直投消息走专属 `relay_receipts` 写入与 `thread_delegation_pending_messages` 入队（不写入未消费 `inbox` 行，直至 `releaseAndReplay` 或 2 分钟回弹再进入 `inbox`），可避免 `inbox(check)` 误显已直投消息为未读。


### Author Resolutions

- **`R2-R1`**: `accepted` — M1 实施 `CodexApproval` `purpose: 'thread-reply'` 时同步更新 `packages/dsh-integration/src/policy/review-session.ts` 的 `ReviewPlan['purpose']` 与 `ReviewSession.release()` 遍历数组，无需改写已冻结设计文档。
- **`R2-R2`**: `accepted` — M1 实施 `GlobalAgent.receiveAdmitted` 直投截流时走专属 `relay_receipts` 写入与 `thread_delegation_pending_messages` 入队（不提前写入未消费 `inbox` 行，仅在 `releaseAndReplay` 或 2 分钟回弹时进入 `inbox`），无需改写已冻结设计文档。

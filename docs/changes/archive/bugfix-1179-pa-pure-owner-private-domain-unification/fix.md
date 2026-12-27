# bugfix-1179: 统一 PA 纯主人私有域免审判定（收口飞书/微信主人 1:1 私聊任务变更误触发独立披露审核）

## Relations

- Related: [feat-803-agent-project-permission-scope](../feat-803-agent-project-permission-scope/design.md)
- Spec: [docs/specs/gateway/personal-agent.md](../../../specs/gateway/personal-agent.md)

## 原始报告

> 我的正式版本Nano已经运行了一段时间了，你帮我去复盘一下，看一下禅，我的pa，他们工作中是否有一些bug，比如dreaming是否正常等等，既包括系统问题，也包括效果问题

> 现在已经过了一段时间了，已经有一些PR合入了。你跟我讲现在需要修复的，就现在还有的问题是哪些问题？

> @[Quote] 这个为什么会漏呢？是不是架构逻辑有问题？

> 很好啊，那就按这个方向去修吧，去做根治。

> 所以你补完之后，你有发现同类的遗漏回归吗？

> 在本PR内顺带把这两个问题修了。

（Agent 补充说明：上述第三句引用的问题为生产复盘确认的 P1 缺陷——DSH 个人助手在主人已绑定的飞书/微信 1:1 私聊中修改 `task_graph` 时，仍被强制送入独立 LLM 披露审核，违背 [docs/specs/gateway/personal-agent.md](../../../specs/gateway/personal-agent.md) 的「纯主人私有域免审与跨圈强制审核」约束；全仓审计“硬编码 `personal.conversation_id` 漏判纯主人私有域”的同类模式后，又发现两处真实同类遗漏：`gateway-task-commands.ts` 的 `task.execution.expire_waiting` 与 `global-agent.ts` 的 `onProactiveActivity`；用户指示在本 PR 内一并修复。）

## 现象 / 复现

### 生产现象

在生产 IM 数据库 `im_service.sqlite3` 中，主人已绑定的飞书 1:1 私聊影子会话 `c_8wedfh29`（`external_source = 'feishu'`，当前主人 `open_id` 绑定有效）中，DSH 个人助手执行 `task_graph` 变更（`create` / `apply` / `delete`）时，多次落入 `pa_operations` 完整独立审核路径（`content = 'Shared task change'`，带完整 `verdict_json` 与独立 LLM `pa.review` 调用，最近一次触发时间为 `2026-12-26T01:11:09.243Z`），未能按纯主人私有域免审直出。

### 最小复现

1. 创建激活态 PA 绑定 `b`，并为主人配置已启用的飞书或微信通道及对应的主人 1:1 私聊影子会话 `ownerExternalDm`（`personal.ownerConversation(b, ownerExternalDm) === true` 且 `personal.pureOwnerPrivateDestination(b, ownerExternalDm) === true`）。
2. 调用 `service.actions.prepareChecked(principal, { ...args, request_key, task: { action: 'create' | 'apply' | 'delete', arguments: ... } })`（即 Gateway `pa.action.prepare` 真实入口）。
3. **当前错误结果**：返回 `{ state: 'prepared', proposal_ref, evidence, ... }`，迫使客户端调用独立 LLM `pa.review` + `pa.action.review-result` + `pa.action.commit`。
4. **期望结果**：不经过独立 LLM 披露审核，直接在事务内完成 `executeDelegated` 并在 `pa_operations` 记录 `state = 'confirmed'`、`evidence_json = '{"pure_owner_private":true}'`、`verdict_json = NULL`，返回 `{ state: 'confirmed', conversation_id: ownerExternalDm, result }`；`PersonalAssistant.task()` 收到 `state === 'confirmed'` 后直接返回 `{ ok: true, result }`，零次调用 `pa.review`。

## 根因

### 原始设计意图与引入记录

- **功能引入 unit / commit**：[feat-803-agent-project-permission-scope](../feat-803-agent-project-permission-scope/design.md)（commit `f89038da2` `feat(im,pa): implement project agent permission scope and PA disclosure review`）。
- **原始设计意图**：`feat-803/design.md` Key Decision #4 明确要求：
  - `PersonalAgents` 暴露统一判断 `pureOwnerPrivateDestination(b, destination)`，覆盖「主人 1:1 私聊（Web 及已绑定飞书/微信主人私聊）」和「仅含主人 + 同主人 `owner_only` Agent 的原生私有会话」。
  - `PersonalActions.prepareChecked` 对纯主人私有域的消息和 `args.task` 变更免除独立披露审核；非 Web 主人私聊的纯主人私有域在服务端直接提交并返回 `{ state: 'confirmed', ... }`，而与同主人 `project`/`team` Agent、外部同事或外部群的交互仍强制独立审核。

### 为什么会漏（架构逻辑分裂）

虽然 `apps/im-server/src/personal-agent.ts` 已经定义了权威方法 `pureOwnerPrivateDestination(b, cid) = this.ownerConversation(b, cid) || isPureOwnerPrivateConversation(this.db, cid, b.owner_id, b.agent_id)`，且入站判定（`personal-agent.ts:333`）与凭据卡片（`credential-requests.ts:183`）都调用了它，但**`apps/im-server/src/personal-actions.ts` 从未调用 `pureOwnerPrivateDestination`**，而是手写了三处互相割裂的局部判断：

1. `prepare()`：`if (destination === b.conversation_id) return { owner_private: true, conversation_id: destination };` —— 只覆盖 Web 主人私聊，不覆盖飞书/微信主人私聊。
2. `prepareChecked()` / `prepare()`：`if (args.transport && this.pa.ownerConversation(b, args.conversation_id))` —— 把 `ownerConversation` 写死耦合在 `args.transport`（外发消息）上，导致没有 `args.transport` 的 `args.task` 跳过免审。
3. `preparePureOwnerPrivate()`：直接调用底层 `isPureOwnerPrivateConversation(this.db, destination, b.owner_id, b.agent_id)`，而 `collaboration.ts` 中该函数第一行即拒绝所有外部影子会话（`if (!chat || chat.external_source || chat.visibility === 'public') return false`）。
4. `attachments()`：手写 `options.pureOwnerPrivate === true || conversationId === b.conversation_id`，同样遗漏了其他纯主人私有域。
5. **全仓同类审计发现的两处旁路遗漏**：
   - `apps/im-server/src/gateway-task-commands.ts`（`task.execution.expire_waiting`）与 `apps/im-server/src/task-graphs.ts`（`expireDueEventCues`）：原先只将 Web 主人私聊 `personal.conversation_id` 传作 `restrictedConversationId`，导致已绑定飞书/微信主人 1:1 私聊及 `owner_only` 纯私有会话中到期的 `event_cue` 等待任务永远被跳过而不自动关闭。
   - `packages/personal-assistant/src/global-agent.ts`（`ingestAdmitted`）：`isOwnerPrivateHuman` 仅判断 `input.conversation_id === config.personal.conversationId`，导致主人在已绑定飞书/微信 1:1 私聊与 PA 互动时不会触发 `onProactiveActivity`（`proactive.recordActivity(agentId)`）。

当 PA 在已绑定的飞书/微信主人 1:1 私聊执行 `args.task` 时，既不等于 `b.conversation_id`，又不带 `args.transport`，又因 `external_source` 被 `isPureOwnerPrivateConversation` 拒绝，于是三处判断全部漏判，落入完整独立 LLM 审核链路。

### 修复必须保住的不变量

1. **保持 `gateway-task-commands.ts` 的 fail-closed 护栏不放松**：`task_graph.command` 仍仅允许 `destination === personal.conversation_id`（Web 主人私聊）直接写入；飞书/微信主人 1:1 私聊与 `owner_only` 原生私有会话的 `args.task` 统一通过 `pa.action.prepare` -> `preparePureOwnerPrivate` -> `executeDelegated` 原子提交并返回 `{ state: 'confirmed', conversation_id, result }`（与 `feat-803` 设计一致，避免在 `task_graph.command` 放开口子）。
2. **保持 Web 主人私聊（`b.conversation_id`）原有契约不变**：`args.task` 返回 `{ owner_private: true, conversation_id }` 且不写 `pa_operations`；直接以消息调用 `prepareChecked` 对 `b.conversation_id` 的既有行为与单测保持兼容。
3. **禁止对外部影子会话（飞书/微信主人私聊）静默执行本地直写**：非 `args.task`、无 `args.transport` 的消息绝不能落入 `persistLocalPublication` 只写本地影子而不发通道；外部主人私聊发消息必须携带 `args.transport` 并经 `this.transport(...)` 校验后返回 `{ owner_private: true, conversation_id }`。
4. **事务内 TOCTOU 重验**：`preparePureOwnerPrivate` 在 `await prepareWaits(...)` 之后进入 SQLite 事务时，必须重新校验目的地仍属于对应的纯主人私有域；若期间通道被禁用/改绑 `owner_open_id` / `owner_user_id`，或会话被加入了非 `owner_only` 成员，必须安全退回审核/拒绝路径，绝不静默免审提交。
5. **跨圈与非主人外部会话强制独立审核**：同主人 `project`/`team` 助手、外部同事、外部群、非主人飞书/微信私聊、已排除会话（`excluded_conversation_ids`）一律继续强制走独立披露审核或权限拒绝。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与防护审查 | 1. `PersonalActions` 的目的地分类是否已收敛到单一权威真源（`classifyDestination` / `pureOwnerPrivateDestination`）且消除了三处割裂判断？<br>2. 五项核心不变量（`gateway-task-commands` fail-closed、外部影子无 `transport` 不静默本地提交、TOCTOU 重验、幂等与冲突校验、跨圈强制审核）是否全部成立？<br>3. 二维矩阵测试与端到端 `PersonalAssistant.task()` 测试是否覆盖反例与合法对照，且已接入 CI 跑通？ | `change-code-review` + `potato-engineering` | 独立审查者核对冻结 diff、红绿复现与完整二维矩阵单测 + `apps/im-server` / `packages/personal-assistant` 测试与 `pnpm build` / `pnpm typecheck` 输出 |

**关键旅程录屏**: 不录 — 本次改动仅为 `apps/im-server` 服务端 PA 纯主人私有域免审判定收口与自动化测试，不涉及 Web / Desktop / iOS 界面或用户交互画面变更。

## 修复

- 在 `apps/im-server/src/personal-actions.ts` 中建立单一目的地分类真源：
  - 新增互斥域类型 `PersonalDestinationDomain = 'owner_web_dm' | 'owner_external_dm' | 'owner_only_internal' | 'reviewed'` 与 `classifyDestination(b, conversationId)`，保证 `domain !== 'reviewed'` 与 `PersonalAgents.pureOwnerPrivateDestination(b, conversationId)` 严格等价。
  - 新增 `resolveTaskDestination(b, command)` 统一校验并解析 `args.task` 的目标会话与写权限。
  - 在 `assertProposalShape(args)` 增加 `args.task && args.transport` 互斥拦截（422 `invalid_task_proposal`），杜绝跨动作形态偷渡。
  - 统一 `prepareChecked()`、`preparePureOwnerPrivate()`、`prepare()` 的分发：
    - `owner_web_dm` 的 `args.task` 维持返回 `{ owner_private: true, conversation_id }` 且不写 `pa_operations`。
    - `owner_external_dm`（已绑定飞书/微信主人 1:1 私聊）与 `owner_only_internal` 的 `args.task` 统一在 `preparePureOwnerPrivate()` 内经事务内 TOCTOU 重验后通过 `executeDelegated` 原子提交，写入 `pa_operations(state='confirmed', evidence_json='{"pure_owner_private":true}', verdict_json=NULL)` 并返回 `{ state: 'confirmed', conversation_id, result }`；`gateway-task-commands.ts` 保持对非 Web 目的地的 fail-closed 拦截不变。
    - `owner_external_dm` 外发消息保持必须携带 `args.transport`，经 `this.transport(...)` 校验后返回 `{ owner_private: true, conversation_id }`；无 `args.transport` 的消息绝不落入 `persistLocalPublication` 静默本地直写。
    - `owner_only_internal` 本地消息维持免 `decodePersonalImages` 与免审直写（含事务内 TOCTOU 重验）。
  - 统一 `attachments()` 判定为 `options.pureOwnerPrivate === true || this.pa.pureOwnerPrivateDestination(b, conversationId)`，并在 `prepareChecked()` 预收集快照阶段显式传入 `{ pureOwnerPrivate: true }` 替代原先借用 `b.conversation_id` 的隐式写法。
- 同步修复全仓同类审计发现的两处遗漏：
  - `apps/im-server/src/task-graphs.ts` 与 `apps/im-server/src/gateway-task-commands.ts`：`expireDueEventCues` 扩展支持 `{ ownerUserId, allowConversation }` 策略（兼容原有字符串入参），`task.execution.expire_waiting` 对 PA 改为基于 `pa.pureOwnerPrivateDestination(binding, conversationId) && pa.sourceAllowed(binding, conversationId, 'write')` 判定，使 Web / 飞书主人私聊 / 微信主人私聊 / `owner_only` 纯私有会话中的到期 `event_cue` 任务均能自动关闭，同时继续跳过跨圈、非主人外部及已排除会话。
  - `packages/personal-assistant/src/global-agent.ts`：`isOwnerPrivateHuman` 纳入服务端已鉴权的 1:1 主人直聊（`input.metadata.owner_direct === true && input.metadata.conversation_type === 'direct'`），使飞书/微信主人 1:1 私聊正常触发 `onProactiveActivity`，同时保持非主人私聊、共享群与 `context_only` 消息不误触发。
- 新增二维矩阵与不变量回归测试（按行为拆分为单文件 <400 行：`apps/im-server/tests/pa-pure-owner-private-fixture.ts`、`apps/im-server/tests/pa-pure-owner-private-matrix.test.ts`、`apps/im-server/tests/pa-pure-owner-private-messages-and-toctou.test.ts`、`packages/personal-assistant/tests/pa-owner-direct-proactive-activity.test.ts`），并补齐 `packages/personal-assistant/tests/personal-assistant.test.ts` 对 `pa.action.prepare` 返回 `state: 'confirmed'` 时 `PersonalAssistant.task()` 零 LLM 审核短路的断言。
- Commits：
  - `543e70212` `docs(bugfix-1179): author fix.md for PA pure-owner-private domain unification`
  - `0bf82503f` `fix(im-server): unify PA pure-owner-private destination classification`

## 验证

- **修前红测复现**：在未修改 `personal-actions.ts` 时运行 `pnpm exec vitest run apps/im-server/tests/pa-pure-owner-private-matrix.test.ts`：
  - 飞书主人 1:1 私聊 `create` 任务返回 `state: 'prepared'` 而非 `state: 'confirmed'`；
  - `attachments()` 将飞书主人 1:1 私聊附件误判为 `content_review: 'unreadable'`。
- **修后验证（均在 worktree `.worktrees/bugfix-1179-pa-pure-owner-private-domain-unification` 执行）**：
  - `pnpm exec vitest run apps/im-server/tests/pa-pure-owner-private-matrix.test.ts`：5/5 passed（覆盖 Web/飞书/微信/`owner_only` 任务 `create`/`apply`/`delete` 直出与幂等/409 冲突、`gateway-task-commands` fail-closed、`project`/`team`/外部同事/外部群/飞书非主人/改绑 `owner_open_id`/禁用通道/已排除会话、消息与附件矩阵、外部影子无 `transport` 不静默本地提交、异步 `prepareWaits` 期间 TOCTOU 降级重验、`owner_only` PA 权限隔离、`task+transport` 偷渡拒绝、`attachments()` 统一判定）。
  - `pnpm exec vitest run packages/personal-assistant/tests/personal-assistant.test.ts`：34/34 passed（含 `PersonalAssistant.task()` 收到 `state='confirmed'` 时零 `pa.review` / `pa.action.review-result` / `pa.action.commit` 短路）。
  - `pnpm build && pnpm typecheck`：全部通过。
  - 全量 `apps/im-server/tests` + `packages/personal-assistant/tests`（含 `control-http-contract` / `identity-http-contract` / `settings-http-contract` / `wechat-channel` / `personal-disclosure` / `personal-agent` / `personal-images` / `agent-privacy-groups-and-pa` / `pa-forwarded-attachments-and-agent-dm-relay`）：274/274 文件全部通过（1640+ tests passed, 0 failed）。
  - `pnpm exec vitest run apps/im-server/tests/pa-pure-owner-private-messages-and-toctou.test.ts packages/personal-assistant/tests/pa-owner-direct-proactive-activity.test.ts`：两处同类遗漏均先取得红测复现（`expire_waiting` 仅过期 Web、`onProactiveActivity` 漏飞书/微信），修后全部通过；10 个关联 Vitest 套件（99/99 tests）与 `test_test_naming_and_size_contract.py` + `test_runtime_dependency_contract.py`（19/19）全绿。
  - `./scripts/docs-check`：通过（`258 maintained Markdown sources, 77 required routes`）。
  - `pytest tests/contract/test_runtime_dependency_contract.py`：17/17 passed。
- **CI 接线核实**：`vitest.config.ts` 包含 `apps/**/*.test.ts` 与 `packages/**/*.test.ts`，`.github/workflows/ci.yml` 默认执行 `vitest run`，新增与扩展测试均自动纳入 CI 强制门禁。

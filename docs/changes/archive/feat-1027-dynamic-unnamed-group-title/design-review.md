# Design Review: feat-1027-dynamic-unnamed-group-title

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` subagent (`258a3688-7e9c-44e3-b6d8-dbe3fe77bb1e`)
- **Review Target**: `docs/changes/feat-1027-dynamic-unnamed-group-title/{spec.md,design.md,specs/im/{conversations-messages,web-chat-ux,ios-client}.md,milestones/M1/.gitkeep}` (worktree `feat-1027-dynamic-unnamed-group-title`, base HEAD `a93661a21`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 首次独立设计审查，按规范执行全量核验。
- **started_at**: `2026-12-20T01:26:44+09:00`
- **completed_at**: `2026-12-20T01:37:30+09:00`
- **duration**: `10m46s`

### Verdict

**Issues Found** — `2 CRITICAL / 4 WARNING`

### Coverage 与证据

本轮按 `full` 模式对照隔离 worktree 内真实源码、长青契约（`docs/specs/im/`）与项目规范（`AGENTS.md`、`docs/development/{change-workflow,journey-recording,skill-composition,agent-context-engineering}.md`、`tests/contract/test_client_contract_parity.py`、`scripts/{check_platform_parity,ci_change_scope}.py`）完成逐项独立核查：

1. **现状断言核验**：
   - **已核实成立**：
     - `apps/im-server/src/schema.sql`（L46-65）`conversations` 表已有 `title TEXT NOT NULL`、`title_is_custom INTEGER NOT NULL DEFAULT 0`、`creator_id TEXT NOT NULL DEFAULT ''`、`external_source TEXT`、`config_agent_id TEXT`；
     - `apps/im-server/src/conversation-name.ts`（L13-29）当前对所有 `type !== 'direct'` 均原样返回 `conversation.title`；
     - `apps/im-server/src/messaging.ts`（L453, L574, L624, L642, L1632, L1838, L1932-1963, L2060-2104）建群强制非空 `b.title.trim()`、未写 `title_is_custom`、`if (!ids.includes(p.id)) ids.unshift(p.id)` 不会把已在非首位的创建者置顶；`conversationRow`、`searchMessages`、`notification-projector.ts`（L255, L261, L326）与 `message-previews.ts`（L386-388）均已走 `conversationName(...)` 且持有 `creator_id`；`work.ts` 全量通过 `s.conversations`/`s.conversation` 投影，且 `im-gateway-inputs.ts`（L124）对 Agent `conversations(action="create")` 保持 `title: id`；
     - `apps/im-server/src/personal-actions.ts`（L297, L301）确有原始 `chat.title` 直读，`personal-agent.ts`（L526, L543）确缺 `creator_id`；
     - Web `src/IM/frontend/src/features/chat/components/new-group-modal.tsx`（L78-96, L256）与 `chat-workspace-page.tsx`（L1902-1913）确存在留空拼英文 `, `、未含建群人及 `agentIds` 排在 `userIds` 之前导致与预览反序的问题；
     - iOS `src/IM/ios/NanoIM/Features/Chat/{NewChatView,ChatAPI,ChatStore,ChatInfoView}.swift` 确存在留空拼静态标题、`title: String` 非可选、`ChatInfoView` 未实时响应标题变更；Xcode 工程使用 `PBXFileSystemSynchronizedRootGroup`，支持自动纳管新增 Swift 文件与测试符号链接。
   - **已检出偏差**：
     - 遗漏 `apps/im-server/src/task-graphs.ts`（L2042）`last_chat_title: chat?.title ?? null` 原始标题直读旁路（见 `R1-C2`）；
     - `packages/product-contracts/package.json` 未导出 `./chat` 且 `test_client_contract_parity.py`（L249-263）禁止 Web 从根桶值导入（见 `R1-C1`）；
     - `'conversation-readers'` 在 `conversation-access.ts`（L172-204）与 `gateway.ts`（L313-315）中仅覆盖成员与直聊观察者，不覆盖非成员公开群浏览者（见 `R1-W1`）；
     - 成员改名/协作退群的“更新前后对比”依赖的 `configuration-assembly.ts` / `publishCollaborationScopeTransitionEffects` 均为提交后钩子（见 `R1-W2`）；
     - Web 任务查询键（非 `["tasks"]`）、Runbook 环境变量（`IM_FRONTEND_DIST_DIR` 非 `IM_FRONTEND_DIST`）、iOS 向量 symlink 登记及 `check_platform_parity.py` 6 项旅程门禁存在偏差（见 `R1-W4`）。

2. **关键决策、用户约束与需求覆盖**：
   - 覆盖 `spec.md` 全部 5 个用户场景、2 条用户澄清（顿号 `、` 最多 3 人超 3 人加 `等`；仅对后续新建未命名群生效，历史群零误伤）与 13 条验收 Scenario；
   - 决策 1 采用 `title === '' && title_is_custom === 0` 实现零数据库迁移与历史群/测试夹具零误伤，推理扎实且回滚边界清晰，但高度依赖全服务端读路径 100% 收口（故 `R1-C2` 必须阻断修复）；
   - 决策 3 仅对 `type === 'group'` 放宽 `title` 可选并保持 `type === 'direct'` 拒空及旧客户端平滑兼容，合理；
   - 无一次性部署迁移（零 schema 变更与存量回填），符合要求。

3. **架构判断（职责边界、依赖方向与能力复用）**：
   - 符合 `AGENTS.md` / `SPEC.md` 架构红线：不触及 DSH 集成与旧 Python 内核，IM/Web/iOS 仅依赖 `@nano/product-contracts` 公开契约；
   - **复用评估**：
     - 复用 `apps/im-server/src/conversation-name.ts` 作为全服务端唯一命名投影出口、复用既有 `conversation.updated` 实时帧避免在客户端重复实现命名规则，职责归属正确；
     - 跨端纯算法应复用既有的浏览器安全子路径 `packages/product-contracts/src/client-parity.ts`（`@nano/product-contracts/client-parity`，已承载未读角标、时间分隔等全部带 `src/IM/shared/*-vectors.json` 的跨端纯算法），而非放到未作为子路径导出的 `chat.ts` 中（见 `R1-C1`）；
     - 动态群名变更检测应复用仓库已有的“事务前捕获快照 + 提交后差量广播”范式（参照 `apps/im-server/src/contact-changes.ts:captureContactChanges`），而非在多个提交后钩子中重复拼接或失去变更前状态（见 `R1-W2`）。

4. **审查安排、原型边界、Agent Context 与录屏核验**：
   - **原型边界**：本变更无新页面、新布局或新增交互控件，仅替换既有建群输入框 `placeholder` 与实时同步群名文案；按 `frontend-experience-review/references/prototype-and-runbook.md#原型的判断范围` 跳过 `prototype.html` 合理，无遗漏也无过度原型；
   - **Agent Context**：已核对 `packages/dsh-integration/src/global-mode.ts`（L234-236）、`packages/product-contracts/src/im-gateway-inputs.ts`（L124）及 `packages/personal-assistant/src/inbox.ts`（L956），不新增/修改工具 schema、返回状态字段、Prompt 或随包内置 Skills，无需独立 `agent-context-review`；
   - **审查编组**：已选 `change-code-review` + `product-journey-review` 并要求真实隔离 IM + 构建 Web 前端浏览器端到端实测，未降级为纯静态/单测；iOS 按“简单字段/已有控件绑定 + 跨端共享向量”采用 `xcodebuild test` 与合约校验，与验证深度表一致；
   - **关键旅程录屏**：存在明确可见的动态占位预览与实时改名交互旅程却标记为“不录”，按规范记为 `WARNING`（见 `R1-W3`）。

5. **Delta-spec 与 Milestone 核验**：
   - 3 份 delta-spec 均锚定正确 canonical target，经 `./scripts/docs-check` 验证通过（`256 maintained Markdown sources, 77 required routes`）；
   - `MODIFIED Requirements` 完整保留原有仍适用的全部 Scenario（`conversations-messages.md` 保留两条私聊投影 Scenario，`ios-client.md` 保留就地改名不打断阅读 Scenario）；
   - `specs/im/conversations-messages.md`（L26, L37）对 `conversation.updated` 受众写“在线查看者”，需与实际实现收窄为“在线成员”（见 `R1-W1`）；
   - `五端对齐矩阵` 通过 `parse_platform_parity_matrix` 格式校验，但实跑 `python3 scripts/check_platform_parity.py` 对 M1 计划文件清单检出 6 项 `[JOURNEY_MISSING]`（`people`/`settings`/`account` × `Web`/`iOS`），须在设计文档与 M1 退出标准明确 `review.md` 闭环分工（见 `R1-W4`）。

### 历史问题闭环

首次审查（Round 1），无历史遗留问题。

### Issues

- **`R1-C1` [CRITICAL] — `formatUnnamedGroupTitle` 落在 `packages/product-contracts/src/chat.ts` 并经根桶重导出，违反浏览器安全子路径合约且将阻断 Web 构建与合约测试**
  - **位置**：`design.md` §现状分析 (L13)、§关键决策 #2 (L114)、§接口与数据流 (L158-174)、§Milestones M1 范围与退出标准 (L274)。
  - **证据**：
    1. `packages/product-contracts/package.json`（L6-175）未声明 `./chat` 子路径导出；
    2. `tests/contract/test_client_contract_parity.py`（L249-263，`test_web_frontend_avoids_node_bound_product_contracts_root_barrel`）明文禁止 `src/IM/frontend/src/**/*.ts*` 对 `'@nano/product-contracts'` 根桶执行运行时值导入，防止 Rollup 将根桶中的 `node:crypto` 拉入浏览器包；
    3. 仓库既有跨端纯算法（`computeUnreadBadgeTotal`、`computeConversationUnreadSegments`、`timelineDividerMessageIds`、`selectUnreadThreadJumpTarget`）统一位于已导出的浏览器安全子路径 `packages/product-contracts/src/client-parity.ts`（`@nano/product-contracts/client-parity`，且 `index.ts:218` 已重导出）。
  - **未修后果**：实施者按设计将纯函数写入 `chat.ts` 且不修改 `package.json` 导出表时，Web `NewGroupModal` 无法导入 `@nano/product-contracts/chat`；若退而从 `@nano/product-contracts` 根桶导入，将直接导致前端构建风险与 `pytest tests/contract/test_client_contract_parity.py` 失败。
  - **修订要求**：改为将 `formatUnnamedGroupTitle`、`UnnamedGroupMemberName`、`UNNAMED_GROUP_TITLE_MAX_MEMBERS` 放入既有的浏览器安全子路径 `packages/product-contracts/src/client-parity.ts`（或若坚持独立模块，则在 `packages/product-contracts/package.json` 显式声明浏览器安全子路径导出），在 `design.md` 明确 Web 仅从该子路径导入（不从根桶值导入），并同步更新 M1 范围清单。

- **`R1-C2` [CRITICAL] — `apps/im-server/src/task-graphs.ts` 漏收口 `last_chat_title` 原始 `conversations.title` 直读旁路**
  - **位置**：`design.md` §现状分析 (L25)、§关键决策 #1 (L110) 与 #4 (L142)、§风险与回退 #1 (L247)。
  - **证据**：
    1. `design.md` 仅识别出 `task-graphs.ts` 中 `projection()`（L657）直接返回 `c.title`；
    2. 核查 `apps/im-server/src/task-graphs.ts`（L612-615, L2016-2043）发现，`get()` 投影每个任务节点时调用 `const chat = this.chat(n.last_chat_id, user)`（底层走 `conversationAccess`，直接 `SELECT * FROM conversations`），并在 L2042 原样返回 `last_chat_title: chat?.title ?? null`；该字段属于公开 HTTP 契约 `packages/product-contracts/src/im-task-http.ts`（L25）与 iOS `src/IM/ios/NanoIM/Features/Tasks/TaskModels.swift`（L61）。
  - **未修后果**：在决策 1 的零迁移方案（未命名群落库 `title = ''`、`title_is_custom = 0`）下，任何关联未命名群作为 `last_chat_id` 的任务节点均会向 Web/iOS/Agent 暴露空字符串 `last_chat_title: ""`，直接打破零空标题不变式与 `spec.md` 场景 3。
  - **修订要求**：在 `design.md` 将 `task-graphs.ts` 的 `get()` 节点 `last_chat_title`（L2042）与 `projection()`（L657）一并纳入收口范围，统一经同一 `conversationName(...)` 投影辅助函数输出（注意 `this.personalRead` 场景下以 `this.personalRead.agentUserId` 作为 `readerId`），并在 M1 后端测试覆盖任务图 `get` 返回的 `conversation.title` 与 `nodes[].last_chat_title`。

- **`R1-W1` [WARNING] — `'conversation-readers'` 实时广播受众断言错误，未覆盖非成员公开群查看者，且与 delta-spec 措辞矛盾**
  - **位置**：`design.md` §现状分析 (L21)、§关键决策 #4 (L151)；`specs/im/conversations-messages.md` (L26, L37)。
  - **证据**：
    1. `apps/im-server/src/gateway.ts`（L312-315）中 `'conversation-readers'` 由 `conversationReaderIds(db, frame.conversation_id, ...)` 计算；
    2. `apps/im-server/src/conversation-access.ts`（L172-204）仅返回 `conversation_participants` 成员与直聊 `directAgentOwners`，明确注明 `"Unique eligible member and owner user IDs; public-group visitors keep polling."`；
    3. 现行长青契约 `docs/specs/im/conversations-messages.md`（L976）与本单 `spec.md`（L58, L109, L115）同样仅承诺向在线成员/直聊观察者广播 `conversation.updated`。
  - **未修后果**：实施或验收人员按 `design.md` / delta-spec 验收“非成员公开群浏览者实时收到 `conversation.updated`”会误判实现缺陷，或错误放宽 `conversationReaderIds` 导致向无关用户过度扇出。
  - **修订要求**：修正 `design.md`（L21, L151）删除关于 `'conversation-readers'` 覆盖“非成员公开群浏览者”的不实陈述，明确非成员公开群浏览者沿用既有 HTTP 读取/刷新；同步将 `specs/im/conversations-messages.md`（L26, L37）的“在线查看者”收窄为“在线成员”（与既有 L976 口径一致）。

- **`R1-W2` [WARNING] — 成员改名与协作退群的“更新前后投影名对比”在现有组装钩子中存在提交后时序缺口**
  - **位置**：`design.md` §关键决策 #4 (L144-146)、§风险与回退 #3 (L250-251)、§Milestones M1 (L274)。
  - **证据**：
    1. `apps/im-server/src/configuration-assembly.ts`（L9-25）中 `observeCommitted(agent, created, at)` 在 `control.ts:877` 事务提交**之后**触发，此时 `users.display_name` 已被覆盖且未传入旧名或旧标题；
    2. `apps/im-server/src/collaboration.ts`（L357-364, L481-512）中 `applyCollaborationScopeTransitionInTx` 在事务内即已执行 `DELETE FROM conversation_participants`，提交后的 `publishCollaborationScopeTransitionEffects` 既无移除前成员集合，`ScopeTransitionEffects` 也尚无动态群标题变更字段；
    3. `apps/im-server/src/control.ts`（L333-470）的 `convergeAgentProfileFromNode` 与 `gateway.ts`（L688-726）单事务批量收敛多个 Agent 时同样未捕获改前群名快照，也未说明同一保存同时“改名 + 协作范围退群”的去重及已解散群（`dissolved_at IS NOT NULL`）是否跳过广播。
  - **未修后果**：按文档直接挂接现有后置钩子将拿不到变更前投影名，要么无法实现“第 4 位以后成员改名不误广播”的退出标准，要么在协作自动退群时漏发或重复发送 `conversation.updated`。
  - **修订要求**：在 `design.md` 决策 #4 明确采用与现有 `captureContactChanges`（`apps/im-server/src/contact-changes.ts:44`）一致的 **事务前捕获未解散动态群旧标题 + 事务提交后重算并仅对变化群广播** 机制（在 `ConfigurationDependencies`、`identity-routes.ts`、`control-routes.ts`、`gateway.ts`、`messaging.ts` 与 `collaboration.ts` 统一使用，自然去重叠加变更并跳过已解散群 `dissolved_at IS NOT NULL`）。

- **`R1-W3` [WARNING] — 关键旅程录屏判定为“不录”，与本变更明确的可见端到端交互旅程不相称**
  - **位置**：`design.md` §本次审查安排 — 关键旅程录屏 (L235)。
  - **证据**：
    1. `change-design-reviewer/SKILL.md`（L21）明确要求：“有可见旅程却写不录、或无可见面却安排录屏，均作为 WARNING”；
    2. `docs/development/journey-recording.md`（L9-13）将“不录”限定为可见旅程不变的评测、CI、内部重构与纯后端修复；
    3. 本变更面向用户直接改变了建群弹窗实时占位预览（0/1/2/3/4 人动态切换）、留空建群、成员增删与改显示名后的群名实时无刷新更新、手动改名锁定及空名拒绝，且 `design.md`（L233, L266）本就规划了隔离真实 IM + Web 浏览器完整端到端实操旅程。
  - **未修后果**：交付物缺失直观可回看的前端动态预览与实时更新录屏证据，违反本仓录屏评估标准。
  - **修订要求**：将 `design.md` L235 修订为在 `product-journey-review` 同一隔离浏览器现场录制 1 段约 30–60 秒的 Web 端关键旅程 MP4（覆盖留空建群占位预览 → 建群 → 加人/移人/改显示名实时刷新 → 手动改名锁定），按 `docs/development/journey-recording.md` 存至 `~/.cache/nano-evidence/journeys/feat-1027-dynamic-unnamed-group-title/`（含 `README.md`，不入仓，仅在最终回复交付本机路径与章节）。

- **`R1-W4` [WARNING] — Web 任务查询键、iOS 向量/详情同步细节、Runbook 环境变量与 `check_platform_parity.py` 门禁时机存在多处可执行误差**
  - **位置**：`design.md` §关键决策 #4 (L148-149)、§Runbook for Reviewer (L262)、§Milestones M1 (L274)。
  - **证据**：
    1. **Web 任务查询键不存在 `["tasks"]`**：实际承载任务关联会话标题的 React Query 键为 `["task-graphs"]`（`src/IM/frontend/src/features/tasks/task-graphs-api.ts:162,232,304,320,350`）、`["task-write-conversations"]`（`task-focus-desk.tsx:125`、`task-editor.tsx:79`）与 `["task-conversation", cid]`（`task-editor.tsx:84`）；同时 Web（`use-global-message-toast.ts:327`）与 iOS（`ChatStore.swift:2210`）处理 `conversation.updated` 时未失效消息引用预览缓存（`invalidateMessagePreviews`），可能使已缓存引用卡片在 60s TTL 内滞留旧群名；
    2. **Runbook 环境变量名错误**：`design.md` L262 写成 `IM_FRONTEND_DIST`，但 `apps/im-server/src/server.ts:682` 实际读取 `process.env.IM_FRONTEND_DIST_DIR`；
    3. **iOS 向量 symlink 与 `ChatInfoView` 观察源不完整**：`tests/contract/test_client_contract_parity.py:199-211` 要求共享向量在 `src/IM/ios/Tests/` 下建 tracked symlink 并登记到 `test_shared_golden_vectors_are_symlinked_into_ios_tests`，`design.md` 未列出该 symlink 及合约测试更新；且 `ChatInfoView.swift` 若仅监听 `store.conversations` 会遗漏 `store.inspectedConversation`（以及编辑态取消关闭后的最新标题同步）；
    4. **`check_platform_parity.py` 关键旅程门禁时机冲突**：实跑 `python3 scripts/check_platform_parity.py --head-ref unit/feat-1027-dynamic-unnamed-group-title --changed-files packages/product-contracts/src/im-chat-http.ts apps/im-server/src/control-routes.ts apps/im-server/src/identity-routes.ts src/IM/frontend/src/features/chat/components/new-group-modal.tsx src/IM/ios/NanoIM/Features/Chat/NewChatView.swift` 返回退出码 1 与 6 项 `[JOURNEY_MISSING]`（`people/Web`、`people/iOS`、`settings/Web`、`settings/iOS`、`account/Web`、`account/iOS`）；在 `review.md` 补齐 6 行 `retained` 表前，M1 `[worker]` 退出标准第 5 条要求通过该脚本将必然失败。
  - **未修后果**：worker 实施时可能误失效无效查询键 `["tasks"]`、在非根目录启动 Runbook 时静默加载错前端产物、漏配 iOS 向量 symlink 或在无 `review.md` 阶段被 `check_platform_parity.py` 卡死。
  - **修订要求**：修正 `design.md` 中的精确任务查询键并补充 `conversation.updated` 失效消息引用预览缓存；Runbook 改为 `IM_FRONTEND_DIST_DIR`；补齐 `src/IM/ios/Tests/group-title-vectors.json` symlink、合约测试登记与 `ChatInfoView` 双源同步说明；在审查安排与 M1 退出标准明确 `check_platform_parity.py` 的 6 项 `retained` 复核表归属 `review.md` 收口验证（M1 worker 阶段仅需确认 5 行矩阵与改动范围合法，最终整单脚本在 `review.md` 落盘后全绿）。

### Recommendations

- **`R1-R1`**：建议在 `design.md` 决策 #1 或接口契约中显式注明：`createConversation` 仅在 `type === 'group'` 且 `title.trim()` 非空时写入 `title_is_custom = 1`，`type === 'direct'` 必须保持 `title_is_custom = 0`（防止实现误写导致新私聊破坏查看者视角投影）。
- **`R1-R2`**：`apps/im-server/src/messaging.ts` 的 `members()`（L283）与 `listMembers()`（L373）当前读取 `u.display_name`，而 `notification-projector.ts`（L261）使用 `COALESCE(ap.display_name, u.display_name)`；建议本次在 `task-graphs.ts` 与动态群名共享查询 helper 中统一采用 `COALESCE(ap.display_name, u.display_name) AS display_name`，避免异常恢复场景下 `users` 与 `agent_profiles` 显示名短暂漂移。

### Author Resolutions

- **`R1-C1` (`accepted`)**：已核实 `packages/product-contracts/package.json` 未暴露 `./chat` 且 `tests/contract/test_client_contract_parity.py:249` 禁止 Web 从根桶值导入。已修订 `design.md`（§现状分析、§可复用能力、§架构总览、§关键决策 #2、§接口与数据流、§五端对齐矩阵、§Milestones M1），将 `formatUnnamedGroupTitle`、`UnnamedGroupMemberName`、`UNNAMED_GROUP_TITLE_MAX_MEMBERS` 统一落入浏览器安全子路径 `packages/product-contracts/src/client-parity.ts`（Web 仅从 `@nano/product-contracts/client-parity` 导入）。
- **`R1-C2` (`accepted`)**：已核实 `apps/im-server/src/task-graphs.ts:2042` 的 `last_chat_title: chat?.title ?? null` 同样直读原始 `conversations.title`。已修订 `design.md`（§现状分析、§架构总览、§关键决策 #1/#4、§本次审查安排、§风险与回退、§Runbook、§Milestones M1），将 `task-graphs.ts` 的 `projection()`（L657）与 `get().nodes[].last_chat_title`（L2042）一并纳入同一 `conversationName(...)` 投影 helper 收口并补入后端测试退出标准。
- **`R1-W1` (`accepted`)**：已核实 `conversation-access.ts:172-204` 中 `conversationReaderIds` 仅覆盖成员与直聊观察者（公开群非成员访客沿用 HTTP 读取/轮询）。已修订 `design.md`（§现状分析、§关键决策 #4、§接口与数据流、§契约层增量）及 `specs/im/conversations-messages.md`（将“在线查看者”统一收窄为“在线成员”）。
- **`R1-W2` (`accepted`)**：已核实 `observeCommitted` 与 `publishCollaborationScopeTransitionEffects` 均在事务提交后执行，缺乏改前标题快照。已修订 `design.md`（§现状分析、§可复用能力、§架构总览、§关键决策 #4、§接口与数据流、§风险与回退 #3、§Milestones M1），明确采用参照 `captureContactChanges` 的事务前捕获 + 提交后差量广播器 `captureDynamicGroupTitles(ctx, scope)`，统一挂载到 `messaging.ts`、`identity-routes.ts`、`configuration-assembly.ts` / `control.ts`、`control-routes.ts` 与 `gateway.ts`，自然覆盖叠加变更去重并跳过已解散群。
- **`R1-W3` (`accepted`)**：已按 `docs/development/journey-recording.md` 与 `change-design-reviewer` 规范，将 `design.md`（§本次审查安排、§五端对齐矩阵、§Runbook、§Milestones M1）修订为在隔离真实 IM + Web 构建产物现场录制 1 段约 30–60 秒的关键旅程 MP4（保存至 `~/.cache/nano-evidence/journeys/feat-1027-dynamic-unnamed-group-title/`，含 `README.md`，不入仓）。
- **`R1-W4` (`accepted`)**：已逐一修正全部 4 处细节（见 `design.md` §现状分析、§关键决策 #4、§接口与数据流、§五端对齐矩阵、§本次审查安排、§Runbook、§Milestones M1）：① Web 任务查询键修正为 `["task-graphs"]`、`["task-write-conversations"]`、`["task-conversation", cid]`，并在 Web `use-global-message-toast.ts` 与 iOS `ChatStore.swift` 收到 `conversation.updated` 时失效消息引用预览缓存；② Runbook 环境变量修正为 `IM_FRONTEND_DIST_DIR`；③ 补列 `src/IM/ios/Tests/group-title-vectors.json` tracked symlink、`tests/contract/test_client_contract_parity.py` 登记与 `ChatInfoView.swift` 对 `store.conversations` + `store.inspectedConversation` 双源同步（含取消编辑后同步）；④ 在审查安排、Runbook 与 M1 退出标准中明确 `check_platform_parity.py` 6 项既有关键旅程（`people`/`settings`/`account` × `Web`/`iOS`）的 `retained` 核验表归属 Gate 4 `review.md` 收口。
- **`R1-R1` (`accepted`)**：已在 `design.md` §架构总览、§关键决策 #1/#3 与 §Milestones M1 明确 `createConversation` 仅对 `type === 'group'` 且非空 `title.trim()` 写 `title_is_custom = 1`，`type === 'direct'` 必须保持 `title_is_custom = 0` 并纳入后端回归测试。
- **`R1-R2` (`accepted`)**：已在 `design.md` §关键决策 #4 与 §接口与数据流明确 `listConversationTitleMembers`、`task-graphs.ts` 及 `messaging.ts` 的 `members()` / `listMembers()` 统一采用 `COALESCE(ap.display_name, u.display_name) AS display_name`。

## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` subagent (`258a3688-7e9c-44e3-b6d8-dbe3fe77bb1e`)
- **Review Target**: `docs/changes/feat-1027-dynamic-unnamed-group-title/{design.md,specs/im/conversations-messages.md,design-review.md}` (worktree `feat-1027-dynamic-unnamed-group-title`, base HEAD `a93661a21`)
- **review_mode**: `delta`
- **mode_reason**: Round 2 改动聚焦于闭环 Round 1 的 2 项 CRITICAL、4 项 WARNING 与 2 项 Recommendations（将 `formatUnnamedGroupTitle` 移入浏览器安全子路径 `client-parity.ts`、引入 `captureDynamicGroupTitles` 事务前捕获机制、补齐 `task-graphs.ts` `last_chat_title` 收口、修正广播受众/缓存键/Runbook 环境变量/iOS 向量 symlink/录屏计划及 `check_platform_parity.py` 分工），属于有界设计修订，未变更原始需求与核心三态持久化语义；按规范采用 `delta` 核查全部变动及波及面，未受影响项沿用 Round 1 证据。
- **started_at**: `2026-12-20T02:08:26+09:00`
- **completed_at**: `2026-12-20T02:10:00+09:00`
- **duration**: `1m34s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与证据

本轮采用 `delta` 模式，重点核查 Round 2 全部设计修订及其对既有代码装配入口的波及面，并确认无残留陈旧表述：

1. **共享浏览器安全子路径与跨端向量波及核验（`R1-C1`、`R1-W4`）**：
   - `packages/product-contracts/package.json` 已导出 `./client-parity`，`packages/product-contracts/src/index.ts:218` 已重导出 `./client-parity.js`；核查 `packages/product-contracts/src/client-parity.ts`（L1-12）与 `scripts/generate-client-contracts.ts`（L20-26），新增 `formatUnnamedGroupTitle` / `UnnamedGroupMemberName` / `UNNAMED_GROUP_TITLE_MAX_MEMBERS` 不引入 `node:*` 依赖且不影响 `UserStreamNotificationHint` 代码生成解析；
   - `design.md`（L13, L45, L55, L72, L117-118, L173-189, L239, L291）全链路统一 Web 仅从 `@nano/product-contracts/client-parity` 导入，并补齐 `src/IM/ios/Tests/group-title-vectors.json` tracked symlink 与 `tests/contract/test_client_contract_parity.py` 登记。
2. **全读路径收口与 `task-graphs.ts` 波及核验（`R1-C2`、`R1-R2`）**：
   - 复核 `apps/im-server/src/task-graphs.ts`（L612-658, L2016-2043），除 `projection()`（L657）与 `get().nodes[].last_chat_title`（L2042）外无其他会话标题输出点，`design.md`（L25, L86, L113, L148, L249, L263, L281, L291）已将两处统一收口至 `conversationName(...)` 并指定 `this.personalRead.agentUserId` 作为 PA 读视角；
   - 复核 `apps/im-server/src/messaging.ts`（L283 `members()`、L373 `listMembers()`），两处 SQL 均已 `LEFT JOIN agent_profiles ap`，改用 `COALESCE(ap.display_name, u.display_name) AS display_name` 无新增表连接与性能开销。
3. **事务前捕获 + 提交后差量广播装配核验（`R1-W1`、`R1-W2`）**：
   - 检索 `apps/im-server/src/` 全部 `applyCollaborationScopeTransitionInTx` 调用方，仅有 `control.ts:455`（`convergeAgentProfileFromNode`）与 `control.ts:842`（`ConfigOperations.commit`）两处；
   - 复核 `gateway.ts`（L606-610, L699-726）、`control-routes.ts`（L466-481）、`control.ts`（L803-878）、`identity-routes.ts`（L926-934）与 `messaging.ts`（L1632, L2060-2104），`captureDynamicGroupTitles(ctx, scope)` 挂载位置均与既有 `captureContactChanges` 对称，位于写事务前捕获未解散（`dissolved_at IS NULL`）动态群旧标题、提交后重算并仅对变化群向 `'conversation-readers'`（在线成员）广播一次 `conversation.updated`，自然去重同事务“改名 + 协作自动退群”叠加变更；
   - `design.md`（L21, L153, L255）与 `specs/im/conversations-messages.md`（L26, L37）均已将实时推送受众准确收窄为“在线成员”，与 `conversation-access.ts:172-204` 及 `docs/specs/im/conversations-messages.md:976` 完全一致。
4. **客户端缓存、录屏、Runbook 与门禁验证（`R1-W3`、`R1-W4`、`R1-R1`）**：
   - Web 任务查询键（`["task-graphs"]`、`["task-write-conversations"]`、`["task-conversation", cid]`）、Web/iOS `invalidateMessagePreviews`、iOS `ChatInfoView` 双源同步（`store.conversations` + `store.inspectedConversation` 及取消编辑后同步）、Runbook `IM_FRONTEND_DIST_DIR`、30–60s Web 关键旅程录屏计划、新建私聊保持 `title_is_custom = 0`、以及 `check_platform_parity.py` 6 项既有旅程 `retained` 表归属 Gate 4 `review.md` 均已逐条落入 `design.md` 及 M1 退出标准；
   - 全量检索确认 `design.md` 与 `specs/` 中无残留陈旧路径、变量名或受众表述；`./scripts/docs-check`（`257 maintained Markdown sources, 77 required routes`）与 `python3 scripts/check_platform_parity.py`（文档阶段校验）均通过。
5. **未受影响项延续（`retained_from: Round 1`）**：
   - `spec.md` 全部 13 条 Scenario、零数据库迁移三态存储设计（`title === '' && title_is_custom === 0`）、`POST /im/v1/conversations` `title` 可选校验与旧客户端兼容、Web `NewGroupModal` 真人优先排序修复、iOS `NewChatView` 点选序、原型跳过判定、Agent Context 无工具/Skill 变更判断、`specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md` 内容均未发生破坏性变化，沿用 Round 1 全量核查证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — 迁移至 `packages/product-contracts/src/client-parity.ts`，Web 仅从浏览器安全子路径导入 | `design.md` L13, L45, L55, L117-118, L173-189, L239, L291；已核实 `package.json` 导出 `./client-parity` 且 `generate-client-contracts.ts` 无冲突 | `closed` |
| `R1-C2` | `accepted` — 同步收口 `task-graphs.ts` `get().nodes[].last_chat_title`（L2042）与 `projection()`（L657） | `design.md` L25, L86, L113, L148, L249, L263, L281, L291；已复核 `task-graphs.ts` 无其他会话标题直读点 | `closed` |
| `R1-W1` | `accepted` — 修正 `'conversation-readers'` 受众描述并将 delta-spec 收窄为“在线成员” | `design.md` L21, L153, L255；`specs/im/conversations-messages.md` L26, L37；与 `conversation-access.ts:172-204` 一致 | `closed` |
| `R1-W2` | `accepted` — 改用事务前捕获 + 提交后差量广播器 `captureDynamicGroupTitles(ctx, scope)` 统一挂载 | `design.md` L29-30, L56, L87, L151-158, L198, L267, L291；已复核 `applyCollaborationScopeTransitionInTx` 全部调用方与 `gateway.ts:606` 事务边界 | `closed` |
| `R1-W3` | `accepted` — 修订为录制 1 段 30–60s Web 关键旅程 MP4 存至 `~/.cache/nano-evidence/journeys/feat-1027-dynamic-unnamed-group-title/` | `design.md` L239, L249, L251, L282, L285, L291；与 `docs/development/journey-recording.md` 相称 | `closed` |
| `R1-W4` | `accepted` — 逐项修正 Web 任务查询键、双端引用预览失效、Runbook `IM_FRONTEND_DIST_DIR`、iOS symlink/双源同步及 `check_platform_parity.py` 6 项 `retained` 归属 | `design.md` L14, L35, L39-40, L45-46, L160-162, L193, L242, L249, L278, L283, L291；`./scripts/docs-check` 通过且无陈旧表述残留 | `closed` |
| `R1-R1` | `accepted` — 明确仅 `type === 'group'` 且非空 `title.trim()` 写 `title_is_custom = 1`，私聊保持 `0` | `design.md` L85, L105, L136, L249, L291 | `closed` |
| `R1-R2` | `accepted` — 统一 `COALESCE(ap.display_name, u.display_name) AS display_name` | `design.md` L146, L150, L198；已核实 `messaging.ts:283,373` 已连 `agent_profiles` | `closed` |

### Issues

无。

### Recommendations

无。

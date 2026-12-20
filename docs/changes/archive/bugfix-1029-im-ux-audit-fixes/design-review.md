# Design Review: bugfix-1029-im-ux-audit-fixes

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` (`61c78571-5d23-4c56-bd33-92885fc62e99`)
- **Target**: `docs/changes/bugfix-1029-im-ux-audit-fixes/`（`incident.md`、`design.md`、`specs/im/{conversations-messages,web-chat-ux,ios-client}.md`、`milestones/M1..M4`）@ worktree baseline `origin/develop` (`c073e9e5e18a04c20181b93fac5e6fb02e82e5f2`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮（R1）独立设计审查，无历史 Round，按规范执行全量 `full` 核查。
- **started_at**: `2026-12-20T21:19:59+09:00`
- **completed_at**: `2026-12-20T21:34:30+09:00`
- **duration**: `14m31s`

### Verdict

- **Status**: `Issues Found`
- **Counts**: `4 CRITICAL / 5 WARNING`（另有 `3 Recommendations`）

### Coverage 与证据

本轮从 worktree（`/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-1029-im-ux-audit-fixes`）真实生产代码组装入口、长青契约 `docs/specs/im/*.md`、本仓门禁脚本 `scripts/{check_change_unit_archived,check_platform_parity,check_desktop_acceptance,ci_change_scope,docs_check}.py` 及原始排查复现包 `ux-diagnostics/`（`ux-review.md` 与 6 个诊断测试文件共 28 个复现用例）逐项独立核查：

1. **现状断言与真实代码核对**：
   - **IM 服务端（`M1`）**：核实了 `apps/im-server/src/lexical-search.ts:4-17, 139-221`、`message-search.ts:160-206`、`messaging.ts:797-814, 1819-1866`、`message-previews.ts:464-510`、`read-history.ts:93-129`、`threads.ts:231-248` 与真实写库入口 `message-records.ts:611-620`。发现两处关键偏差：一是真实消息创建路径 `message-records.ts:612` 在 `UPDATE messages SET attachment_annotation_json=?`（L616-620）**之前**就调用了 `syncMessageFts`，导致按当前 `M1` 文件范围实施后所有新发出的批量批注在运行时仍无法进入 FTS5 索引（`R1-C1`）；二是人类搜索接口命中片段（`snippet`）实际在 `messaging.ts:1849-1863` 生成而非 `design.md:125` 所写的 `message-search.ts`（`R1-W2`）。
   - **Web 发送、草稿、转发与选区（`M2`）**：核实了 `optimistic-send-store.ts:354-392, 614-657, 705-720, 749-831`、`components/send-attempt-store.ts:186-285`、`components/composer-draft-store.ts:146-244, 334-361`、`components/optimistic-send-bubble.tsx:252-315`、`chat-workspace-page.tsx:2224-2253`、`components/message-pane.tsx:838-917`、`components/thread-column.tsx:186-265, 740-815, 907-925`、`components/forward-message-modal.tsx:61-108`、`components/message-selection-utils.ts:28-34, 89-138` 与 `components/message-selection-shortcut.tsx:183-197`。`#01`、`#03`（Web）、`#07`、`#09`、`#10`、`#16`、`V1` 的根因定位成立，但转发窗口本地源消息预览 `ForwardMessageModal.sourcePreviewText`（L86-108）及话题点击「回复」时的本地引用横幅 `ThreadColumn.replyToThreadMessage`（L907-925）对空 `content` 批量批注仍产出空串，且 `design.md:134` 要求修改的 Web `ThreadColumn` 未列入任何 milestone 范围（`R1-W2`）。
   - **Web 文件面板、批注与右侧 Agent Work 侧栏（`M3`）**：核实了 `artifacts/artifact-types.ts:210-229`、`artifact-context.tsx:293-412`、`artifact-content-view.tsx:560-952, 1270-1337, 1687-1733, 2618-2635`、`attachment-annotations.ts:81-220`、`attachment-annotations-panel.tsx:259-408`、`sidebar-agent-work-stream.ts:296-445, 507-808`、`sidebar-agent-work-view.tsx:1331-1405, 1470-1510, 1661-1695`、`components/identity-card-popover.tsx:570-615, 749-760` 及本机直连链路 `desktop/desktop-work-stream.ts`、`apps/desktop/src/host_server.rs:4606`、`apps/node/src/main.ts:2244-2325`、`packages/personal-assistant/src/node-work-store.ts:640-699, 825-874`。发现 `#20` 在 `local_direct` 模式下改走中心 `workReads.items` 既违反 `desktop-client.md` 长青契约又存在 `im_seq_offset` 坐标系错位缺陷（`R1-C2`），以及 `#04` 跨宿主消息切换未清理旧 `threadRootMessageId`、`#27` 遗漏 `artifact-types.ts` 范围（`R1-W4`）。
   - **原生 iOS 客户端（`M4`）**：核实了 `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift:2665-2755, 2855-3320`、`ChatModels.swift:337-390`、`ThreadView.swift:230-280, 684-714`、`ChatMessageView.swift:393-416`、`MessageReferences.swift:674-722`、`Storage/CachedThreadReply.swift:55-193` 与 `UI/MarkdownView.swift:124-154`。发现三处实质问题：`CachedThreadMessage` 设计引用了 iOS 代码库中根本不存在的 `ChatAttachmentAnnotation` 类型与 `ChatMessage.attachment_annotation` 属性，直接导致编译失败（`R1-C3`）；原生 iOS `ForwardMessageSheet`（`MessageReferences.swift:688-721`）存在与 Web 完全相同的 `#03` 搜索隐藏已选目标盲发漏洞与 `#15` 批量批注空摘录问题（`R1-W1`、`R1-W2`）；`V4` 遗漏了 `ux-review.md` 已点名的 `ChatModels.swift:379-390`（`availableReply(quotedText:)` 仍用 `prefix(1200)` 按扩展字素截断，`R1-W3`）。

2. **需求覆盖与用户约束核对（27 项已复现问题 + `V1`–`V4` + `#01-iOS`）**：
   - 用户澄清 Q1（保持「全部发送 = 单条原子消息（上限 50 条、单条 4,000 字）」、超限原地拦截不清空输入并指明超限项、取消跨 50 个文件静默淘汰）、Q2（全部问题一次性解决）、Q3（从产品经理视角给出好理解且丝滑的交互：`#03` 搜索隐藏已选自动清选并禁用发送、`#12` 悬浮批注未提交文字按锚点内存独立暂存）在 `incident.md` 与 `design.md` 中保真落实。
   - 全部 32 项子问题均在 `design.md` 有对应条款，但 `#14`（新消息实时入 FTS 索引与搜索 `snippet`）、`#15`（双端转发弹窗与本地回复横幅摘要）、`#03`（iOS 端同构盲发漏洞）、`#04`（旧 `threadRootMessageId` 残留）、`#20`（Desktop `local_direct` 跨页水合）与 `V2`/`V4`（iOS 类型接地与 `ChatModels.swift` 截断落点）需修正下方阻塞项后方能真正闭环。

3. **架构职责、依赖方向与既有能力复用判断**：
   - **包边界与既有能力复用**：`M1` 抽出 `apps/im-server/src/annotation-text.ts` 统一承接结构化批注检索源文本与短摘要，并复用 `MESSAGE_FTS_TOKENIZER_VERSION` 启动自动重建 `messages_fts`，零 DDL 迁移、无运维脚本负担（建议同时让 `threads.ts:232-247` 既有内联 JSON 摘要可按需对齐，不造双套格式）；`M2` 复用 `send-attempt-store.ts` 既有 `enqueueSeq` + tombstone + `keyGeneration` 幂等机制将持久化前移至入队瞬间，职责清晰。
   - **架构违例点（`R1-C2`）**：`AGENTS.md` 红线仅限制 `apps/node` 经 `@nano/dsh-integration/client` 管子进程及跨包相对导入，**并未禁止**在 `packages/product-contracts/src/desktop-local-wire.ts` / `apps/desktop` / `apps/node` 扩展只读本机 Work 查询或由 `apps/node` 本机直连快照补齐轮次步骤。`design.md:30, 107` 为规避触碰 `desktop-local-wire` 与 `apps/node`，让桌面 `local_direct` 反向请求中心 IM `workReads.items`，打破了本机直连与中心中转的职责边界和坐标空间隔离，必须回到本机链路收口。
   - **随包内置 Skill 与离线评测底座核对**：本单不新增/修改任何模型工具 schema、Prompt、权限模式或 `assemblePersonalAssistantRuntime` 宿主钩子，无需同步 `packages/personal-assistant/assets/skills/` 或 `evals/`，不触发 `agent-context-review`。

4. **前端体验、原型边界与审查/录屏安排核对**：
   - **原型边界（`prototype-and-runbook.md#原型的判断范围`）**：本单全部界面改动均为既有组件内的状态保护、错误前置拦截与已有交互契约恢复，无新页面构图或多步导航重设计，不生成 `prototype.html` 符合规范；`#03` 自动清选禁用发送、`#12` 按锚点内存暂存免确认弹窗打断均符合“Let the UI speak for itself”原则。
   - **审查与关键旅程录屏安排**：选择 `change-code-review` + `frontend-experience-review` + `product-journey-review` 并在保活的隔离真实 IM + Web 栈实测 + 录制 `1440×900` 关键旅程 MP4，与可见影响面相称；但遗漏了修改 `artifact-content-view.tsx` `<video>`（及潜在剪贴板调用）触发的本仓强制 PR 门禁 `scripts/check_desktop_acceptance.py` 与 `桌面原生验收表` 安排（`R1-W5`）。

5. **五端对齐矩阵、delta-specs 与 Milestones 并行边界核对**：
   - `## 五端对齐矩阵` 五行平台名与处置枚举符合 `docs_check.py` 与 `check_platform_parity.py` 语法要求，但 `iOS` 漏同步 `#03`/`#15` 的 `ForwardMessageSheet`（`R1-W1`、`R1-W2`），且若 `R1-C2` 选在 `apps/node` 或 `apps/desktop` 收口 `#20` `local_direct`，须同步更新 `Node` / `Desktop` 处置方式。
   - 三份 delta-specs 均锚定正确的 canonical target 且完整保留既有 Scenarios，未误删适用条款；需随 `R1-C2`（若改 `desktop-local-wire` 白名单则补 `desktop-client.md` delta）、`R1-C3`（`ios-client.md` 去除不存在的单条批注离线结构表述）与 `R1-W1`（`ios-client.md` 转发搜索清选条款）同步校正。
   - `## Milestones` 并行组 `G1` 违反并行无文件交集与无跨里程碑逆向依赖原则（`R1-C4`）。

### 历史问题闭环

首轮（Round 1）审查，无历史问题。

### Issues

#### `R1-C1` [CRITICAL] 新发批注消息在写入 `attachment_annotation_json` 前已提前执行 `syncMessageFts`，按当前 `M1` 范围实施后运行期新发批量批注仍无法被全文检索（`#14`）

- **位置**：`design.md` `## 现状分析`（L12）、`## 关键决策 1`（L80）、`## Milestones` `M1` 范围（L185）
- **证据**：
  - 核查真实消息落库入口 `apps/im-server/src/message-records.ts:608-620`：L612 先调用了 `syncMessageFts(this.db, id)`，此时新插入行的 `attachment_annotation_json` 仍为 `NULL`；直到 L616-620 才执行 `UPDATE messages SET attachment_annotation_json=? WHERE id=?`，此后整个创建事务不再调用 `syncMessageFts`。
  - `design.md` 的 `M1` 范围（L185）未包含 `apps/im-server/src/message-records.ts`。升级 `MESSAGE_FTS_TOKENIZER_VERSION = 'v2'` 仅能在数据库首次打开时重索引历史已存在消息；服务运行期间新发送的每一条批量批注消息在 `messages_fts` 中写入的仍是空 `content_tokens`（且因 `message_id` 已在 `messages_fts` 存在，重启且版本号不变时 `ensureMessageFtsIndex` L210-220 也不会补建）。
  - 复现测试 `ux-probe.test.ts:69-93, 153, 168`（发送批量批注后立即搜索 `Extract`）及拟录制的关键旅程（“批量批注发送后立即搜索命中”）在同一服务实例内仍会返回 `0` 条命中。
- **未修后果**：`#14` 在真实运行期对所有新发批量批注彻底失效，`ux-probe.test.ts` 翻转后直接失败。须将 `apps/im-server/src/message-records.ts` 纳入 `M1` 范围，在 `attachment_annotation_json` 更新完成后执行（或重跑）`syncMessageFts(this.db, id)`。

#### `R1-C2` [CRITICAL] `#20` 让桌面 `local_direct` 长轮次跨回中心 IM `workReads.items` 续拉，违反 `desktop-client.md` 长青契约且存在 `im_seq_offset` 坐标系错位与骨架降级缺陷

- **位置**：`design.md` `## 既有约束`（L30）、`## 关键决策 4.2`（L107）、`## 五端对齐矩阵`（L141-142, L145）、`## 契约层增量`（L159）
- **证据**：
  - 长青契约 `docs/specs/im/desktop-client.md:443, 448` 明确规定 Desktop 本机所属 Agent 的侧栏 Work「全程不经 IM 中心中转」「界面标注『本机直连』，全程不向 IM 中心发起 Work 数据拉取」。`design.md:107` 却规定 `local_direct` 返回 `next_items_cursor !== null` 时改调中心 HTTP 接口 `workReads.items`，同时在 L159 宣称 `Agent Work 与 Desktop 客户端: no spec delta`。
  - **坐标系不一致**：`apps/node/src/main.ts:2250-2257`（`work.snapshot`）与 `2307-2316`（`work.turns`）直调 `inbox.workStore.query` 时不带 `im_seq_offset`；按 `packages/personal-assistant/src/node-work-store.ts:640-642, 697`，`delta = 0`，`local_direct` 产出的 `next_items_cursor` 是**节点本地 `seq`**。而中心 `GET /im/v1/agents/:id/work/sessions/:sid/turns/:tid/items?after_seq=...`（`apps/im-server/src/work.ts:1175`）使用的是叠加了中心 `im_seq_offset` 的 **`canonical_seq`**，并在 `node.work.query` 中以 `toLocal(after_seq) = after_seq - delta` 换算回本地序号。只要该 Agent 经历过日志轮转或重绑使 `im_seq_offset > seqBase()`（`delta > 0`），把 `local_direct` 的本地游标传给中心 `workReads.items` 就会发生偏移错位（重复读取旧步骤或漏掉步骤）。
  - **本机直连可靠性退化**：当本机节点与中心 IM 的公网连接暂时断开/重连、尚未完成 `WorkSync` 或中心开启 `IM_WORK_EDGE_RELAY=0` 时，中心 `workReads.items` 会失败或回退到 `im_skeleton`（丢失工具参数/输出及尚未同步的尾部最终回复），而此时本机 `NodeWorkStore` 明明拥有完整权威记录。
- **未修后果**：桌面端「本机直连」名不副实、违背长青契约，且在 `im_seq_offset` 非零或中心离线/延迟时出现长轮次步骤错位或最终回复丢失。
- **修正方向**：`AGENTS.md` 并无禁止在 `desktop-local-wire` 或 `apps/node` 补齐只读步骤读取的红线（`design.md:30` 为自设限制），应在以下两种本机闭环方案中择一，并同步调整 `## 五端对齐矩阵`、里程碑范围与（若选方案 A）`desktop-client.md` delta-spec：
  1. **方案 A（推荐）**：在 `desktop-local-wire.ts`、`apps/desktop/src/host_server.rs:4606`、`apps/node` 本地桥及 `desktop-work-stream.ts` 的只读白名单中加入 `action: "items"`（直调 `inbox.workStore.query({ action: 'items' })`，全程保持同一本地坐标系），并补 `docs/specs/im/desktop-client.md` 白名单说明 delta（`除 turns / items / item 外`）；
  2. **方案 B（不改 Rust 宿主与 `desktop-local-wire`）**：在仅服务于 `local_direct` 的 `apps/node/src/main.ts`（`work.snapshot` 与 `work.turns`）内，对 `next_items_cursor !== null` 的轮次直接在节点本地按响应字节预算续拉 `inbox.workStore.query({ action: 'items' })` 拼齐本轮步骤后再返回前端（将 `Node` 矩阵声明为 `native-sync`）。

#### `R1-C3` [CRITICAL] iOS `CachedThreadMessage` 方案引用了代码库中不存在的 `ChatAttachmentAnnotation` 类型与 `ChatMessage.attachment_annotation` 属性，直接导致编译失败（`V2`）

- **位置**：`design.md` `## 现状分析`（L26）、`## 接口与数据流`（L133）、`specs/im/ios-client.md`（L33, L39）
- **证据**：
  - `design.md:133` 规定 `CachedThreadMessage` 新增 `attachment_annotation: ChatAttachmentAnnotation?` 并在 `toDisplayMessage()` 还原至 `ChatMessage`。
  - 检索 `src/IM/ios/NanoIM/` 全量源码（`Features/Chat/ChatModels.swift:337-364`、`ChatMessageView.swift:393-416`）：iOS 端只定义了批量批注 `ChatAttachmentAnnotationBatchItem` 与 `ChatMessage.attachment_annotations`，**不存在 `ChatAttachmentAnnotation` 类型，也不存在 `ChatMessage.attachment_annotation` 字段**（单条批注消息的评论正文始终写入非空 `content`，iOS 按普通消息正文渲染，不会产生离线空白气泡；原始排查 `ux-review.md` `V2` L535 也仅针对“贴纸和批量批注”）。
- **未修后果**：`M4` 按 `design.md:133` 编码会立即因找不到类型和 `ChatMessage.init` 参数不匹配而编译失败。应在 `design.md` 与 `specs/im/ios-client.md` 中移除不存在的 `attachment_annotation: ChatAttachmentAnnotation?`（仅缓存还原 `sticker`、`reply_to.sticker` 与 `attachment_annotations`），或若确需在 iOS 新增单条批注结构化徽章，则把 `ChatModels.swift`、`ChatMessageView.swift` 及完整模型/UI 设计纳入 `M4`。

#### `R1-C4` [CRITICAL] 并行组 `G1` 内 `M2` 与 `M3` 共享同一测试文件 `ux-probe.test.tsx`，且无依赖的 `M4` 退出标准耦合了依赖 `M1`–`M3` 的全仓前端构建与隔离栈旅程录屏

- **位置**：`design.md` `## 架构总览`（L49）、`## Milestones` `M2` / `M3` / `M4`（L186-188）
- **证据**：
  - `M2` 与 `M3` 同属并行组 `G1`（`依赖: 无`），但 `M2` 退出标准（L186）要求修改 `ux-probe.test.tsx`（翻转草稿冷启动 `#10` 与 `V1`），`M3` 退出标准（L187）同时要求修改同一个 `src/IM/frontend/src/features/chat/artifacts/ux-probe.test.tsx`（翻转其余 13 个用例），且复现包中的 `ux-probe-send.test.tsx` 原路径亦位于 `M3` 管辖的 `artifacts/` 目录下。
  - `M4` 声明 `依赖: 无`、`并行组: G1`、文件范围仅限 `src/IM/ios/**`，但其 `[worker]` 退出标准（L188）却要求完成“全仓 `pnpm build && pnpm typecheck`、前端构建、契约检查与隔离真实栈旅程录屏”——而该旅程录屏（L152）必须建立在 `M1` + `M2` + `M3` 全部代码合流运行之上。
- **未修后果**：并行派发 `G1` 时 `M2` 与 `M3` 产生直接文件写冲突，`M4` 无法独立达成退出标准。须拆分测试文件归属使 `M1`–`M4` 文件集严格零交集（例如将 `#10` 与 `V1` 迁入 `features/chat/` 或 `features/chat/components/` 下的 `M2` 专属测试文件，`artifacts/ux-probe.test.tsx` 完全交由 `M3` 处置），并将跨模块全仓构建与真实栈旅程录屏调整到 `M1`–`M4` 完成后的集成收口阶段（或单独设立依赖 `M1`–`M4` 的收尾里程碑）。

#### `R1-W1` [WARNING] 原生 iOS `ForwardMessageSheet` 存在与 `#03` 完全同构的“搜索隐藏已选会话仍可盲发”漏洞，五端对齐与 `M4` 遗漏同步

- **位置**：`design.md` `## 现状分析`（L24-27）、`## 五端对齐矩阵` `iOS` 行（L143）、`## Milestones` `M4`（L188）、`specs/im/ios-client.md`
- **证据**：
  - 核查 `src/IM/ios/NanoIM/Features/Chat/MessageReferences.swift:688-707`：`ForwardMessageSheet.writableConversations` 根据 `search` 过滤可见目标会话，但 `selectedConversation`（L704-707）绕过过滤结果直接查询 `store.conversations.first { $0.id == selectedID && $0.isForwardWritable }`，且输入搜索词将已选会话过滤出列表时不会清空 `selectedID`。用户在 iOS 选中群 A 后输入关键词只显示群 B，直接点发送仍会把消息发往不可见的群 A。
  - 本单 `## 五端对齐矩阵` 已将 `iOS` 声明为 `native-sync`，按 `docs/development/change-workflow.md#五端对齐矩阵` 及 `docs/specs/im/ios-client.md:687-702`（“iOS 原生客户端 SHALL 与 Web / Desktop 保持一致的纯指针消息分享与转发体验”），须双端同步消除该 P1 误投隐患。
- **未修后果**：Web 修复 `#03` 后，iOS 转发 Sheet 仍保留完全相同的发错群风险且双端交互语义不一致。应将 `src/IM/ios/NanoIM/Features/Chat/MessageReferences.swift` 纳入 `M4` 范围同步清选禁用发送，并在 `specs/im/ios-client.md` 同步更新转发 Scenario。

#### `R1-W2` [WARNING] 批量批注搜索命中片段、转发弹窗源消息预览、点击回复时的本地引用横幅及 Web `ThreadColumn` 复制存在多处落点与范围遗漏（`#14`、`#15`）

- **位置**：`design.md` `## 接口与数据流`（L125-126, L134）、`## Milestones` `M1` / `M2` / `M3` / `M4`（L185-188）
- **证据**：
  1. **服务端搜索 `snippet` 生成落点（`#14`）**：`design.md:125` 误将命中片段提取归入 `message-search.ts`；实际人类搜索端点 `GET /im/v1/messages/search` 的 `snippet` 在 `apps/im-server/src/messaging.ts:1849-1863` 构造。当前该处仅读取 `message.content`、`message.sticker` 与 `row.interactive_search_text`，若未在 `messaging.ts` 回退 `extractAnnotationSearchText`，搜出批量批注消息时 `snippet` 仍为空串。
  2. **双端转发弹窗与本地引用回复横幅摘要为空（`#15`）**：原始报告 `ux-review.md` `#15`（L305-307）明确要求“回复、**转发窗口**和引用卡片应能辨认原消息”并点名 `forward-message-modal.tsx:88-108`。真实代码中，Web `ForwardMessageModal.sourcePreviewText`（`forward-message-modal.tsx:86-108`）与 iOS `ForwardMessageSheet.sourceExcerpt`（`MessageReferences.swift:709-721`）均直接从本地 `sourceMessage` 计算源消息预览（不调服务端 `/messages/previews`），对空 `content` 的批量批注返回 `""`；同时 Web `ThreadColumn.replyToThreadMessage`（`thread-column.tsx:907-925`）与 iOS `ChatMessage.availableReply`（`ChatModels.swift:374-377`）在点击「回复」时将空的 `message.content` 写入本地草稿 `replyTo`，导致发送前输入框上方引用横幅与乐观发送气泡引用块显示空白。
  3. **Web `ThreadColumn` 复制未入里程碑范围且 DOM 引用为空**：`design.md:134` 要求 Web `ThreadColumn` 为纯批量批注消息提供可读复制文本，但 `src/IM/frontend/src/features/chat/components/thread-column.tsx` 未出现在 `M2` 或 `M3` 范围中；且 `thread-column.tsx:186, 199-202, 238` 对纯批量批注既禁用了 `hasCopyableBody` 又跳过了 `renderBody`（`bodyRef.current === null`），需明确走纯文本复制回调并划归单一 milestone。
- **未修后果**：搜索结果列表片段空白、转发窗口与回复输入框引用条看不到原批量批注摘要，且 `thread-column.tsx` 无合法归属 milestone。

#### `R1-W3` [WARNING] iOS 局部引用截断遗漏 `ChatModels.swift` 中的 `ChatMessage.availableReply(quotedText:)`（`V4`）

- **位置**：`design.md` `## 现状分析`（L27）、`## 关键决策 5`（L120）、`## Milestones` `M4`（L188）
- **证据**：
  - 原始排查报告 `ux-review.md` `V4`（L577）明确列出了 `ChatModels.swift:379-388`。
  - 核查 `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift:379-390`：`availableReply(quotedText:)` 在构造 `ChatReply` 时执行了 `quoted_text: String(normalized.prefix(1200))`（按扩展字素计数截断，且漏保留 `sticker: base.sticker`）。
  - `design.md:120` 与 `M4` 文件范围仅纳入 `MarkdownView.swift` 与 `CachedThreadReply.swift`，未包含 `ChatModels.swift`。任何直接经 `message.availableReply(quotedText:)` 构造局部引用的调用或单测在含 emoji 接近 1,200 字时仍会产出 `> 1200` UTF-16 代码单元并触发服务端 422。
- **未修后果**：iOS 模型层局部引用截断口径不一致且丢 `sticker`。须将 `ChatModels.swift` 纳入 `M4` 范围并统一调用同一 UTF-16 `<= 1200` 完整字素截断函数。

#### `R1-W4` [WARNING] `#04` 跨宿主消息复用标签页时残留旧消息 `threadRootMessageId`，且 `#27` 透传子执行元数据遗漏 `artifact-types.ts` 范围

- **位置**：`design.md` `## 现状分析`（L21, L23）、`## 关键决策 4.3`（L114）、`## Milestones` `M3`（L187）
- **证据**：
  - **`#04` `threadRootMessageId` 跨消息污染**：`src/IM/frontend/src/features/chat/artifacts/artifact-context.tsx:303-310` 中 `mergedSource` 使用 `incomingRootId ?? existingRootId` 合并 `threadRootMessageId`。而话题批注徽章点击跳转（`thread-column.tsx:964-974`）传入的 `source` 仅含 `messageId: 'B'`，不含 `threadRootMessageId`（`incomingRootId === undefined`）。当原标签绑定根消息 A（`existingRootId = 'A'`）并切换到根消息 B 时，即使更新了 `messageId = 'B'`，`mergedSource.threadRootMessageId` 仍会残留 `'A'`，导致 `attachment-annotations-panel.tsx:308-310` 在 B 的查询返回前误判 `threadRootReady = true` 并以 `hostThreadRootId = 'A'` 发请求（触发 422）或点「查看原话题」跳回旧话题 A。当 `incomingMessageId && incomingMessageId !== existingMessageId` 时，严禁沿用旧 `existingRootId`。
  - **`#27` 类型文件遗漏**：`design.md:114` 决定从 `IdentityCardPopover` 透传已知子执行标题与运行引擎到 `openAgentWork`，这需要扩展 `src/IM/frontend/src/features/chat/artifacts/artifact-types.ts` 中 `ArtifactSource`（`kind: "agent_work"`）字段并在 `artifact-context.tsx:320-327` `sameAgentWork` 中纳入比对，但 `M3` 范围（L187）未包含 `artifact-types.ts`。
- **未修后果**：`#04` 切换宿主消息后在加载窗口内仍指向旧话题根；`#27` 实施时触碰 `M3` 范围外文件或去重时丢失透传的子执行标题/引擎。

#### `R1-W5` [WARNING] 审查安排与 Runbook 未纳入本仓强制 PR 门禁 `check_desktop_acceptance.py` 及《桌面原生验收表》

- **位置**：`design.md` `## 五端对齐矩阵` `Desktop` 行（L141-142）、`## 本次审查安排`（L148-150）、`## Runbook for Reviewer`（L173-179）
- **证据**：
  - 本仓 `.github/workflows/ci.yml:116-122` 在所有 PR 上强制运行 `python3 scripts/check_desktop_acceptance.py`。按 `scripts/check_desktop_acceptance.py:23-45` 与 `docs/development/frontend-experience.md#桌面原生验收表`，只要 `src/IM/frontend/src/` 的非测试源码增删行命中系统交互模式（`M3` 修改 `artifact-content-view.tsx` 视频续期播放/错误处理将命中 `视频播放` 正则 `<video\b|HTMLVideoElement|video\??\.(?:play|pause)\(`；若 `#16` 或话题复制触及剪贴板 API 还会命中 `剪贴板`），就必须在 `review.md` 提供 `macOS WKWebView` 与 `Windows WebView2` 两端的《桌面原生验收表》（且严禁用 Chromium/Playwright/Vitest 冒充原生 `实测`，无 Windows 交互环境须显式记录 `缺口` 与具体原因）。
  - `docs/development/frontend-experience.md:34` 要求在**设计阶段**即按实际影响识别桌面系统操作并纳入验收安排，而当前 `design.md` 仅写“由共享前端测试与构建覆盖”，未识别受影响的桌面操作和门禁命令。
- **未修后果**：Gate 4 出具 `review.md` 与提交 PR 时触发 `check_desktop_acceptance.py` 校验失败，阻塞交付。应在 `## 五端对齐矩阵`、`## 本次审查安排` 与 `## Runbook for Reviewer` 中明确列出预计命中的桌面操作（至少 `视频播放`，若改剪贴板调用则含 `剪贴板`）、macOS WKWebView 原生实测 / Windows WebView2 缺口记录要求及 `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` 自检命令。

### Recommendations

- **`R1-R1`（`#09` 失败重编辑避免同时还原合成 `replyTo` 与 `artifactQuote` 双重横幅）**：在 `message-pane.tsx:855-865` 与 `thread-column.tsx:757-767` 中，当草稿无显式 `replyTo` 但含同会话 IM 附件 `artifactQuote`（带 `messageId`）时，发送入口会临时合成 `effectiveReplyTo` 传给 `enqueueOptimisticSend`。建议 `prepareSendAttempt` 的 `draft` 快照与 `consumeOptimisticForReedit` 仅恢复用户原始 `draftSnapshot.replyTo` 与 `draftSnapshot.artifactQuote`（而非合成后的 `effectiveReplyTo`，且在 `errorCode === "reply_target_not_found"` 时同步清理失效引用），防止点击「重新编辑」后输入框上方同时挂出两条重复横幅。
- **`R1-R2`（`#04` 同 URL 仅切换宿主 `messageId` 时避免重复下载文件字节，以及 `#06` 展开态跨页更新的显式核对）**：`artifact-content-view.tsx:951` 文件加载 `useEffect` 当前依赖整个 `tab.source` 引用，建议收敛到实际内容源标识（如 `im_attachment` 的 `href`、`local_file` 的 `file` 实例），避免大 PDF/视频跨消息跳转批注时整文件重拉闪烁；`#06` 当待发批注面板处于打开状态收到跨标签页 `storage` 更新时，建议刷新列表并置入一次性的“其他标签页已更新待发批注，请核对后再点全部发送”状态提示，防止用户在跨页事件刚抵达瞬间盲点发出他页半成品。
- **`R1-R3`（`#01-iOS` 同步覆盖第 4 个入队入口 `enqueueThreadStickerSend` 与话题待传照片后台启动）**：`ChatStore.swift` 除 `design.md:87` 列举的三个入口外还有 `enqueueThreadStickerSend`（L2974）需同步在入队瞬间调用 `persistAttempt`；同时 `enqueueThreadSend`（L3015）接收的未上传 `photos` 不像主聊天 `addDraftPhoto` 那样预启动过 `startQuietPreupload`，需在 `enqueueThreadSend` 入队时主动触发 `ensurePhotoUploadTask` 并在上传完成回调内立即冻结 `prepareMessage` + `persistAttempt`，确保队首请求挂起期间排队带图话题回复也能即时落盘。


### Author Resolutions

- **`R1-C1` (`accepted`)**：已将 `apps/im-server/src/message-records.ts` 纳入 `design.md`（§现状分析、§关键决策 1、§接口与数据流、§Milestones `M1`），规定在 `attachment_annotation_json` 更新落库之后调用 `syncMessageFts(this.db, id)`，配合 `MESSAGE_FTS_TOKENIZER_VERSION = 'v2'` 同时覆盖历史重索引与运行期新发批注实时检索。
- **`R1-C2` (`accepted`)**：采用方案 B，不在桌面 `local_direct` 模式下跨调中心 HTTP `workReads.items`；改为在 `apps/node/src/main.ts` 的 `work.snapshot` 与 `work.turns` 内部按同一本地坐标系与 1 MiB 预算直接循环续拉 `inbox.workStore.query({ action: 'items', after_seq })` 拼齐长轮次步骤，严格遵守 `docs/specs/im/desktop-client.md` 本机直连零 IM 请求与 `turns | item` 最小只读白名单契约，并已将 `## 五端对齐矩阵` 中 `Node (macOS / Windows / Linux)` 更新为 `native-sync`。
- **`R1-C3` (`accepted`)**：已修正 `design.md`、`incident.md` 与 `specs/im/ios-client.md`，去除 iOS 代码库中不存在的 `ChatAttachmentAnnotation` 类型与 `ChatMessage.attachment_annotation` 属性；`CachedThreadMessage` 仅新增持久化并还原 `sticker: MessageSticker?`、`reply_to.sticker` 与批量批注 `attachment_annotations: [ChatAttachmentAnnotationBatchItem]?`。
- **`R1-C4` (`accepted`)**：遵循 `change-design-author`“默认单 M1”原则将 `M1`–`M4` 收敛为单一里程碑 `M1`（同步移除 `milestones/M2..M4` 目录骨架，仅保留 `milestones/M1/.gitkeep`），彻底消除跨里程碑共享 `ux-probe.test.tsx` 文件写冲突与全仓构建/真实栈录屏逆向耦合。
- **`R1-W1` (`accepted`)**：已将原生 iOS `src/IM/ios/NanoIM/Features/Chat/MessageReferences.swift`（`ForwardMessageSheet`）纳入 `incident.md`、`design.md`（§现状分析、§关键决策 5、§五端对齐矩阵、`M1`）与 `specs/im/ios-client.md` 转发契约，双端同步在搜索过滤隐藏已选目标时清空选择并禁用发送。
- **`R1-W2` (`accepted`)**：已补齐全部检索片段与双端本地预览/复制落点及里程碑文件范围：① 服务端 `apps/im-server/src/messaging.ts:1849-1863` 人类搜索 `snippet` 回退结构化批注文本；② Web `ForwardMessageModal.sourcePreviewText`、`ThreadColumn.replyToThreadMessage` 与 iOS `ForwardMessageSheet.sourceExcerpt`、`ChatMessage.availableReply` 同步回退批量批注可读摘要；③ 将 `src/IM/frontend/src/features/chat/components/thread-column.tsx` 纳入 `M1` 范围，对空正文纯批量批注直接构造格式化纯文本执行复制回调（不依赖 `bodyRef.current`），并同步更新 `specs/im/web-chat-ux.md`。
- **`R1-W3` (`accepted`)**：已将 `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift` 纳入 `design.md` 与 `M1` 范围，使 `ChatMessage.availableReply(quotedText:)` 保留 `sticker: base.sticker` 并与 `MarkdownView.swift`、`CachedThreadReply.swift` 共用同一 UTF-16 `<= 1,200` 完整扩展字素截断函数。
- **`R1-W4` (`accepted`)**：已在 `design.md`（§现状分析、§关键决策 3 & 4.3、`M1`）明确 `artifact-context.tsx` 在 `incomingMessageId !== existingMessageId` 时不沿用旧消息 `existingRootId`，并将 `src/IM/frontend/src/features/chat/artifacts/artifact-types.ts` 纳入 `M1` 范围以承载子执行标题与运行引擎透传及 `sameAgentWork` 去重比对。
- **`R1-W5` (`accepted`)**：已在 `design.md`（§既有约束、§五端对齐矩阵 Desktop 行、§本次审查安排、§Runbook for Reviewer、`M1` 退出标准）纳入 `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` 与 `review.md`《桌面原生验收表》（`macOS WKWebView` 与 `Windows WebView2` 两端原生实测或明确缺口依据，严禁用浏览器测试替代）。
- **`R1-R1` (`accepted`)**：已在 `design.md` §关键决策 2 明确区分用户原始 `draftSnapshot.replyTo` 与发送时临时合成的 `effectiveReplyTo`，避免重编辑后出现双重引用横幅。
- **`R1-R2` (`accepted`)**：已在 `design.md` §关键决策 3 收窄 `ArtifactContentView` 内容加载依赖以避免仅切换宿主 `messageId` 时重拉同一文件字节，并在待发批注面板展开期间收到跨页 `storage` 内容更新时提示核对后再发送。
- **`R1-R3` (`accepted`)**：已在 `design.md` §关键决策 2 与 `specs/im/ios-client.md` 纳入 `enqueueThreadStickerSend` 共全部 4 个入队入口，并在 `enqueueThreadSend` 入队时主动触发待传照片后台上传任务，上传完成瞬间即冻结并持久化 `SendAttempt`。


## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` (`61c78571-5d23-4c56-bd33-92885fc62e99`)
- **Target**: `docs/changes/bugfix-1029-im-ux-audit-fixes/`（修订后 `incident.md`、`design.md`、`specs/im/{conversations-messages,web-chat-ux,ios-client}.md`、`milestones/M1`）@ worktree baseline `origin/develop` (`c073e9e5e18a04c20181b93fac5e6fb02e82e5f2`)
- **review_mode**: `full`
- **mode_reason**: 本轮修订同时扩展了首文档 `incident.md` 范围（`#03` iOS 转发 Sheet、双端批量批注预览/复制、`V2`/`V3`）、调整了核心跨端架构边界（`#20` 桌面本机直连改由 `apps/node/src/main.ts` 原地拼齐，`Node` 由 `platform-exempt` 变为 `native-sync`）并将里程碑拓扑由 `M1..M4` 四路并行重构为单一 `M1`；按规范选择 `full` 模式重新核查整体架构一致性与新增组装链路（未变动子系统沿用 Round 1 已核实代码证据）。
- **started_at**: `2026-12-20T21:40:13+09:00`
- **completed_at**: `2026-12-20T21:47:30+09:00`
- **duration**: `7m17s`

### Verdict

- **Status**: `Issues Found`
- **Counts**: `0 CRITICAL / 1 WARNING`（另有 `2 Recommendations`）

### Coverage 与证据

1. **新增架构边界与现状断言核对**：
   - **IM 服务端批注实时索引与搜索片段（`R1-C1`、`R1-W2`）**：核对了 `apps/im-server/src/message-records.ts:611-620` 与 `messaging.ts:1849-1863`。`design.md`（L12, L14, L81-83, L133, L193）已将 `message-records.ts` 纳入设计及 `M1` 范围，把 `syncMessageFts(this.db, id)` 移至 `attachment_annotation_json` 落库之后（同一 SQLite 事务内），配合 `MESSAGE_FTS_TOKENIZER_VERSION = 'v2'` 闭环了存量重索引与运行期实时检索；同时明确在 `messaging.ts:1849-1863` 为空 `content` 批量批注回退可读搜索 `snippet`。
   - **本机 Node `local_direct` 长轮次拼齐（`R1-C2` 方案 B）**：核对了 `apps/node/src/main.ts:2244-2285`（`work.snapshot`）与 `2303-2339`（`work.turns`）、`apps/node/src/local-bridge.ts:647-686`（`workReady` / `workResult` 均走 `sendChunked` 分片传输）、`packages/product-contracts/src/im-work-http.ts:23-39`（`turn.items` 为 `z.array(item)` 无 40 条 schema 限制）及 `tests/contract/test_evaluation_worker_wire.py`（仅校验 `assemblePersonalAssistantRuntime` 组装边界，无冲突）。方案 B 在 `apps/node` 进程内按同一本地 `seq` 坐标系（`delta = 0`）与既有 1 MiB 响应预算循环续拉 `inbox.workStore.query({ action: 'items', after_seq })`，架构上完全消除了中心 HTTP 泄露与 `im_seq_offset` 坐标错位，严格满足 `docs/specs/im/desktop-client.md` 本机直连零 IM 请求与 `turns | item` 只读白名单契约。
   - **原生 iOS 模型、转发与离线缓存（`R1-C3`、`R1-W1`、`R1-W3`、`R1-R3`）**：核对了 `src/IM/ios/NanoIM/Storage/CachedThreadReply.swift:55-193`、`Features/Chat/MessageReferences.swift:674-722`、`Features/Chat/ChatModels.swift:379-390` 与 `Features/Chat/ChatStore.swift:2855-3055`。不存在的 `ChatAttachmentAnnotation` / `ChatMessage.attachment_annotation` 已从 `incident.md`、`design.md` 与 `specs/im/ios-client.md` 全部清除；`MessageReferences.swift` 与 `ChatModels.swift` 已纳入 `M1`，4 个乐观入队入口（含 `enqueueThreadStickerSend` 与话题待传图片后台上传落盘）及 UTF-16 `<= 1,200` 字素截断均已对齐。
   - **Web 真实组装入口顺藤核查（发现 `R2-W1`）**：在顺着本轮新纳入 `M1` 的 `src/IM/frontend/src/features/chat/components/thread-column.tsx` 向上核查其宿主容器 `src/IM/frontend/src/features/chat/components/message-pane.tsx` 时，确认了两处真实产品组装断点：① 主聊天与话题的 `<MessageSelectionShortcut>` 在真实产品中绑定的 `onCopy` 均为 `message-pane.tsx:764-780` 的 `requestCopyPlainText`（`message-pane.tsx:2138, 2219`、`thread-column.tsx:1261-1264`），而该函数第 765、777 行仍对入参执行 `const trimmed = text.trim()` 并写入 `trimmed`，会在真实产品中重新抹掉 `#16` 保留的首尾代码缩进；② 话题消息右键上下文菜单与移动端长按菜单统一由 `message-pane.tsx:2320-2379` 的 `<ContextMenu>` 渲染（经 `thread-column.tsx:1068-1075` `onMenuRequest` 委托），其中 `L2347` 硬编码 `copyAvailable={activeSurface.bodyElement !== null}` 且 `L2355-2361` 调用依赖 DOM 节点的 `requestCopy`，导致无正文纯批量批注在右键/长按菜单中无法复制，且 `message-pane.tsx` 未列入 `design.md` 与 `M1` 文件范围（详见 `R2-W1`）。其余未变动 Web 子系统（`optimistic-send-store.ts`、`composer-draft-store.ts`、`artifact-context.tsx`、`artifact-content-view.tsx`、`attachment-annotations*.ts*`、`sidebar-agent-work-*.ts*`）维持 Round 1 已核实结论。

2. **用户约束、五端对齐矩阵、delta-spec 与门禁校验**：
   - 在本 worktree 运行 `./scripts/docs-check` 通过（`251 maintained Markdown sources, 77 required routes`）；
   - 将修订后的 `M1` 计划修改文件集代入 `scripts/check_platform_parity.py`（`evaluate_platform_parity`）模拟核验：在 `Web`、`iOS`、`Node (macOS / Windows / Linux)` 均为 `native-sync`、`Desktop (macOS/Windows)` 为 `shared` 下返回 `0` 项违规；
   - `check_desktop_acceptance.py` 与《桌面原生验收表》（`macOS WKWebView` + `Windows WebView2`）已纳入 `design.md`（§既有约束 L37、§五端对齐矩阵 L146-147、§本次审查安排 L155、§Runbook L185/L187、`M1` L193）；纳入 `message-pane.tsx` 剪贴板分支后同步明确命中 `视频播放` 与 `剪贴板` 两项即可完整对齐门禁；
   - 三份 delta-spec（`specs/im/{conversations-messages,web-chat-ux,ios-client}.md`）格式符合 `docs/specs/CONTRIBUTING.md`，与长青 `docs/specs/im/*.md` 无语义冲突。

3. **Milestone 范围与可验证性核对**：
   - `M1..M4` 已收敛为单一 `M1`（`milestones/` 下仅保留 `milestones/M1/.gitkeep`），彻底消除了跨里程碑共享 `ux-probe.test.tsx` 写冲突与全栈构建/真实栈录屏逆向依赖；仅需将真实组装入口 `src/IM/frontend/src/features/chat/components/message-pane.tsx` 补入 `M1` 范围（`R2-W1`）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`：纳入 `apps/im-server/src/message-records.ts`，在 `attachment_annotation_json` 更新后调用 `syncMessageFts` | `design.md` L12、L81、L133、L193 已明确修改 `message-records.ts:611-620` 顺序并纳入 `M1` 范围，与 SQLite 同一写事务语义一致 | `closed` |
| `R1-C2` | `accepted`：采用方案 B，在 `apps/node/src/main.ts` 的 `work.snapshot` 与 `work.turns` 内按本地坐标系与 1 MiB 预算续拉拼齐长轮次步骤，`Node` 标为 `native-sync` | `design.md` L26、L36、L116、L136、L149、L193 已切换至 `apps/node/src/main.ts` 方案 B；核对 `local-bridge.ts:662,684` 分片发送、`im-work-http.ts:24` schema、`desktop-client.md` 与 `check_platform_parity.py` 模拟全部通过 | `closed` |
| `R1-C3` | `accepted`：移除 iOS 中不存在的 `ChatAttachmentAnnotation` / `ChatMessage.attachment_annotation` | `incident.md` L68/L143、`design.md` L30/L139 与 `specs/im/ios-client.md` L55/L61 已全部修正为真实存在的 `sticker`、`reply_to.sticker` 与 `attachment_annotations: [ChatAttachmentAnnotationBatchItem]?` | `closed` |
| `R1-C4` | `accepted`：收敛为单一里程碑 `M1`，移除 `milestones/M2..M4` | `design.md` L72、L189-193 已收敛为单 `M1`，磁盘仅存 `milestones/M1/.gitkeep`，`./scripts/docs-check` 校验通过 | `closed` |
| `R1-W1` | `accepted`：将原生 iOS `MessageReferences.swift`（`ForwardMessageSheet`）纳入 `incident.md`、`design.md`、`specs/im/ios-client.md` 与 `M1` | `incident.md` L49/L117、`design.md` L29/L126/L148/L193 与 `specs/im/ios-client.md` L31-46 均已完整纳入双端过滤清选契约 | `closed` |
| `R1-W2` | `accepted`：补齐 `messaging.ts:1849` 搜索 `snippet`、双端转发源预览与本地回复横幅回退，并将 `thread-column.tsx` 纳入 `M1` 与 `web-chat-ux.md` | `R1-W2` 指出的三处具体文件与契约（`messaging.ts`、`forward-message-modal.tsx` / `MessageReferences.swift` / `ChatModels.swift`、`thread-column.tsx` + `specs/im/web-chat-ux.md:75`）均已落实；顺着 `thread-column.tsx` 向上核查宿主 `message-pane.tsx` 发现的上游菜单/纯文本复制组装遗漏单独归入 `R2-W1` | `closed` |
| `R1-W3` | `accepted`：纳入 `ChatModels.swift` `availableReply(quotedText:)` 保留 `sticker` 并共用 UTF-16 `<= 1,200` 字素截断 | `design.md` L30、L127、L148、L193 与 `specs/im/ios-client.md` L65-75 已覆盖全部三处 iOS 截断入口与 `sticker` 保留 | `closed` |
| `R1-W4` | `accepted`：`artifact-context.tsx` 切换 `messageId` 时不沿用旧 `existingRootId`，并将 `artifact-types.ts` 纳入 `M1` | `design.md` L24、L102、L120、L193 已明确跨消息清理 `existingRootId` 并将 `artifact-types.ts` 列入 `M1` 范围 | `closed` |
| `R1-W5` | `accepted`：纳入 `check_desktop_acceptance.py` 与 `review.md`《桌面原生验收表》 | `design.md` L37、L146-147、L155、L185、L187、L193 已明确纳入门禁脚本与 macOS/Windows 双端桌面原生验收表要求 | `closed` |

（此外，Round 1 的三条非阻塞建议 `R1-R1`、`R1-R2`、`R1-R3` 亦已在 `design.md` L90-91、L101-102 与 `specs/im/ios-client.md` L10-14 妥善吸纳。）

### Issues

#### `R2-W1` [WARNING] 真实产品组装入口 `src/IM/frontend/src/features/chat/components/message-pane.tsx` 未纳入设计与 `M1` 范围，其 `requestCopyPlainText` 仍执行 `.trim()` 抹掉 `#16` 划词复制缩进，且统一 `<ContextMenu>` 仍拦截话题纯批量批注的右键/长按复制

- **位置**：`design.md` `## 现状分析`（L19, L21）、`## 关键决策`（§1.2 L84、§2.4 L96）、`## 五端对齐矩阵` `Desktop` 行（L146）、`## Milestones` `M1`（L193）
- **证据**：
  - **`#16` 划词浮层「复制」在真实产品链路仍被 `MessagePane.requestCopyPlainText` 裁掉首尾缩进**：在真实聊天界面中，主聊天浮层 `<MessageSelectionShortcut onCopy={requestCopyPlainText} />`（`src/IM/frontend/src/features/chat/components/message-pane.tsx:2132-2139`）与话题浮层 `<ThreadColumn onCopyPlainText={requestCopyPlainText} />`（`message-pane.tsx:2219` -> `thread-column.tsx:1261-1264`）点击「复制」时调用的都是 `message-pane.tsx:764-780` 的 `requestCopyPlainText`：
    - 第 765–766 行：`const trimmed = text.trim(); if (!trimmed) return;`
    - 第 776–777 行：`writeText.call(navigator.clipboard, trimmed)`
    - 诊断单测 `ux-probe-send.test.tsx:132` 直接向 `<MessageSelectionShortcut>` 传入了 mock `onCopy={copy}`，绕过了宿主 `MessagePane`。若仅按当前 `design.md` 修改 `message-selection-utils.ts` 与 `message-selection-shortcut.tsx` 而不修改 `message-pane.tsx:764-780`（应仅在 `!text` 或 `!text.trim()` 时早退，但向 `navigator.clipboard.writeText` 写入未裁剪的原始 `text`），单测会“假绿”通过，但真实 Web / Desktop 产品中划选带 4 空格前导缩进的代码块点击浮层「复制」仍会丢失首行前导缩进与末尾空白，违背 `incident.md:119` 与 `specs/im/web-chat-ux.md:63, 68`。
  - **话题纯批量批注的右键/长按上下文菜单复制被 `MessagePane` 统一 `<ContextMenu>` 拦截**：话题消息的右键菜单与移动端长按菜单并不在 `thread-column.tsx` 内渲染，而是由 `thread-column.tsx:1068-1075` `onMenuRequest` 委托给 `message-pane.tsx:782-805` `requestMessageMenu` 与 `message-pane.tsx:2320-2379` 的 `<ContextMenu>` 统一渲染。该处在 **L2347** 硬编码了 `copyAvailable={activeSurface.bodyElement !== null}`，并在 **L2355-2361** 调用要求 `bodyElement` 非空且已挂载的 `requestCopy`（`L727-744`）。对于空正文纯批量批注消息（`bodyElement === null`，仅含 `attachment_annotations`），即使修改了 `thread-column.tsx` 悬停工具栏，用户在话题中右键或长按该消息时「复制」操作仍不可用（且悬停工具栏若调用 `onCopyPlainText` 也经过 `message-pane.tsx:764`），无法完整满足 `specs/im/web-chat-ux.md:75`“话题中对批量批注消息……点击复制输出带文件名与评论的可读文本”。
  - **里程碑文件范围与桌面门禁联动**：`src/IM/frontend/src/features/chat/components/message-pane.tsx` 当前未列入 `design.md:193` 的 `M1` 文件范围；将其纳入并修改 `requestCopyPlainText` / `<ContextMenu>` 剪贴板写入分支后，diff 将确定性命中 `scripts/check_desktop_acceptance.py:36` 的 `剪贴板` 正则（`\bnavigator\.clipboard\b`），`design.md` 的桌面系统交互预期项（L146、L155、L185）亦应同步写明预计命中 `视频播放` 与 `剪贴板`。
- **未修后果**：实施阶段按 `M1` 文件边界只改子组件会出现“组件单测全绿、真实产品页面划词复制仍丢代码缩进且话题右键/长按菜单无法复制纯批量批注”的组装漏修，或在实施时被迫越界修改 `M1` 范围外的 `message-pane.tsx` 并在 `check_desktop_acceptance.py` 漏报 `剪贴板` 验收项。

### Recommendations

- **`R2-R1`（`apps/node` 拼齐本机 `local_direct` 长轮次步骤时建议传 `view_mode: 'preview'`）**：`packages/personal-assistant/src/node-work-store.ts:640-699` 支持在 `query({ action: 'items', after_seq, view_mode: 'preview' })` 下对单条 `> 4 KiB` 的大工具输出自动骨架化并标记 `detail_deferred: true`（用户展开单步时仍走既有 `local_direct` `requestItem` 拉取全文）。在 `apps/node/src/main.ts` 的 `work.snapshot` 与 `work.turns` 循环续拉长轮次后续步骤时建议显式传入 `view_mode: 'preview'`，防止单轮包含数十个大输出工具调用时在抵达末尾最终答复前就提前耗尽 1 MiB 响应预算。
- **`R2-R2`（`incident.md` 两处摘要表述与单 `M1` / `Node` 范围顺手对齐）**：`incident.md:84`（`受影响端`）与 `incident.md:100`（`修复方向` 仍保留旧版“分四个无文件交集的垂直模块”）可在修订 `R2-W1` 时顺手同步为含本机 `Node` 及单模块交付的表述，保持首文档与 `design.md` 叙述一致。


### Author Resolutions

- **`R2-W1` (`accepted`)**：已将真实产品组装入口 `src/IM/frontend/src/features/chat/components/message-pane.tsx` 纳入 `design.md`（§现状分析、§架构总览、§关键决策 5、§接口与数据流、`M1` 文件范围）：① `requestCopyPlainText` 仅校验非纯空白选区但向 `navigator.clipboard.writeText` 写入未 `.trim()` 的原始 `text`，保留划词复制的前导代码缩进与尾部内容；② `MessagePane` 统一右键/长按 `<ContextMenu>` 与 `ThreadColumn` 悬停工具栏同步对无 `bodyElement` 的纯批量批注消息开放复制并写入格式化可读文本；③ 同步在 `§既有约束`、`§五端对齐矩阵`、`§本次审查安排` 与 `§Runbook for Reviewer` 中将桌面系统交互预期项明确列为 `视频播放` 与 `剪贴板`。
- **`R2-R1` (`accepted`)**：已在 `design.md` §关键决策 4.2 明确 `apps/node/src/main.ts` 循环续拉 `local_direct` 长轮次步骤时显式传入 `view_mode: 'preview'`，使 `> 4 KiB` 工具输出自动骨架化延迟加载，防止多步大输出提前耗尽 1 MiB 预算。
- **`R2-R2` (`accepted`)**：已同步更新 `incident.md` 的受影响端（纳入本机执行节点 `apps/node`）与修复方向表述（对齐单一里程碑 `M1` 全栈交付）。


## Round 3

### Metadata

- **Reviewer**: independent `change-design-reviewer` (`61c78571-5d23-4c56-bd33-92885fc62e99`)
- **Target**: `docs/changes/bugfix-1029-im-ux-audit-fixes/`（修订后 `incident.md`、`design.md`、`specs/im/{conversations-messages,web-chat-ux,ios-client}.md`、`milestones/M1`）@ worktree baseline `origin/develop` (`c073e9e5e18a04c20181b93fac5e6fb02e82e5f2`)
- **review_mode**: `delta`
- **mode_reason**: 本轮改动限于既有单 `M1` 拓扑与跨包架构边界内的有界增量修订（将 Web 聊天宿主 `message-pane.tsx` 补入设计与 `M1` 范围并对齐桌面 `剪贴板` 验收预期项、为 `apps/node` 长轮次续拉补明 `view_mode: 'preview'` 参数、同步 `incident.md` 摘要措辞），无新需求场景、契约层增量或架构边界变更，按规范采用 `delta` 模式核查变化与波及范围。
- **started_at**: `2026-12-20T21:49:33+09:00`
- **completed_at**: `2026-12-20T21:51:10+09:00`
- **duration**: `1m37s`

### Verdict

- **Status**: `Approved`
- **Counts**: `0 CRITICAL / 0 WARNING`（`0 Recommendations`）

### Coverage 与证据

- **retained_from**: `Round 1, Round 2`（IM 服务端批注检索与预览、`apps/node` 本机直连原地拼齐架构、Web 乐观发送/草稿/文件面板/批注/右侧 Work 侧栏、原生 iOS 4 入口持久化/转发清选/话题缓存/UTF-16 截断、三份 `specs/im/*.md` delta-spec、审查与关键旅程录屏安排及单里程碑 `M1` 拓扑均在 Round 1–2 完成全量代码与契约核实且本轮未改动，结论予以保留。）

1. **本轮设计增量与波及范围核对**：
   - **`message-pane.tsx` 真实组装链路与桌面门禁波及核对（`R2-W1`）**：
     - 核对了 `design.md`（§现状分析 L21、§架构总览 L66、§关键决策 5 L127、§接口与数据流 L134、§Milestones `M1` L193）与 `src/IM/frontend/src/features/chat/components/message-pane.tsx:727-805, 2132-2139, 2218-2222, 2320-2379`：
       1. `MessagePane.requestCopyPlainText` 仅以 `text.trim().length > 0` 过滤纯空白误选，并向 `navigator.clipboard.writeText` 原样写入未 `.trim()` 的 `text`，与 `message-selection-utils.ts` / `message-selection-shortcut.tsx` 完整闭合主聊天及话题划词「复制」保留前导缩进与全文的链路（`#16`）；
       2. `MessagePane` 统一右键/长按 `<ContextMenu>` 与 `ThreadColumn` 悬停工具栏共享纯批量批注格式化文本复制回退，消除了 `bodyElement === null` 在右键/长按菜单层的复制阻断，与 `specs/im/web-chat-ux.md:75` 严格一致；
       3. `message-pane.tsx` 位于 `src/IM/frontend/` 下，不改变 `check_platform_parity.py` 的五端映射（`Web: native-sync`、`Desktop: shared` 仍为 0 项违规）；对照 `scripts/check_desktop_acceptance.py:36, 41`，`design.md`（L37、L146、L155、L185）已同步将受影响桌面系统交互明确列为 `视频播放` 与 `剪贴板`。
   - **`apps/node` 续拉 `view_mode: 'preview'` 消费端波及核对（`R2-R1`）**：
     - 核对了 `design.md` §关键决策 4.2（L113）、`packages/personal-assistant/src/node-work-store.ts:660-687, 825-874` 与 `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx:571-587, 789-810`：在 `view_mode: 'preview'` 下，单条 `> 4 KiB` 的折叠工具输出会被骨架化并标记 `detail_deferred: true`（仅在用户展开该工具行时按需走 `local_direct` `requestItem` 拉取详情），而若末尾消息或思考块超过 `4 KiB` 被标记 `detail_deferred: true`，`SidebarAgentWorkView`（`L797-810`）挂载时会自动通过 `localHandleRef.current.requestItem` 补齐全文，全程保持零 IM 中心流量且避免大工具输出提前耗尽 1 MiB 列表响应预算。
   - **首文档表述一致性核对（`R2-R2`）**：`incident.md:84, 100` 已同步纳入本机执行节点（`apps/node`）及单一里程碑 `M1` 全栈交付表述，与 `design.md` 完全一致。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R2-W1` | `accepted`：将 `src/IM/frontend/src/features/chat/components/message-pane.tsx` 纳入 `design.md` 与 `M1` 范围，修正 `requestCopyPlainText` 写入未 `.trim()` 原文、打通统一 `<ContextMenu>` 纯批量批注复制，并列明桌面交互命中 `视频播放` 与 `剪贴板` | `design.md` L21、L37、L66、L127、L134、L146、L155、L185、L193 已全部落实；与真实产品组装入口 `message-pane.tsx`、`specs/im/web-chat-ux.md` 及 `scripts/check_desktop_acceptance.py` 核对无误 | `closed` |

（Round 2 的两条非阻塞建议 `R2-R1`、`R2-R2` 亦已在 `design.md` L113 与 `incident.md` L84、L100 完整吸纳并经上下游波及核实无副作用。）

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

无。

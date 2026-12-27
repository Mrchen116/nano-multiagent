# refactor-1025: Edge-First 工作记录分层存储、节点减重与 Gateway 按需代理 — 技术方案

> 对齐: `motivation.md` v1

## Changelog

## 现状分析

### 涉及范围
- **共享协议层（`packages/product-contracts`）**：
  - `src/work-event-codec.ts`：在 `WorkJournalEvent` 上增加可选向后兼容字段 `content_sha256?: string` 与 `skeleton?: boolean`，用于全量↔骨架切换下的幂等校验。
  - `src/im-chat-frames.ts`：在 `node.register` 请求 `capabilities` 中增加 `work_edge_relay?: boolean`，在 `nodeRegistrationAck` 中为 `received` 增加可选 `work_edge_relay?: 1`（兼容旧 IM）、为 `provided` 增加 `work_edge_relay: 1`。
  - `src/node-rpc.ts`：新增只读网关 RPC `node.work.query`（IM → Node 按需查询完整工作记录）。
  - `src/im-work-http.ts`：在既有响应结构中向后兼容地增加可选只读元数据字段：`detail_source?: 'node' | 'im_skeleton'`（视图/详情来源）与条目级 `offline_detail_omitted?: boolean`（离线骨架省略了完整正文）。
  - 重新生成并校验 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`apps/desktop/src/generated_desktop_http.rs`。
- **节点存储与同步层（`packages/personal-assistant`）**：
  - 新增 `src/work-payload-bounds.ts`：UTF-8 码点安全的写前负载有界化（>2 KiB base64 内联图片剥离、单文本字段 `32 KiB` 截断并附 `truncated: true` + `original_bytes`、单事件 `64 KiB` 封顶，严格保留 `decodeWorkEvent` 必需结构字段）以及 IM 轻量骨架投影器（`<= 4 KiB`，完整保留 `operationEvidence`、索引键与豁免类型）。
  - `src/inbox.ts`：在 `<nodeHome>/global.sqlite3` 中新增权威索引投影表（`node_work_sessions`、`node_work_turns`、`node_work_items`、`node_work_reply_anchors`、`node_work_event_dedup`），在 `InboxStore.append()` 单事务内统一完成有界化、投影写入、单调 `metadata['journal_seq']` 维护，并提供 O(log N) 查询、按 Agent 配额淘汰（500 轮 / 25 MiB）、3 天已确认 `journal` 清理与 `journal_floor` 落后时的安全 `rolloverJournal()`。
  - `src/store.ts` & `src/global-agent.ts`：对 `global` 会话安全裁剪 `node.sqlite3:runtime_events`（严格约束在 `seq < min(checkpoint.replayFrom, max(0, checkpoint.throughSeq - 200), sessionMaxSeq)`，且跳过存在未落源 `pendingPublications` 的会话，保留 `single_thread` 不动）。
  - `src/work-sync.ts`：协商 `work_edge_relay: 1` 后线缆层发送骨架事件（附 `content_sha256`）；检测到 IM `cursor.through_seq < journal_floor` 时自动执行安全 `rolloverJournal()` 重建游标。
- **节点运行时接线层（`apps/node`）**：
  - `src/main.ts`：在 `node.register` 声明 `capabilities.work_edge_relay = true`；注册只读 `node.work.query` 处理器（校验 `owner_id`、删除栅栏、1 MiB 响应上限）；接入低频清理任务（每 10 分钟或每完成 50 轮触发，退场时清理定时器）。
- **IM 中心存储与代理层（`apps/im-server`）**：
  - `src/schema.sql`：新增 `agent_work_revisions` 单调水位表与按 Agent 隔离的 `agent_work_journal_offsets(root_agent_id, node_id, journal_id, seq_offset)` 表（统一 Node `journal.seq` 与 IM `canonical_seq` 坐标空间），为 `agent_work_events` 新增 `canonical_seq` 与 `identity_sha256` 列，为 `work_sync_uploads` 新增 `identity_sha256` 列（均支持幂等向后兼容升级）。
  - `src/work-records.ts`、`src/work-summaries.ts`、`src/work-execution-links.ts`、`src/work-sync.ts`：实现骨架入库、永久微索引保留、非索引 `agent_work_events` 与过期 `work_sync_uploads` 裁剪、`agent_work_revisions` 单调水位、`agent_work_sessions` 摘要列（防 `pendingLink` / `delegation` / `workExecutionLinks` 在子轮次淘汰后失真）、`replyAnchor()` 与 `agent_work_turns` 解耦，以及在 `usageFacts.work()` 之后执行每 Agent 档位 2 环形淘汰。
  - `src/work.ts`、`src/gateway.ts`、`src/node-rpc.ts`：为 `node.work.query` 增加专用 `5_000ms` 超时与断连即刻失败；在 `work.ts` 中对在线且支持 `work_edge_relay` 的会话所属节点（按 `agent_work_sessions.node_id` 精确路由历史迁移会话）透明代理读请求并叠加中心权威元信息与 `seq_offset` 映射；支持环境变量 `IM_WORK_EDGE_RELAY=0` 紧急关闭。
- **Web & iOS 轻量离线/截断提示（`src/IM/frontend`, `src/IM/ios`）**：
  - Web `src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx`（及 `agent-work-presenters.tsx`）与 iOS `src/IM/ios/NanoIM/Features/Agents/AgentWorkModels.swift` / `AgentWorkView.swift`：当收到 `offline_detail_omitted: true` 时呈现温和的只读提示（「节点当前离线，仅展示轻量预览；节点上线后可展开完整内容」）；当字段带 `truncated: true` 时展示已截断提示。

### 既有约束
- **架构红线（`AGENTS.md`）**：不新增内核 HTTP 服务；IM 与节点复用既有 Gateway WS 与 HTTP WorkSync；`packages/personal-assistant` 不 import DSH；聊天 `messages` 正文与附件零改动。
- **跨功能永久依赖与索引保真**：
  - `agent_work_journals`、`work_sync_redactions`：保障序列连续与删除回执。
  - `agent_work_sessions`：永久保留（支撑 `conversation.query`、`agent.session.ensure`、`trajectory/prepare`、`usage-facts`、跨引擎热切换及历史 DSH 轨迹资格），并在 `payload` 上同步维护 `has_turns`、`latest_turn_id`、`latest_turn_status`、`latest_turn_seq`、`latest_active_at`。
  - `agent_work_lifetime_usage`、`agent_work_active_turns`、`agent_work_stops`、`worker_permission_cards`、`deleted_agent_work_links`、`agent_deletions`、`conversation_execution_cleanup`：永久或受控生命周期，绝不误删。
  - `direct_message_turns`（外键 `ON DELETE CASCADE` 指向 `agent_work_turns`）：环形淘汰豁免所有 `replied = 0` 对应轮次，且在 `Work.append` 中位于 `usageFacts.work()` 之后执行。
  - `agent_work_events` 索引键保真：永久保留 `message_sent`（含 `$.message_id`）与 `session_linked`（含 `$.child_session_id`、`$.parent_tool_call_id`）；按 3 天窗口保留 `turn_started`/`turn_start`/`turn_end`/`run_completed`/`run_failed`/`run_cancelled`/`worker_state`（精确保留 `INDEXED BY` 使用的 `$.origin`、`$.started_at`、`$.finished_at`、`$.status`、`$.title`、`$.runtime`、`$.has_work_records`、`$.worker_id`）以及 `%:retry:%` 结束标记。
  - `agent_work_items` 豁免与 `operationEvidence` 保真：完整保留 `permission`、`control_result`、`retry_summary`、`cron_trigger`、`cron_delivery`；对工具条目保留 `input.{action,control,worker_id,agent,agent_id,target}`、`related_session_ids`、`detail.{child_session_id,delegation_kind,native_view,status,agent.agent_id,urls.settings}` 等派工/关联链接证据字段。
- **双端契约校验**：每次修改 `packages/product-contracts` 后必须通过 `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts`。

### 可复用能力
- **用**：`apps/im-server/src/node-rpc.ts` 的单连接精确关联与 `disconnect()` 立即失败机制（为 `node.work.query` 新增 `5_000ms` 专用超时，不复用 29s/12m 的 `inspection` 超时）。
- **用**：`apps/im-server/src/work-records.ts` 既有的 `workItemPreview()` 逻辑与 `agent_work_active_turns` 触发器。
- **用**：`packages/personal-assistant/src/inbox.ts` 既有的 `global.sqlite3` 单库事务、`metadata` 键值表与 `purgeAgent`/`deletionWork` 删权流程。
- **不用**：不引入第二套 HTTP 代理，不改动 DSH 原生轨迹（`trajectory/prepare`）与聊天消息通道。

### 相关历史
- `perf-754-bounded-work-transfer`：引入 16 MiB 分段 HTTP WorkSync 与 4 KiB 读侧预览，未对 IM 与节点历史存量做裁剪与有界治理；本 unit 在其基础上补齐写前截断、边缘权威存储、IM 轻量骨架环形缓存与在线按需代理。
- `feat-1022-sidebar-agent-work-live-stream`（PR #810）：实现聊天右侧边栏实时 Work 与 Desktop 本机直连；本 unit 专注中心减重与在线节点经 Gateway 按需代理，职责正交且可独立合入。

## 架构总览

```mermaid
flowchart LR
  subgraph Node["本机节点 (20 Agents / Node)"]
    RT["DSH / CLI Runtime"] -->|"InboxStore.append()\n32 KiB 写前截断 + 去 base64"| TX["global.sqlite3 单事务\n• journal (已确认3天清理 + journal_seq/floor)\n• node_work_sessions/turns/items (500轮/25MiB)\n• node_work_reply_anchors + event_dedup"]
    TX -->|"work_edge_relay=1:\n发送 <=4KiB 骨架 + content_sha256"| WS["WorkSync HTTP"]
    TX -->|"只读 RPC (<=1MiB, 5s超时)"| NQ["node.work.query 处理器"]
  end

  subgraph IM["IM 中心服务器 (单机 Linux / 4,000 Agents)"]
    WS --> WR["WorkRecords.append\n• 骨架入库 + 永久微索引\n• agent_work_revisions 单调水位\n• usageFacts 后执行 20 轮环形淘汰"]
    WR --> DB["IM SQLite\n• 永久微索引 (sessions/usage/anchors)\n• 离线骨架环 (~50KB/Agent, <=200MB)"]
    API["/im/v1/agents/:id/work*"] -->|"1. 鉴权 + 410 删除校验\n2. 按 session.node_id 定位节点"| ROUTE{"目标节点在线且\nwork_edge_relay=1?"}
    ROUTE -->|"是 (在线零写库)"| GW["Gateway WS\nnode.work.query (5s)"]
    GW <--> NQ
    ROUTE -->|"否 / unavailable / 超时"| DB
  end

  CLIENT["Web / Desktop / iOS"] <-->|"100% 兼容 im-work-http"| API
```

**Before vs After**：
- **Before**：IM `agent_work_events` + `agent_work_items` 双份无限留存全量正文（4,000 Agent 约 20 GB/天、600 GB/月）；节点 `runtime_events` + `journal` 同样无界堆积。
- **After**：节点单事务维护统一坐标空间下的 32 KiB 有界权威投影（500 轮 / 25 MiB 上限），定时清理 3 天外已确认 `journal` 与安全窗口外 `runtime_events`；IM 中心仅保存永久微索引 + 20 轮轻量骨架并裁剪过期非索引事件与提交回执，4,000 Agent 稳态总占用锁定 **~200 MB**；在线查看按需直读节点，离线平滑回退并显示清晰提示。

## 关键决策

### 1. 统一坐标空间：按 `(root_agent_id, node_id, journal_id)` 隔离的 `canonical_seq = seq_offset + journal.seq`
- **结论**：新增 `agent_work_journal_offsets(root_agent_id, node_id, journal_id, seq_offset, PRIMARY KEY(root_agent_id, node_id, journal_id))`（按 Agent 维度隔离，绝不因 `pa_restore` 影响同节点共享 journal 的其他 Agent），并在 `agent_work_events` 新增 `canonical_seq` 列与对应索引。IM 写入 `agent_work_events.canonical_seq`、`agent_work_turns.seq`、`agent_work_items.seq`、`agent_work_items.revision`、`worker_records_revision`、`linkRevisions`、`timeline()` Dreaming 维护行与 `agent_work_revisions` 水位时，**全部统一使用 `canonical_seq = seq_offset + event.seq`**（存量已有更高历史 `MAX(seq)` 的旧库或 `pa_restore` 迁移场景，在首次写入该 `(root_agent_id, node_id, journal_id)` 时自动取 `seq_offset = max(0, existing_max_canonical_seq - (event.seq - 1))`）。在线代理 `node.work.query` 时，IM 仅需按该 Agent 当前 journal 的 `seq_offset` 做线性加减平移，即可使 Node 与 IM 的主轮次、Dreaming 维护行、分页 `before_seq`、增量 `after_revision` 与修订号完全处于同一整数坐标系。
- **理由**：彻底消除 Dreaming 行与主轮次排序错位、跨节点 `pa_restore` 同机串扰以及在线↔离线切换下的分页截断与增量丢弃问题，同时零破坏存量老库。
- **拒绝备选**：把 `seq_offset` 挂在节点级 `agent_work_journals` 上（多 Agent 共享 journal 时 `pa_restore` 会污染同机其他 Agent）；或仅改造 `agent_work_turns.seq` 却保留 Dreaming 行读取全局 `agent_work_events.revision`（会导致 Dreaming 行固定置顶破坏 `timeline=combined`）。

### 2. 节点 `InboxStore.append()` 统一写前有界化 + 同库索引表 + 安全清理与 Journal Rollover
- **结论**：
  1. 在 `InboxStore.append()`（而非仅 `commitWork()`）统一执行 `boundWorkEventForStorage()`（UTF-8 码点安全截断至 32 KiB、剥离 >2 KiB base64 图片为摘要、单事件封顶 64 KiB，保护 `decodeWorkEvent` 必需字段），并在同一事务内更新 `journal`、`metadata['journal_seq']`、`node_work_sessions`、`node_work_turns`、`node_work_items`、`node_work_reply_anchors` 与 `node_work_event_dedup`。
  2. `runtimePredecessors()` 与 `deletionSessionIds()` 联合查询永久 `node_work_sessions` 与 `journal`，彻底解耦 3 天 `journal` 清理；`append()` 联合检查 `journal` 与 `node_work_event_dedup` 防止节点重启重复发射 `<sessionId>:registered` / `dreaming:*` / `knowledge-run:*`。
  3. 3 天 `journal` 清理推进 `metadata['journal_floor']`（永不重置 `journal_seq`）；当 IM 经老备份回档导致 `cursor.through_seq < journal_floor` 时，`WorkSync` 自动执行 `inbox.rolloverJournal()`：仅重置新 `journal_id` 的传输序列（`journal_seq = 0`, `journal_floor = 0`, `through = 0`）并由 `node_work_sessions` 重播当前会话注册头，而 `node_work_turns` / `node_work_items` 保留独立的单调递增 `local_seq`（由 `metadata['projection_seq']` 驱动，与 IM 侧新 `journal_id` 对应的 `agent_work_journal_offsets.seq_offset` 精确衔接），确保 rollover 前后本地与中心排序永不冲突、绝不陷入永久 `work_sync_local_journal_gap` 停摆。
  4. `node.sqlite3:runtime_events` 仅针对 `global` 会话按 `seq < min(checkpoint.replayFrom, max(0, checkpoint.throughSeq - 200), sessionMaxSeq)` 安全清理（跳过有未落源 `pendingPublications` 的会话，绝不删除 `sessionMaxSeq`，跳过 `single_thread`）。
- **理由**：单事务杜绝崩溃双写分裂，覆盖所有 `append` / `appendAfterWork` / `commitWork` 路径，且保证超长在途轮次、崩溃恢复、热切换、rollover 与删除清扫零退化。

### 3. IM 中心「永久微索引 + 20 轮轻量骨架 + 非索引事件裁剪 + 单调水位表」
- **结论**：
  1. 统一事件身份指纹 `identity_sha256 = event.content_sha256 ?? sha256(JSON.stringify(event.payload))`：在 `work-sync.ts` 中，对于 **`committed = 1`** 的已提交记录，幂等重试按 **`identity_sha256`** 比对（不再校验线缆侧 `sha256`/`total_bytes`/`total_parts`，无缝兼容全量↔骨架重试），而对于 **`committed = 0`** 的在途分段上传仍严格校验线缆 `sha256`/`total_bytes`/`total_parts`；`agent_work_events` 同样按 `identity_sha256` 校验幂等；`work_sync_uploads` 每 journal 仅保留最近 200 条已提交回执。
  2. `agent_work_items` 仅存 `<= 4 KiB` 轻量骨架（豁免 `permission`/`control_result`/`retry_summary`/`cron_*`，保留 `operationEvidence` 链接证据），剥离大段正文时写入 `detail_stripped: true`。
  3. `agent_work_events` 永久保留 `message_sent`、`session_linked`；按 3 天窗口保留 `turn_started`/`turn_start`/`turn_end`/`run_*`/`worker_state`（完整保留 `INDEXED BY` JSON 键）与 `%:retry:%`；**裁剪其余已结束非索引过程事件行**，由永久表 `agent_work_revisions`（存 `canonical_seq` 空间水位）保证 `revision`、`execution_links_revision` 与 `worker_records_revision` 严格单调不回退。
  4. `agent_work_sessions.payload` 实时维护 `has_turns`、`latest_turn_id`、`latest_turn_status`、`latest_turn_seq`、`latest_active_at`，使 `activity()` `pendingLink`、`delegation()` `latestTurnJoin` 与 `workExecutionLinks` 不受子轮次淘汰影响；`replyAnchor()` 直接读 `message_sent` 不强依赖 `INNER JOIN agent_work_turns`。
  5. 环形淘汰在 `Work.append()` 中位于 `usageFacts.work()` 之后执行，每 Agent 保留最近 **20 轮 `global_main`** + 每子会话最多 5 轮（总计封顶 30 轮），严格豁免活跃轮次、最新带 `usage` 主轮次及 `replied = 0` 的 `direct_message_turns`。后台存量瘦身按 200 行/批可中断调度，在 `app.close()` 立即注销定时器并与 `agent-deletion` 互斥。
- **理由**：真正把 `agent_work_events` + `agent_work_items` + `agent_work_turns` + `work_sync_uploads` 全部锁定在常数上界（4,000 Agent 稳态 **~200 MB**，告别 48 GB/月事件行膨胀），同时保护全部 7 项跨功能永久依赖。

### 4. 能力协商 `work_edge_relay` + 多节点精确路由 + 离线明确提示
- **结论**：
  - `node.register` 请求声明 `capabilities.work_edge_relay?: boolean`，服务端 ack 返回 `work_edge_relay: 1`（`received` 端可选，保障新节点连旧 IM 零失败）。
  - `node.work.query` 独立配置 `5_000ms` 超时与断连立即失败（`503 node_offline`）。
  - 会话级路由（`turns`/`turn`/`items`/`item`/`controls`）按 `agent_work_sessions.node_id` 定位真实承载节点（兼容 `pa_restore` 后的历史节点会话）；根级路由（`view` / `focus`）先解析目标会话再按该节点路由。
  - 错误码严格区分：`deleted` → 立即 `410`（绝不降级）；`unauthorized` → 立即 `403`（绝不降级）；`not_found`（在线且 `current`）→ `404`；仅 `unavailable` / 超时 / 离线 / `IM_WORK_EDGE_RELAY=0` 回退至 IM 轻量骨架。
  - 在线代理返回节点原始权威轮次与条目（含 `timeline=combined` 与 `standaloneCompactions`），由 IM 统一叠加 `seq_offset`、`workExecutionLinks`、活跃进度、健康状态、生命周期与 `latest_main_usage` 兜底；离线回退对 `detail_stripped: true` 的条目**省略 `detail_deferred` 字段（`undefined`，不输出非法的 `false` 以符合 `z.literal(true).optional()` 契约）** 并输出 `offline_detail_omitted: true`，Web 与 iOS 呈现温和离线提示而非触发无效重拉循环。

## 接口与数据流

### 新增只读 Gateway RPC：`node.work.query`（`packages/product-contracts/src/node-rpc.ts`）

- **请求**：`{ agent_id, owner_id, action, ...params }`（超时 `5_000ms`，断连立即失败）
  - `action = 'view'`: `{ session_id?, message_id?, before_turn?, before_seq?, timeline?: 'main' | 'combined', limit?, view_mode?: 'full' | 'summary', catalog?: 'inline' | 'separate' }`
  - `action = 'turns'`: `{ session_id, before_turn?, limit?, view_mode?: 'full' | 'summary' }`
  - `action = 'turn'`: `{ session_id, turn_id }`
  - `action = 'items'`: `{ session_id, turn_id, after_seq?, after_revision?, limit?, view_mode?: 'full' | 'preview' }`
  - `action = 'item'`: `{ session_id, turn_id, item_id }`
  - `action = 'focus'`: `{ session_id?, turn_id?, message_id?, timeline?: 'main' | 'combined', catalog?: 'inline' | 'separate' }`
  - `action = 'controls'`: `{ session_id, limit? }`
- **响应**（单次响应 `<= 1 MiB`）：
  - `{ ok: true, data: <结构化投影结果> }`
  - `{ ok: false, error: 'deleted' | 'not_found' | 'unauthorized' | 'unavailable' }`

### 主流程时序图（同坐标写入 + 在线代理 + 离线回退）

```mermaid
sequenceDiagram
  participant RT as DSH / CLI Runtime
  participant Node as Node (InboxStore + WorkSync)
  participant IM as IM Server (WorkRecords + Gateway)
  participant Client as Web / Desktop / iOS

  RT->>Node: 工具调用 / 思考 / 文本事件
  Note over Node: InboxStore.append(): 32 KiB UTF-8截断 + 去base64
  Node->>Node: 单事务写 journal + node_work_* + event_dedup (seq=N)
  Node->>IM: WorkSync 上传 <=4 KiB 骨架 (seq=N, content_sha256)
  IM->>IM: canonical_seq = seq_offset + N -> 写骨架 + 更新 revisions + usageFacts -> 20轮环形淘汰
  IM-->>Client: WS agent.work.updated (revision = canonical_seq)

  alt 目标会话所属节点在线且支持 work_edge_relay
    Client->>IM: GET /im/v1/agents/:id/work/sessions/:s/turns/:t/items/:item
    IM->>IM: 鉴权 canViewAgentWork + 410校验 + 查 session.node_id
    IM->>Node: WS RPC node.work.query (action=item, 5s超时)
    Node->>Node: 校验 owner_id + 删除栅栏 -> O(log N) 读 node_work_items
    Node-->>IM: 完整 32 KiB 详情 (seq=N)
    IM-->>Client: 200 OK (seq=seq_offset+N, detail_source="node")
  else 节点离线 / 超时 / unavailable
    Client->>IM: GET /im/v1/agents/:id/work/sessions/:s/turns/:t/items/:item
    IM->>IM: 回退读 IM 轻量骨架 (同一 canonical_seq 坐标)
    IM-->>Client: 200 OK (detail_source="im_skeleton", offline_detail_omitted=true)
  end
```

### 节点与 IM 配额与清理常数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `WORK_FIELD_MAX_BYTES` | `32_768` (32 KiB) | 节点写前单文本字段 UTF-8 安全截断上限 |
| `WORK_EVENT_MAX_BYTES` | `65_536` (64 KiB) | 节点写前单事件序列化上限 |
| `WORK_INLINE_IMAGE_MAX_BYTES` | `2_048` (2 KiB) | 超过此阈值的 base64 图片数据剥离为摘要 |
| `NODE_WORK_MAX_TURNS_PER_AGENT` | `500` | 节点每 Agent 权威投影保留轮次上限 |
| `NODE_WORK_MAX_BYTES_PER_AGENT` | `26_214_400` (25 MiB) | 节点每 Agent 权威投影字节上限 |
| `NODE_JOURNAL_RETAIN_MS` | `3 * 86_400_000` (3 天) | 已确认且已投影的原始 `journal` 保留时长 |
| `NODE_RUNTIME_EVENTS_TAIL` | `200` | `global` 会话超出 `checkpoint.throughSeq` 后的尾部保护条数 |
| `IM_SKELETON_MAIN_TURNS` | `20` | IM 每 Agent `global_main` 离线骨架保留轮次 |
| `IM_SKELETON_CHILD_TURNS` | `5` | IM 每个子会话离线骨架保留轮次 |
| `IM_SKELETON_MAX_TURNS_PER_AGENT` | `30` | IM 每 Agent 离线骨架总轮次上限（稳态 ~50 KB/Agent） |
| `IM_SKELETON_ITEM_MAX_BYTES` | `4_096` (4 KiB) | IM 单条 `agent_work_items` 骨架最大字节 |
| `IM_WORK_EVENTS_WINDOW_MS` | `3 * 86_400_000` (3 天) | IM `turn_*`/`run_*`/`worker_state` 索引事件保留窗口 |
| `IM_WORK_SYNC_RECEIPTS_KEEP` | `200` | IM 每 journal 保留的最近已提交 `work_sync_uploads` 回执数 |

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与边界 |
|---|---|---|
| Web | shared | 共享 `src/IM/frontend/src/features/settings/agents/agent-work-panel.tsx` 与 `agent-work-presenters.tsx` 消费可选 `offline_detail_omitted` 与 `truncated` 标记，呈现清晰离线只读提示与截断说明；所有既有分页、回复锚点与实时刷新透明兼容。 |
| Desktop (macOS) | shared | 复用 Web 共享前端与 `generated_desktop_http.rs` 自动生成契约；本机直连通道不受影响。 |
| Desktop (Windows) | shared | 同 Desktop (macOS)，复用 Web 共享前端与生成契约，无平台差异逻辑。 |
| iOS | native-sync | 同步生成 `GeneratedContracts.swift` / `NativeHTTPValidation.js`，在 `AgentWorkModels.swift` 与 `AgentWorkView.swift` 增补可选 `detail_source` / `offline_detail_omitted` 解码及离线预览提示文案。 |
| Node (macOS / Windows / Linux) | shared | `packages/personal-assistant` + `apps/node` 跨三平台一致实现写前 32 KiB 截断、同库 `node_work_*` 投影、安全清理与只读 `node.work.query` 处理器。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码、架构与容量审查组 | 1) 统一 `canonical_seq` 坐标、写前 32 KiB UTF-8 截断/去 base64、节点 `node_work_*` / 3 天 `journal` / `rolloverJournal` / `runtime_events` 安全裁剪是否正确；2) IM 轻量骨架、非索引事件裁剪、单调 `agent_work_revisions`、全部 7 项跨功能依赖保护与全量↔骨架幂等校验是否闭合；3) `node.work.query` 权限/410/多节点路由/5s 超时降级/双端契约是否无漏洞；4) 4,000-Agent 等比例压测是否满足稳态 <= 60 KB/Agent。 | `change-code-review` + `performance-review`（M3 完成后） | 完整 diff、M1–M3 全部单测与集成测试、4,000-Agent 等比例容量脚本数据、`check:client-contracts`、`inventory:contracts`、`cargo test --lib`、`docs_check.py`、`check_platform_parity.py`。 |
| 真实隔离栈旅程验收组 | 在真实运行的隔离 daily 栈上：1) 在线节点读取超过 20 轮深历史、32 KiB 工具完整详情与旧回复锚点是否流畅无错；2) 停掉节点后刷新与分页是否无缝回退至 IM 20 轮轻量骨架并清晰显示离线提示（不报错、不陷入重拉循环）；3) 聊天正文、`work/stop` 与 Agent 删除 410 回归是否完好。 | `product-journey-review` + `frontend-experience-review`（M3 完成后，共享同一隔离 daily 栈） | 真实 Chromium 浏览器在隔离 daily 栈实测在线深历史 → 节点停机离线回退完整旅程，留存关键截图与录屏，核对零 console/page error。 |

**关键旅程录屏**: 录制一条 Web 端（`1440×900`）在线查看完整工具详情与历史分页 → 节点离线后无缝回退至 IM 20 轮骨架并展示离线省略提示的连续旅程录屏（存档至 `~/.cache/nano-evidence/journeys/refactor-1025/`），验证离线提示与在线恢复的真实视觉与交互体验。

## 契约层增量 (delta-spec)

- **IM Agent Work（`docs/specs/im/agent-work.md`）**：
  - `MODIFIED` **Requirement: 工作记录补传与聊天沟通独立且恢复后完整可查**（原 `:211-225`）：明确节点在写前对单文本字段按 `32 KiB` UTF-8 安全截断（附 `truncated`/`original_bytes`）并剥离 >2 KiB 内联 base64 图片，单事件上限 `64 KiB`（WorkSync 协议仍保留 16 MiB 兼容传输拒绝上限 `event_too_large`）；当双方协商 `work_edge_relay: 1` 时，同步线缆仅传输轻量骨架事件，节点保留权威完整（<=32 KiB）有界副本。
  - `MODIFIED` **Requirement: 已保存工作记录直接读取，节点恢复只补缺口**（原 `:251-267`）、**Scenario: 刷新后回看同一执行过程**（原 `:68-71`）与 **Scenario: Web Work 可以从派工关系进入同一工作记录**（原 `:371`）：明确节点权威投影按单 Agent `500 轮 / 25 MiB` 与 3 天已确认原始 `journal` 窗口有界保留（保留永久会话树与去重索引）；IM 中心永久保留会话树、回复锚点、派工关系、累计 Token 与活跃/控制索引，并对过程明细保留固定窗口离线骨架环形缓存（约 20 轮主执行、单条目 `<= 4 KiB`）；节点离线时从派工图进入展示中心已保存的骨架回看与离线提示。
  - `ADDED` **Requirement: 在线节点经 Gateway 按需代理完整工作记录，离线无缝回退轻量骨架**：节点在线且支持 `work_edge_relay` 时，IM 鉴权与删除校验后经只读 `node.work.query`（5s 超时、按会话承载节点路由、统一单 Agent 序列坐标）透传完整详情与深历史（零中心写库）；节点离线或代理不可用时透明回退至 IM 20 轮轻量骨架并在正文被省略的条目上标注 `offline_detail_omitted`，Web 与 iOS 清晰呈现离线只读提示且不报错。
- **其他领域**：`no spec delta`（聊天正文、审批流、停止控制、DSH 原生轨迹与 Desktop 本机直连既有保证不变）。

## 风险与回退

1. **新旧版本混合部署**：通过 `capabilities.work_edge_relay` / `work_edge_relay: 1` 双向协商平滑过渡；旧节点未协商 `work_edge_relay` 时保持既有 IM 兼容读写与 `detail_deferred` 语义，升级节点后自动启用节点权威投影 + IM 20 轮轻量骨架环形缓存；新节点连旧 IM 时保持发送 32 KiB 有界正文，零中断。
2. **存量生产库后台瘦身**：分批 200 行/批低频执行，严格在 `app.close()` 取消定时器，避免阻塞请求或干扰单元测试回收。
3. **一键降级回退**：环境变量 `IM_WORK_EDGE_RELAY=0` 可在不回滚代码或 schema 的情况下立即关闭在线代理、退回 IM 本地查询。

## 一次性部署迁移

无（增量建表与字段追加均向后兼容，无须人工停机迁移；老生产中心库如需立即回收物理文件体积，可在升级后低峰期常规执行 SQLite `PRAGMA incremental_vacuum` / `VACUUM`）。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E IM + Node 栈 | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily` | 读取 `.e2e-ports.env` 中 `IM_URL`，`curl -sf "$IM_URL/im/v1/health"` 返回 200 |

**Review 驱动方式**：先运行 M1–M3 全量自动化单测、网关代理集成测试、4,000-Agent 等比例容量压测、契约校验与 Rust 单测；再启动隔离 daily 栈用真实 Chromium 验证在线完整查看 → 停掉节点（保留 IM 运行）离线回退轻量骨架及离线提示 → 节点恢复上线后恢复完整详情。

**验收前置**：无（全部依赖本仓现有 Node v24、Python venv、Playwright 与 Rust 工具链）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 共享契约与节点权威有界存储及安全清理 | 无 | default | `packages/product-contracts`, `packages/personal-assistant`（`work-payload-bounds`, `inbox`, `store`, `global-agent`, `work-sync`）, `apps/node`（`main.ts` 能力协商与清理调度） | `[reviewer]` 节点侧写入大输出（>32 KiB）与 base64 图片时在本地可靠截断/剥离且不阻塞 WorkSync；长期运行超过 500 轮或 3 天后节点磁盘有界且重启/热切换/Agent 删除无任何回归。<br>`[worker]` 1) `work-payload-bounds.ts` UTF-8 32 KiB 截断 + base64 剥离 + 64 KiB 封顶 + 骨架投影器单测全绿；2) `InboxStore.append()` 同事务写入 `node_work_*` + `metadata['journal_seq']` + `node_work_event_dedup` + 500 轮/25 MiB 配额清理 + 3 天 `journal` 清理 + `rolloverJournal()` + `runtimePredecessors`/`deletionSessionIds` 回归单测全绿；3) `runtime_events` 安全窗口裁剪单测（长在途轮次、`store.cursor`、`pendingPublications`、`single_thread` 豁免）全绿；4) `pnpm build`、`pnpm typecheck` 与 `check:client-contracts` 通过。 |
| M2 | IM 中心统一坐标、档位 2 轻量骨架环形缓存与单调水位 | M1 | default | `apps/im-server`（`schema.sql`, `work-records.ts`, `work-summaries.ts`, `work-execution-links.ts`, `work-sync.ts`, `work.ts`, `gateway.ts`） | `[reviewer]` IM 中心在多轮大输出下保持稳态轻量骨架（约 20 轮/Agent），不破坏头像状态、派工图、子执行链接、回复锚点、累计 Token、未回复私聊回执、停止控制与 Agent 删除 410。<br>`[worker]` 1) `seq_offset` 统一坐标与 `agent_work_revisions` 单调水位单测全绿；2) 全量↔骨架 `identity_sha256` 幂等重传与 `work_sync_uploads` 清理单测全绿；3) 20 轮环形淘汰及全部 7 项跨功能豁免/保真单测（含 `usageFacts` 顺序、`pendingLink`、`delegation`、`workExecutionLinks`、`replyAnchor`、`permission`/`control_result`）全绿；4) 4,000-Agent 等比例容量压测证明 IM 稳态 <= 60 KB/Agent（<= 240 MB 推算总量）。 |
| M3 | Gateway `node.work.query` 在线按需代理、离线回退与 Web/iOS 提示闭环 | M2 | default | `apps/node`, `apps/im-server`, `src/IM/frontend`, `src/IM/ios`, `docs/specs/im/agent-work.md` | `[reviewer]` 1) 隔离 daily 栈实测：在线查看超过 20 轮历史、完整（<=32 KiB）详情与旧回复锚点正常；停掉节点后自动回退 IM 20 轮轻量骨架并展示清晰离线省略提示，无报错、无重拉死循环；节点恢复上线后无缝续接分页与详情；2) 聊天正文、`work/stop`、DSH 原生轨迹与 Agent 删除 410 全绿；交付关键旅程录屏。<br>`[worker]` 1) `node.work.query` 5s 超时/断连失败/多节点会话路由/错误码映射（`deleted`→410、`unauthorized`→403、`unavailable`→降级）与 `IM_WORK_EDGE_RELAY=0` 集成测试全绿；2) Web 与 iOS 离线省略与截断提示单测/契约全绿；3) `pnpm build`、`pnpm typecheck`、`check:client-contracts`、`inventory:contracts`、Rust `cargo test --lib`、`docs_check.py`、`check_platform_parity.py` 与 `tests/contract/` 全绿。 |

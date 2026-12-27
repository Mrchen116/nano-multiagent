# refactor-1025: Edge-First 工作记录分层存储、节点减重与 Gateway 按需代理

## Relations

- Depends on: 无（独立基于 `origin/develop`，不阻塞既有功能 PR 合入）
- Blocks: 无
- Related: `perf-754-bounded-work-transfer`, `feat-1022-sidebar-agent-work-live-stream`

## 原始诉求

> 我在思考这个问题，如果轨迹都落入到我们软件会很重对吧，你看T3 code是咋解决的？首先这些东西上不上IM服务器的库？以及本地我们是否存多一份？T3 code当然和我们不一样，没中心服务器，但是可以参考本地它是否多存一份；

> 我想要根本上，这一次做好这个整体架构

> @[Quote] 这个你看T3 code，告诉我，我才能决策。
> @[Quote] 你觉得呢，每个人后面可能有假设20个长期运行的agent，我们一个服务器普通linux服务器，考虑满足200人使用？你觉得应该怎么设计

> 档位 2（折中兜底），我觉得这个好点，这样就比较用户体验好，也能节省服务器。

> @[Quote] 为什么聊天正文要屏蔽？当然不啊。探活是什么意思？

> 理解了。没问题。

## 澄清记录

- Q1: T3 Code 本地是否多存一份及如何防膨胀？
  A: 经查阅 T3 Code 源码确认，其采用「有界投影 + 四件套减重」策略：写前将 diff/工具大字段截断至 `32 KiB`/`16 KiB`、剥离工具返回中的 base64 图片字节、按 `1 天` 保留窗口定时清理已投影的原始 `orchestration_events`、实时流内存缓冲封顶（1000 条 / 8 MiB）。
- Q2: 面向 **200 人 × 20 长期运行 Agent = 4,000 Agent 运行在 1 台普通 Linux 服务器**，离线可读性与中心成本之间选择哪一档位？
  A: 用户明确选择 **档位 2（折中兜底：Edge-First 节点权威 + IM 轻量骨架环形缓存）**——节点持有完整有界工作记录权威副本，IM 中心不再落全量思考正文/stdout/diff，仅保留极小的永久索引（回复锚点、委派关系、Token 账本、会话树）与每 Agent 固定窗口的离线骨架（约 20 轮、~50 KB/Agent，4,000 Agent 封顶 ~200 MB）；在线查看时由 IM 经 Gateway WS 按需代理节点读取，离线时无缝回退读取 IM 轻量骨架。
- Q3: 聊天正文是否一并裁剪？
  A: 「为什么聊天正文要屏蔽？当然不啊。」聊天 `messages` 表与所有聊天正文、附件完全不动。

## 现状痛点

经代码实查（`origin/develop`），当前工作记录（Work）在 **IM 中心** 与 **本机节点** 两侧均存在多份无界冗余存储，在 200 人 × 20 长期运行 Agent（4,000 Agent）规模下会导致单机 Linux 中心服务与长期运行节点同时失控：

1. **IM 中心 SQLite 双份全量落库且永不清理**：
   - `apps/im-server/src/work-records.ts:370-654` 将每条最大 16 MiB 的原始 Work 事件完整写入 `agent_work_events`，再将完整工具参数/结果/stdout/diff/思考正文再次全量写入 `agent_work_items`（>4 KiB 条目还会写第 3 份预览到 `agent_work_item_previews`），同时 `work_sync_uploads` 永久留存 `committed=1` 记录。
   - `perf-754` 仅治理了分段上传与读侧 4 KiB 预览，**未对 `agent_work_events` / `agent_work_turns` / `agent_work_items` 做任何正文剥离或保留窗口清理**。
   - 按 4,000 Agent × 50 轮/天 × 50 KB/轮 × 2 份计算，中心单机 SQLite 每天新增约 **20 GB**（月增 **~600 GB**），同时承受 4,000 Agent 持续推送全量 stdout/diff 带来的带宽、JSON 解析与 WAL 写锁风暴。
2. **本机节点 4 重存储且原始日志无界膨胀**：
   - 节点本地同时存在 DSH/CLI 原生会话日志、`node.sqlite3:runtime_events`（`GlobalAgent.projectRootPage` 无条件拷贝全部主会话 `RuntimeEvent` 且永不清理）、`global.sqlite3:journal`（无写前大小截断、无 base64 图片剥离、无已确认历史清理）与 `nano_local_workers`。
   - 20 个长期运行 Agent 在单机节点连续运行数月后，`global.sqlite3` 与 `node.sqlite3` 会持续无界增长。
3. **在线查看仍强制依赖中心落库拷贝**：
   - Web 与 iOS 查看在线节点的 Work 详情时，当前只查 IM 本地 SQLite，迫使节点在无人查看时也要把全部重正文（stdout、diff、思考全文）提前上传并长期存放在 IM 中心。

## 目标状态

从架构根源落地 **Edge-First + 档位 2（IM 轻量骨架环形缓存 + Gateway 按需代理）**，在 **零破坏既有 Web/iOS/Desktop 客户端体验与跨功能契约** 的前提下，把 IM 中心与节点磁盘均锁定在确定性上界：

1. **节点成为工作记录的唯一权威有界投影库（T3 Code 四件套减重）**：
   - **写前有界化**：写入节点投影与 `journal` 前自动剥离工具参数/结果中的内联 base64 图片字节，并将单个大文本字段（`stdout`/`stderr`/`diff`/`output`/`text`/`reasoning_content` 等）截断至 **32 KiB**（保留 `truncated: true` 与 `original_bytes` 标记），单事件体积封顶在 **64 KiB** 以内。
   - **节点索引化投影与配额清理**：在节点 `global.sqlite3` 维护轻量索引投影表（`node_work_sessions` / `node_work_turns` / `node_work_items`），按每 Agent 固定上限（默认 500 轮 / 25 MiB）淘汰最旧已完成轮次（绝不淘汰在途轮次）；对已投影且已获 IM 确认的 `journal` 原始行按 **3 天** 窗口自动清理；同步清理 `node.sqlite3:runtime_events` 中已过 checkpoint 安全窗口的历史行。
2. **IM 中心瘦身为「永久微索引 + 档位 2 离线骨架环形缓存」**：
   - **永久微索引不动摇**：完整保留聊天 `messages`、`agent_work_sessions`（含历史 `retired` 会话与 `runtime`）、`agent_work_lifetime_usage`、`agent_work_active_turns`、`agent_work_stops`、`worker_permission_cards`、`deleted_agent_work_links`、`agent_deletions`、`direct_message_turns`、回复锚点（`message_sent`）与派工链接（`session_linked`）。
   - **中心不再落全量重正文**：`agent_work_items` 在 IM 仅保存 `<= 4 KiB` 轻量骨架（工具名、状态、耗时、目标、派工链接、<=320 字预览与 `detail_stripped` 标记），剥离大段思考全文/stdout/diff；`agent_work_events` 对非索引类内容事件仅留极简去重回执（~120 B）而非原样全文；`work_sync_uploads` 定期清理过期已提交回执。
   - **固定窗口环形淘汰**：每 Agent 在 IM 仅保留最近 **20 轮主会话骨架**（及最近活跃子执行少量骨架，总计封顶约 **~50 KB/Agent**），4,000 Agent 稳态总占用封顶 **~200 MB**（不随运行月数线性增长）。
   - **新旧协议平滑协商**：通过 `node.register` 能力协商（`work_edge_relay: 1`），新节点连接新 IM 时在上传前直接发送瘦身骨架事件，降低 90%+ 中心入站带宽；连接旧 IM 或旧节点连接新 IM 时双向无缝兼容。
3. **在线节点由 IM 经 Gateway WS 按需代理，离线透明回退骨架**：
   - 当 Web 或 iOS 访问 `/im/v1/agents/:agent_id/work*`（概览、分页、轮次条目、单条完整详情、回复锚点定位、控制记录）且目标节点在线时，IM 完成鉴权、权限检查与删除墓碑校验（`410`）后，经既有 Gateway WS 发起只读 `node.work.query` RPC，直接从在线节点读取 32 KiB 完整详情与深历史（最多 500 轮），无人查看时零流量、零写库。
   - 当目标节点离线、超时或断连时，IM 透明回退返回本地档位 2 轻量骨架（最近 20 轮），不报错、不白屏；客户端通过既有 `im-work-http` 协议正常展示预览与离线状态提示。

## 用户侧验收标准（不变性）

当前用户在 Web、Desktop 和原生 iOS 上使用 Work 与聊天回复锚点的既有行为包括：查看在线/离线 Agent 的工作记录概览与分页、点击工具行展开参数/结果详情、从聊天消息跳转「查看原工作记录」、在派工图查看主子关系与累计 Token、在头像弹窗观察运行状态与同步状态、在 DSH 会话查看原生轨迹、对已删除 Agent 获得明确 `410` 提示，以及聊天消息正文完整持久化。本次架构升级后，上述行为在节点在线时保持 100% 完整体验，在节点离线时平滑展示最近 20 轮轻量骨架，聊天正文零变化。

### Requirement: 在线节点完整工作记录与深历史查看保持一致
在线节点的 Work 读取改由 IM 经 Gateway WS 按需代理至节点权威有界存储后，Web 与原生 iOS 用户仍通过原路径查看完整思考、工具参数/结果、更早历史分页、子执行与回复锚点。

#### Scenario: 在线查看工作记录概览、分页与单条工具完整详情
- **GIVEN** 目标 Global Agent 所在节点在线且已执行超过 25 轮（超出 IM 20 轮离线骨架窗口），其中包含多步工具调用、思考内容与大段输出（<= 32 KiB）
- **WHEN** 有查看权限的用户在 Web 或 iOS 打开该 Agent 的 Work 视图、向下/向上分页加载第 25 轮并展开工具完整详情
- **THEN** 界面完整呈现最新及超过 20 轮的历史轮次、思考内容与工具完整输入输出详情（大文本超 32 KiB 时明确带截断标记而不崩溃）
- **AND** 权限边界（`canViewAgentWork`）、实时刷新（`agent.work.updated`）、`progress` 进度与已删除 Agent 的 `410 agent_execution_deleted` 响应与变更前完全一致

#### Scenario: 在线从聊天回复气泡跳转定位较早轮次的原工作记录
- **GIVEN** 一条历史回复所属轮次已早于 IM 20 轮离线骨架窗口，但仍保留在节点 500 轮有界历史内且节点在线
- **WHEN** 用户在聊天中点击该回复对应的「查看工作记录」定位入口（`/work/focus?message_id=...`）
- **THEN** IM 经永久回复锚点定位目标轮次并通过在线节点返回该轮完整记录，用户照常直达原执行轮次

### Requirement: 节点离线时平滑回退至 IM 档位 2 轻量骨架而不报错
当节点离线或短暂不可达时，IM 自动回退读取中心轻量骨架环形缓存，不白屏、不抛 500，同时清晰保持离线态。

#### Scenario: 节点离线后仍可回看最近约 20 轮工作骨架与永久指标
- **GIVEN** 目标 Agent 此前运行并同步了 35 轮工作记录，随后其所在节点离线
- **WHEN** 有查看权限的用户打开该 Agent 的 Work 视图、头像活动状态或派工图
- **THEN** 界面正常展示 `node_connection_state: "offline"` 下的最近 20 轮工作骨架（轮次状态、耗时、工具名称/状态/耗时/紧凑预览与最终摘要）、完整会话树、派工关系与累计 Token 统计（`agent_work_lifetime_usage`）
- **AND** 点击某条完整正文仅存于节点的离线工具条目展开时，平稳展示已保留的轻量预览与离线提示（不报错、不崩溃）

### Requirement: 聊天正文与所有既有跨功能契约零退化
本次瘦身仅针对 Work 过程大正文，绝不影响聊天消息、权限审批、停止控制、Agent 删除与 DSH 原生轨迹。

#### Scenario: 聊天正文、停止控制、DSH 原生轨迹与 Agent 删除保持不变
- **WHEN** 用户收发包含长文本与附件的聊天消息、在离线/在线态执行 Work 停止、查看 DSH 原生轨迹或彻底删除 Agent
- **THEN** 聊天正文与附件 100% 完整持久化不受影响；`work/stop` 与 `direct_message_turns` 行为不变；DSH 原生轨迹与 `DSH <-> CLI` 热切换保持不变；删除 Agent 后节点与 IM 同步清除对应记录并继续对旧链接返回 `410`

## 影响范围

- `packages/product-contracts`: 新增 `node.work.query` 网关 RPC 契约、更新 `node.register` 能力协商字段（`work_edge_relay`），并同步可选客户端契约生成产物。
- `packages/personal-assistant`: 新增写前负载有界化模块（32 KiB 截断 + base64 图片剥离 + 骨架精简器）、节点本地权威索引投影表与按 Agent 配额/TTL 清理、`node.sqlite3:runtime_events` 安全窗口清理、`WorkSync` 按能力协商发送瘦身骨架。
- `apps/node`: 挂载只读 `node.work.query` 网关 RPC 处理器（鉴权 `owner_id` / 删除拦截 / 1 MiB 响应上限），接入节点周期性/回合后轻量维护清理。
- `apps/im-server`: `WorkRecords` 改为仅存轻量骨架与永久微索引 + 每 Agent 20 轮环形淘汰；`apps/im-server/src/work.ts` 对在线节点读请求透明代理 `node.work.query` 并无缝降级到 IM 轻量骨架；`gateway.ts` 广告 `work_edge_relay: 1` 能力。
- `docs/specs/im/agent-work.md`: 更新中心存储边界、32 KiB 写前有界化、在线节点按需读取与离线 20 轮骨架回退契约。

## 迁移与回滚策略

- **平滑增量迁移（零停机、双向兼容）**：
  - 节点侧 `global.sqlite3` 新增 `node_work_sessions` / `node_work_turns` / `node_work_items` 表采用 `CREATE TABLE IF NOT EXISTS`，启动时若表为空且本地 `journal` 有历史，按有界窗口（最近 500 轮）增量回填投影一次后即进入 O(1) 实时投影。
  - IM 中心既有 `agent_work_events` / `agent_work_turns` / `agent_work_items` 表结构保持兼容（仅增加按需瘦身与环形淘汰逻辑），启动后在后台分批执行存量瘦身/环形裁剪（不阻塞主线程与请求）；已协商 `work_edge_relay` 或携带骨架标记的事件入库侧立即执行环形淘汰，尚未升级的老节点在完成升级前仍保留 IM 兼容查询。
  - 通过 `node.register` 能力位 `work_edge_relay: 1` 协商：旧 IM 不会收到瘦身后的线缆事件，旧节点也不会被派发 `node.work.query`。
- **回滚策略**：
  - 所有变更均向后兼容既有 `im-work-http` Wire 契约；若需紧急回退到中心直读，只需通过环境变量开关 `IM_WORK_EDGE_RELAY=0` 即可立即关闭 IM -> Node 按需代理并退回 IM 本地查询，无须回滚数据库 schema。

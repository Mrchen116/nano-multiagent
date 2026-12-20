# bugfix-1046: 修复单线程会话失效图片阻塞、Work 无轮次控制项淘汰与历史输入全表扫描

- **Unit**: `bugfix-1046-pa-single-thread-image-resilience-and-work-prune` (`bugfix` lite)
- **审计来源**: `PA-4`、`PA-10`、`PA-12`

## 问题现象

1. **单张失效图片永久阻塞单线程会话与节点配置下发（`PA-4`）**：
   - 在 `SingleThread.messageContent()` 中，`this.options.image(attachment.url, binding.agentId)` 抛错或附件记录缺失时未做捕获。
   - 一旦群后台暂存消息或当前触发消息包含已过期/404/不支持的栅格图片，`submitAdmitted()` 直接抛错退出，该消息永久滞留在 `pendingInputs(binding.sessionId)`（`accepted = 0 AND terminal IS NULL`）。
   - 同一会话后续所有消息每次 `flushInputs()` 都会先重放该坏消息并再次失败，会话彻底卡死，且 `SingleThread.busy` 恒为 `true`，导致需要等待空闲的节点配置热更新也被永久阻塞。
2. **Work 面板无轮次控制/定时项无限累积并遮蔽最新 `/compact` 结果，且已淘汰轮次的回复锚点残留（`PA-10`）**：
   - `NodeWorkStore.prune()` 只淘汰 `node_work_turns` 中超出上限的轮次及其关联 `node_work_items`，从未淘汰 `turn_id = ''` 的无轮次控制/定时项（`cron_trigger`、`cron_delivery`、`/compact` `control_result`），也未清理指向已淘汰轮次的孤儿 `node_work_reply_anchors`。
   - 同时 `NodeWorkStore.query()`（`turns` / `view`）使用 `ORDER BY seq ASC LIMIT 100` 读取 `control_items`，当累计超过 100 条定时触发后，只返回最早的 100 条旧记录，最新的 `/compact` 结果与近期定时触发对用户完全不可见；而引用已淘汰轮次 `message_id` 的 `view` 查询仍会返回悬空 `focus` 指针。
3. **每次检查 `SingleThread.busy` 与会话热路径均全量加载并 `JSON.parse` 历史输入（`PA-12`）**：
   - `SingleThread.busy` 遍历全库所有历史与活跃会话绑定，并对每个会话调用 `store.inputs(binding.sessionId)` 全量读取和 `JSON.parse` 所有历史已完成消息 payload，仅判断是否存在 `!input.terminal` 或活跃投递。
   - `SingleThread`（`reconcileAdmitted`、`approvalAdmitted`）与 `GlobalAgent`（两处会话状态检查）同样全表加载 `store.inputs(sessionId)` 来查询当前活跃轮次、最新 `trigger_source` 或同话题后续有效消息，随历史会话增长产生明显主线程同步 SQLite + JSON 解析抖动。

## 根因定位

1. `packages/personal-assistant/src/single-thread.ts`：`messageContent()` 直接裸调 `await this.options.image(...)` 且未区分“历史/群后台暂存消息图片”与“当前直达触发消息图片”，违背了 `docs/specs/gateway/relay-protocol.md` 中“历史图片拉取失败降级为 `[Image unavailable: ...]` 文本占位符、当前请求图片拉取失败直接向用户返回失败并终结本条输入”的容错契约。
2. `packages/personal-assistant/src/node-work-store.ts`：`prune()` 缺少对 `turn_id = ''` 行和孤儿 `node_work_reply_anchors` 的清理 SQL；`query()` 的 `control_items` 查询方向为 `ORDER BY seq ASC LIMIT 100` 而非按最新截断后恢复时间正序。
3. `packages/personal-assistant/src/store.ts`、`single-thread.ts`、`global-agent.ts`：`NodeStore` 未提供基于索引列的轻量查询接口，导致上层调用方退化为 `store.bindings()` + `store.inputs(sessionId)` 全量反序列化。

## 修复方案

1. **按 `relay-protocol.md` 契约分级容错图片读取（`PA-4`）**：
   - 在 `SingleThread.messageContent()` 中增加 `degradeBrokenImages` 模式：对于群后台暂存消息与定时合并消息（`deadline || !carrier`），当附件缺失或 `this.options.image(...)` 抛错时，内联降级为 `[Image unavailable: <name> — content was not read (<reason>)]` 文本块，不阻断后续正常文本、有效附件和当前用户触发消息进入 `session.submit`。
   - 对于当前直达触发消息自身的图片读取失败（`carrier && !deadline`），抛出 `CurrentInputImageError`；`submitAdmitted()` 捕获后先通过幂等 `deliverPreSubmitFailure()`（以 `image-failed:<sessionId>:<messageId>` 去重，并在 `purgeAgent()` 中同步清理）向用户发送 `delivery_status: 'failed'` 的明确失败气泡与 `'failed'` 投递回执，随后调用 `store.failUnsubmittedInput()` 将该未提交触发输入标记为终态（`terminal = {"kind":"failed","reason":"image_unavailable"}, evidence_final = 1`），同时把未提交批次中的群后台暂存消息原样放回 `group_background` 并重新调度定时窗口，确保既不丢群上下文，也绝不卡死 `pendingInputs` 或 `SingleThread.busy`（若因节点完全断网导致回执通道本身不可达，则保持未终结以便重连后自动重试）。
2. **Work 无轮次项最新窗口裁剪、容量回收与孤儿回复锚点清理（`PA-10`）**：
   - 在 `NodeWorkStore` 新增部分索引 `node_work_items_control_seq ON node_work_items(root_agent_id, seq) WHERE turn_id = ''`。
   - `NodeWorkStore.prune()` 按 `maxTurns` 上限保留每个 Agent 最新的 `turn_id = ''` 记录，并清理 `(session_id, turn_id)` 已不在 `node_work_turns` 中的孤儿 `node_work_reply_anchors`。
   - `NodeWorkStore.query()`（`turns` 与 `view`）改为 `ORDER BY seq DESC LIMIT 100` 取最新 100 条后再 `.reverse()` 按时间正序返回。
3. **基于 SQLite 索引的 `O(1)` 忙闲与热路径查询（`PA-12`）**：
   - 在 `NodeStore` 新增 `sessions_by_agent` 与 `inputs_non_terminal` 索引，并提供 `hasActiveSingleThreadWork(agentIds)`、`activeInputTurn(sessionId)`、`latestInputTriggerSource(sessionId)` 与 `hasLaterSubstantiveInput(sessionId, turn, threadRoot)`。
   - 更新 `SingleThread.busy`、`SingleThread.reconcileAdmitted`、`SingleThread.approvalAdmitted` 及 `GlobalAgent` 两处调用点，彻底消除对已完成历史消息 payload 的全表读取与 `JSON.parse`。

## 五端对齐矩阵

| 端 | 处置策略 | 说明 |
|---|---|---|
| Node / Personal Assistant (`macOS` / `Linux` / `Windows`) | `native-sync` | 运行于全平台节点侧 `@nano/personal-assistant`，统一生效 |
| Web (`src/IM/frontend`) | `platform-exempt` | 既有失败气泡与 Work `control_items` 渲染契约不变，无需前端改动 |
| Desktop (`macOS`) | `platform-exempt` | 节点侧会话投递与 SQLite 查询修复，不涉及桌面壳层代码 |
| Desktop (`Windows`) | `platform-exempt` | 节点侧会话投递与 SQLite 查询修复，不涉及桌面壳层代码 |
| iOS (`src/IM/ios`) | `platform-exempt` | 既有失败消息与 Work 数据结构不变，无需客户端改动 |

- **Spec 核对**：`no spec delta`（使实现严格对齐既有 `docs/specs/gateway/relay-protocol.md` 图片降级与失败终态契约，以及既有 Work 存储留存边界）。

## 验证计划与结果

- `packages/personal-assistant/tests/single-thread-batching.test.ts`：覆盖群后台坏图降级为 `[Image unavailable: ...]` 不阻塞后续 `@` 触发、当前触发消息坏图返回 `failed` 气泡与回执且保留群后台暂存消息、后续消息与 `product.busy` 正常恢复。
- `packages/personal-assistant/tests/node-work-store.test.ts`：覆盖超过 100 条 `turn_id = ''` 项时 `turns`/`view` 返回最新 100 条（含最新 `/compact`）且按 `seq` 升序排列，以及 `pruneWorkStorage` 回收旧 `turn_id = ''` 项与孤儿 `node_work_reply_anchors`。
- `packages/personal-assistant/tests/store.test.ts`：覆盖 `hasActiveSingleThreadWork`、`activeInputTurn`、`latestInputTriggerSource`、`hasLaterSubstantiveInput` 及 `purgeAgent` 清理 `image-failed:*` 命令回执。
- 全量运行 `@nano/personal-assistant` 单测、`typecheck`、`./scripts/docs-check` 与 `check_platform_parity.py`。

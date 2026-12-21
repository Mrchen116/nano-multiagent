# bugfix-1054-managed-channels-revoke-and-gmail-event-sources: 托管通道撤权清理、Gmail 事件源分页与停用竞态、Heartbeat 缓存懒绑定及状态 Outbox 合并修复

## Relations

- Related: `refactor-881`, `feat-892`, `feat-1030`

Platform-Parity-Exempt: Node-internal Gmail users.history.list pagination field (gmailReplies.history.nextPageToken) and daemon channel/event-source/heartbeat fixes; no IM client HTTP/WS wire changes.

## 原始报告

跨平台可靠性与性能审计（`PA-8`, `PA-9`, `PA-11`, `PA-14`）：

1. **PA-8**：`ManagedChannels.revoke()` 在节点权限被撤销（`fatal_owner_mismatch`）时仅在内存中停止连接，未清空 `channels.sqlite3` 的 `state` 与 `outbox`，导致节点重启后再次从本地加密缓存重连已撤权的飞书/微信机器人。
2. **PA-9**：`ManagedEventSources` 与 `GmailEventSourceDriver` 存在四处缺陷：
   - 永久删除已停止的 Agent 时，`ManagedEventSources.purgeAgent()` 仅遍历已清空的 `this.instances`，漏调 `cached.sources` 的 `options.purgeSource`，残留磁盘事件源状态目录（`NANO_EVENT_STATE_DIR` / `gmail-cursor.json`）；
   - `pauseAgent()` 先 `resetCursor()` 后 `drop()`，且 `GmailEventSourceDriver.stop()` 未中止在途请求或等待 `syncOnce()` 结束，导致停用瞬间的在途轮询重新写回 `gmail-cursor.json`，重新启用后重放停用期间的全部历史邮件；
   - `ensureAccessToken()` 与 `gmailGet()` 的 `fetch` 无超时上限，单次 TCP 挂死永久卡死 `this.syncing`；
   - `gmailReplies.history` 与 `syncOnce()` 未处理 `nextPageToken` 分页，单轮超过一页的历史变更推进 `historyId` 后静默丢信。
3. **PA-11**：`Heartbeat` 每秒循环无条件从磁盘读取并解析每个活跃 Agent 的 `HEARTBEAT.md`，且在判断任务是否到期前先调用 `options.binding(agent)`（触发 IPC `session.ensure`），同时缺少逐 Agent 故障隔离。
4. **PA-14**：IM 长期不可达期间，通道与事件源的反复重连状态变更向 `channels.sqlite3` 和 `event-sources.sqlite3` 的 `outbox` 无限追加历史 `channel.status` / `event_source.status` 行，重连后按 `LIMIT 1` 串行逐条发送造成状态风暴。

## 现象 / 复现

1. **撤权节点重启后重连外部机器人（`PA-8`）**：
   - `ManagedChannels.flush()` 收到 `fatal_owner_mismatch` 调用 `revoke()` 后停止内存实例；随后重启该节点进程，`start()` 从 `state` 表读回 `manifest` 并重新拉起飞书长连接/微信长轮询，与真实归属节点争抢消息。
2. **事件源删除泄漏、停用重放、网络挂死与分页丢信（`PA-9`）**：
   - Agent 先停用（`pauseAgent` 清空 `this.instances`）再永久删除（`purgeAgent`）时，`purgeSource` 回调调用次数为 0；
   - Gmail 轮询在途时停用 Agent，`resetCursor()` 删除游标文件后，在途 `syncOnce()` 结束并调用 `writeCursor()` 重新落盘旧基线，恢复启用后重放停用窗口内的邮件；
   - 上游 OAuth 或 Gmail HTTP 响应挂起时，`this.syncing` 永不释放；
   - `users.history.list` 返回 `nextPageToken` 时仅消费第 1 页即把 `cursor.historyId` 推进到最新值，第 2 页及之后的新增邮件被永久跳过。
3. **Heartbeat 空闲每秒磁盘读取、无效 IPC 唤醒与跨 Agent 级联阻塞（`PA-11`）**：
   - 即使配置为 `30m` 周期，每秒 tick 仍执行 `readFile(HEARTBEAT.md)` + 任务解析 + `options.binding(agent)`（`session.ensure`）；任一 Agent 的 `HEARTBEAT.md` 解析或运行异常会中断后续 Agent 的同轮心跳评估。
4. **离线状态 Outbox 积压串行风暴（`PA-14`）**：
   - `relay.ready === false` 期间同一 `channel_id` 或 `source_id` 多次状态跳变会在 `outbox` 中堆积大量过时 `*.status` 帧，阻塞重连后的最新状态与调和回执上报。

## 根因

1. **`ManagedChannels.revoke()` 与 `ManagedEventSources.revoke()` 持久化清理不对称（`PA-8`）**：
   - 原始设计意图（[`docs/specs/gateway/service-lifecycle.md`](../../../specs/gateway/service-lifecycle.md) 与 [`docs/specs/gateway/external-channels.md`](../../../specs/gateway/external-channels.md)）：本地加密缓存用于网络中断期间的离线自治，但节点一旦被明确撤权（`fatal_owner_mismatch`），必须终止本地受管通道并放弃本地缓存执行权。
   - `ManagedChannels.revoke()` 未串行接入 `this.chain`（注意 `this.chain` 内仅异步触发 `void this.flush()` 而不 `await this.flush()`，因此在 `flush()` 内等待 `revoke()` 串行落链不会产生死锁），也未执行 `DELETE FROM state`、`DELETE FROM outbox` 及缓存通道的 `options.remove`。
2. **生命周期两阶段停删与在途 I/O 边界未闭合（`PA-9`）**：
   - Agent 生命周期遵循“先停用、确认停止后再删除”，导致 `purgeAgent()` 执行时 `this.instances` 往往已为空；原实现误以 `this.instances` 而非 `cached.sources` 作为磁盘清理集合。
   - `pauseAgent()` 调用顺序颠倒（先清游标再停驱动），且 `GmailEventSourceDriver` 缺少每次运行绑定的 `AbortController`、30s 请求超时及 `!this.stopped` 写盘门禁；`gmailReplies.history` schema 漏声明 `nextPageToken`。
   - **必须保住的不变量**：正常节点重启（`stop()`）保留 `gmail-cursor.json` 以免漏信或重放历史；仅 Agent 停用（`pauseAgent()`）先完整中止并等待在途同步退出后再清除游标；分页拉取途中若任一页遇到 401/429/5xx 失败，绝不提前推进 `cursor.historyId`。
3. **Heartbeat 缺少文件元数据缓存、前置到期过滤与循环异常隔离（`PA-11`）**：
   - `evaluate()` 将 `readFile` 与 `await this.options.binding(agent)` 放在 `heartbeatDue()` 判断之前，且 `for (const agent of this.options.agents)` 循环内无逐 Agent `try/catch`。
   - **必须保住的不变量**：按 `(path, stat.mtimeMs, stat.size, settings)` 缓存解析结果；仅在存在 `pending` 待恢复意图或本轮确有 `dueTasks.length > 0` 时才调用 `options.binding(agent)`；单个 Agent 报错不得饿死同轮后续 Agent，同时保留 `tick()` 末尾汇总抛出首个异常（及 `onError` 上报其余异常）的既有调用契约。
4. **状态入队缺少同实体未发送帧合并，且需满足 IM 服务端序号契约（`PA-14`）**：
   - `ManagedChannels.enqueue('channel.status')` 与 `ManagedEventSources.enqueue('event_source.status')` 均无条件 `INSERT INTO outbox`。
   - **必须保住的不变量**：
     - 非状态帧（`channel.reconcile.result`、`channel.runtime_metadata`、`event_source.reconcile.result`、`event.recent_report`）及当前正在 WebSocket 在途发送（`inFlightOutboxSeq`）的行**绝不删除或改写**；
     - IM 服务端 `apps/im-server/src/channels.ts` 对新 `runtime_incarnation` 的首帧严格校验 `instance_started === true && status_sequence === 1`，因此当被合并的未发送旧行中存在同一 `runtime_incarnation` 的 `instance_started: true` 时，合并后的最新状态帧必须同时保持 `instance_started: true` 与 `status_sequence: 1`；
     - `event_source.status` 合并同一 `source_id`（且相同 `observed_revision`）未发送状态帧时，若旧帧已携带 `account_email` 或 `last_activity_at` 而新帧省略，保留该非空元数据。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `core-review` | 1. `ManagedChannels.revoke()` 是否无死锁地停止活跃实例、移除缓存通道并清空 `state`/`outbox` 以防重启重连；<br>2. `ManagedEventSources.purgeAgent()` 是否清理已停用及 Webhook 缓存源，`pauseAgent()` + `GmailEventSourceDriver.stop()` 是否彻底消除停用期游标写回竞态，超时与 `nextPageToken` 多页拉取是否无丢信；<br>3. `Heartbeat` 是否在无到期任务时跳过 `readFile`（`mtimeMs` 未变时）与 `options.binding()`，并实现跨 Agent 异常隔离且不破坏既有恢复语义；<br>4. `channel.status` 与 `event_source.status` 离线合并是否严格保护在途帧、非状态帧及 IM 服务端 `instance_started && status_sequence === 1` 契约。 | `change-code-review` | `@nano/product-contracts` 构建与客户端契约校验、`@nano/personal-assistant` 单元测试与全仓类型检查、平台对齐门禁脚本 |

**关键旅程录屏**: 不录：本次变更均为 Node 后台守护进程通道/事件源生命周期、Gmail 轮询驱动、Heartbeat 调度与 SQLite Outbox 队列修复，无前端或原生客户端界面交互改动，由确定性单元测试与模拟服务验证。

## 修复

1. **`ManagedChannels.revoke()` 持久化缓存与 Outbox 全量清理（`PA-8`）**：
   - `packages/personal-assistant/src/managed-channels.ts`：将 `revoke()` 串行接入 `this.chain`（无死锁等待，因 `this.chain` 内仅异步触发 `void this.flush()`），收集全部活跃实例与 `state` 缓存中的 `channel_id`，停止实例并逐个执行 `options.remove(id)`，清空 `this.instances` / `this.revisions` 后执行 `DELETE FROM state`、`DELETE FROM outbox` 并置空 `this.inFlightOutboxSeq`，防止撤权节点重启后从本地缓存重连外部机器人。
2. **`ManagedEventSources` 停删清理、`GmailEventSourceDriver` 停止竞态与超时/分页修复（`PA-9`）**：
   - `packages/personal-assistant/src/event-sources.ts`：`purgeAgent()` 合并活跃 `this.instances` 与持久化 `cached.sources` 中归属该 Agent 的全部 `source_id`（含已停用源与 `webhook` 源）调用 `options.purgeSource(id)`；`pauseAgent()` 改为先 `await this.drop(id)`（彻底终止运行实例并等待在途任务退出）再调用 `instance.driver.resetCursor()`，消除在途同步写回旧 `gmail-cursor.json` 的竞态；
   - `packages/product-contracts/src/event-sources.ts`（并同步运行 `scripts/generate-client-contracts.ts` 更新生成的客户端校验包 `NativeHTTPValidation.js`）：`gmailReplies.history` 补充 `nextPageToken: text.optional()`；
   - `packages/personal-assistant/src/gmail-event-source.ts`：引入每次运行绑定的 `AbortController` 与默认 30s `AbortSignal.timeout(requestTimeoutMs)`，`stop()` 立即 `abort()` 在途 OAuth / Gmail 请求并等待 `this.syncing` 收敛，`writeCursor()` 与 `syncOnce()` 全程检查 `this.stopped`；`syncOnce()` 按 `nextPageToken` 循环拉取全部分页（含重复 `pageToken` 死循环防护），仅在全部分页拉取成功后统一消费新增邮件并推进 `cursor.historyId`。
3. **`Heartbeat` 跨 Agent 故障隔离、`mtimeMs` 解析缓存与懒会话绑定（`PA-11`）**：
   - `packages/personal-assistant/src/heartbeat.ts`：`tick()` 对每个 Agent 独立 `try/catch`（后续异常通过 `onError` 上报，循环结束后再抛出首个异常以保留既有调用契约）；新增按 `(path, mtimeMs, size, intervalMs, activeHours)` 命中的 `HEARTBEAT.md` 解析缓存避免每秒重复磁盘读取与正则解析；在确认存在 `pending` 待恢复意图或 `dueTasks.length > 0` 之前不调用 `options.binding(agent)`，消除空闲周期每秒无效的 `session.ensure` IPC 唤醒。
4. **离线 `channel.status` 与 `event_source.status` Outbox 未发送帧合并（`PA-14`）**：
   - `packages/personal-assistant/src/managed-channels.ts` 与 `packages/personal-assistant/src/event-sources.ts`：新增 `inFlightOutboxSeq` 标记当前正在等待 WebSocket ACK 的在途行；`enqueue('channel.status')` 与 `enqueue('event_source.status')` 合并同一 `channel_id`（同 `runtime_incarnation`）或同一 `source_id`（同 `observed_revision`）尚未发送的旧状态行，并在被合并旧行含 `instance_started: true` 时保留 `instance_started: true` 与 `status_sequence: 1`（满足 IM 服务端新 `runtime_incarnation` 首帧校验契约），在 `event_source.status` 合并时保留已探知的非空 `account_email` / `last_activity_at`，严格不触碰非状态帧与在途帧。

## 验证

在独立 worktree（`unit/bugfix-1054-managed-channels-revoke-and-gmail-event-sources`）执行并通过：

- `pnpm --filter @nano/product-contracts build && pnpm --filter @nano/personal-assistant build`：编译通过；
- `pnpm exec tsx scripts/generate-client-contracts.ts && pnpm check:client-contracts && pnpm inventory:contracts && pnpm check:ios-runtime`：客户端生成契约、全仓边界清单与 iOS 运行时校验全部通过；
- `pnpm typecheck`：全仓 9 个 workspace 包、`evals` 与 `scripts/contract-inventory` 类型检查零错误；
- `pnpm exec vitest run --maxWorkers=2 packages/personal-assistant/tests/managed-channels.test.ts packages/personal-assistant/tests/event-sources.test.ts packages/personal-assistant/tests/heartbeat.test.ts packages/personal-assistant/tests/runtime-assembly.test.ts`：4 个测试文件、17 项用例全部通过；
- `NANO_TEST_BASE_REF=origin/develop pytest -q tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py`：18 项契约测试全部通过；
- `./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1054-managed-channels-revoke-and-gmail-event-sources`：全部通过。

# bugfix-1036-im-windows-sqlite-loopback-and-watchdog: 修复 IM Server Windows `:memory:` 路径/Usage SQLite 句柄关闭、回环 IPv6 Origin/CSP、项目级 Work 实时推送与 Watchdog 审批卡清理

Platform-Parity-Exempt: Backend-only IM server Windows NTFS/SQLite shutdown hygiene, loopback Origin/CSP parity, project-scope Work WS authorization bugfix, and watchdog permission cleanup; no client schema changes.

## Relations

- Related: `refactor-1025`, `feat-1010`

## 原始报告

> 1. `IM-2` (`Windows Bug`, High): `:memory:` `dbPath` constructs illegal Windows NTFS colon paths (`:memory:.work-sync`, `:memory:.usage.sqlite`) and leaks CWD directories (`work-sync.ts:79, 92-93`, `server.ts:256-263, 335, 532`, `usage-store.ts:18`).
> 2. `IM-3` (`Windows Bug`, High): Unawaited `Usage.close()` worker termination leaks open SQLite handles on Windows shutdown/restart (`usage.ts:59`, `server.ts:344`, `usage-worker.ts:20, 115-148`, `usage-team.ts:40, 59`).
> 3. `IM-4` (`Windows Bug`, Medium): Windows Solo/local loopback IPv4/IPv6 (`127.0.0.1` vs `localhost` vs `[::1]`) mismatch in default `publicUrl`, CORS, and CSP (`main.ts:107-126`, `server.ts:125-142, 355-362`).
> 4. `IM-5` (`UX Bug`, High): Project-scoped Global Agent live Work WebSocket updates (`agent.work.updated`) are silently dropped for all project teammates (`gateway.ts:390-402`).
> 5. `IM-6` (`UX Bug`, High): Relay watchdog leaves stale `pending`/`submitted` permission cards on timed-out messages, and `node.register` full-table-scans and replays dead permissions forever (`server.ts:810-832`, `gateway.ts:1722-1748`).
> 6. `IM-8` (`UX Bug`, Low): Static asset handlers call `createReadStream(file)` without checking `statSync(file).isFile()` (`server.ts:704-731`).
> 7. `IM-12a` (`Perf`, Medium): Unbatched N+1 `attachHumanAvatars` SQLite queries inside `Gateway.replay()` loop (`gateway.ts:506-524`).

## 现象 / 复现

1. **Windows 内存数据库启动崩溃与文件句柄残留（`IM-2`、`IM-3`）**：
   - 使用 `dbPath: ':memory:'` 启动 `createServer` 时，`work-sync.ts` 直接调用 `mkdirSync(':memory:.work-sync')`，`server.ts` 向 `Usage` 传入 `':memory:.usage.sqlite'`；在 Windows NTFS 上含冒号 `:` 的目录/文件名会被当作非法 Alternate Data Stream 立即抛出 `EINVAL` / `SQLITE_CANTOPEN`。
   - 调用 `await app.close()` 时，`Usage.close()` 仅执行 `void this.worker?.terminate()` 且未在 Worker 内先关闭 `UsageStore.db`，Windows 上关闭后立即移动/删除/重开 `<dbPath>.usage.sqlite` 易遭遇 `EBUSY` / `EPERM`；`TeamUsage` 只读打开主库时也未配置 `timeout`（默认 0ms），遇到主线程 WAL checkpoint 易直接触发 `SQLITE_BUSY`。
2. **本地回环 IPv4/IPv6（`127.0.0.1` / `localhost` / `[::1]`）不一致（`IM-4`）**：
   - `main.ts` 默认监听 `127.0.0.1`，但默认 `publicUrl` 却硬编码为 `http://localhost:${port}`（Windows 下 `localhost` 优先解析 `::1`，当 WSL2 或其他本地进程监听 `[::1]:port` 时跳转错位或产生回退延迟）。
   - 尽管 Solo 模式显式允许 `--host ::1`，但 `allowedBrowserOrigins` 与 CSP `connect-src` 仅互认 `localhost <-> 127.0.0.1`，遗漏 `http://[::1]:port` 与 `ws://[::1]:port`，导致 IPv6 回环访问时报 `403` / WS `1008` / CSP 拦截。
3. **项目范围（`collaboration_scope = 'project'`）Global Agent 的实时 Work 状态对同项目成员冻结（`IM-5`）**：
   - 与 `project` 范围 Global Agent 同处活跃私密群的同事虽然能打开其 Work 页面且 `Work.notifyUpdated()` 已用 `canViewAgentWork` 选出该同事，但 `Gateway.broadcast()` 二次过滤时硬编码了 `(workProfile.collaboration_scope ?? 'team') !== 'team'`，导致非 owner 同事收不到 `agent.work.updated` 实时帧，Work 时间线与工具进度停滞直至手动刷新。
4. **Watchdog 超时未失效审批卡且节点重连重放已失败消息的审批（`IM-6`）**：
   - 运行中的回复在等待审批或刚提交审批后若节点失联超过 120s，relay watchdog 将消息置为 `delivery_status = 'failed'` 时未同步把 `permission_request_json` 中 `pending`/`submitted` 条目置为 `invalidated` 并清空 `awaiting_permission_at`；随后每次 `node.register` 都会全表扫描 `messages` 并向节点重放历史失败消息的 `permission_response`。
5. **带点号目录静态资源 500 与 WS 重连回放 N+1 头像查询（`IM-8`、`IM-12a`）**：
   - 访问静态目录下名称含扩展名点号的子目录（如 `/folder.with.dot`）时，`existsSync(file) && extname(file)` 为真并将目录传给 `createReadStream(file)` 触发 `EISDIR`；
   - `Gateway.replay()` 在最多 2000 条事件的循环内逐条调用 `attachHumanAvatars`，每次重连触发多达上千次重复的 `SELECT id, avatar_version FROM users` 同步查询。

## 根因

1. **原始设计意图与缺陷成因**：
   - `server.ts` 仅对 `uploadDir` 与 `resolveSecret` 特判了 `dbPath === ":memory:"`，后续新增 `work-sync.ts`（`refactor-1025`）与 `Usage` 统计子系统时直接用字符串拼接 `${dbPath}.work-sync` / `${dbPath}.usage.sqlite`，未考虑 Windows NTFS 对 `:` 的路径语法限制；`Usage.close()` 设计为非阻塞释放，却忽略了 `Worker.terminate()` 返回异步 Promise 且 Windows 文件锁要求 SQLite 连接在线程退出前显式关闭。
   - 本地回环安全模型（`classifyOriginSecurity`）本意是将同一端口的本地回环（`localhost`、`127.0.0.1`、`[::1]`）视为等价 `loopback_http`，但 `server.ts` 的 `allowedBrowserOrigins` / `connectHosts` 只枚举了前两者，`main.ts` 也未按实际字面量回环 `listenHost` 生成默认 `publicUrl`。
   - Global Agent 引入 `project` 协作范围后，`identity.ts` 统一封装了 `canViewAgentWork(db, viewer, profile)` 并被 HTTP 路由与 `Work.notifyUpdated()` 调用，但 `Gateway.broadcast()` 保留了早期仅支持 `team` / `owner_only` 时的手写分支。
   - `server.ts` 的 relay watchdog 早于聊天内嵌审批卡与 Worker 审批卡引入，超时收口时未像 `agent-lifecycle.ts` / `collaboration.ts` 那样将 `pending`/`submitted` 审批卡迁移到终态 `invalidated`，且 `gateway.ts` 的 `node.register` 恢复查询未限定活跃运行消息（`delivery_status='running'`）与活跃 `worker_permission_cards`（`pending_until IS NOT NULL`）。
2. **修复必须保住的不变量**：
   - 正式文件库（`dbPath !== ':memory:'`）的 `${dbPath}.work-sync` 与 `${dbPath}.usage.sqlite` 落盘位置保持完全不变；`:memory:` 模式下临时 `work-sync` 目录随 `app.close()` 自动清理；
   - `Usage` 关闭必须幂等，统计模块异常仍绝不阻塞主业务请求；客户端（Web / iOS）统计同意与上报接口协议完全不变；
   - 非 `loopback_http`（如公网 `https://` 或受控局域网 `private_http`）绝不自动混入回环别名；
   - `WorkerPermissionCards` 消息的 `messages.delivery_status` 为 `'completed'`、靠 `worker_permission_cards.pending_until IS NOT NULL` 标识活跃期，`node.register` 过滤死消息时必须同时保留活跃 `worker_permission_cards` 的重放能力。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `core`（`@pr-reviewer-core`） | 1. `:memory:` 模式下是否彻底消除 `:memory:.work-sync` / `:memory:.usage.sqlite` 非法路径且文件库路径语义不变？<br>2. `await app.close()` 返回时 `Usage` Worker 与 SQLite 连接是否已确定关闭且 `TeamUsage` 只读连接具备 `timeout: 5000`？<br>3. 回环 `[::1]` / `127.0.0.1` / `localhost` Origin 与 CSP、`canViewAgentWork` 项目级广播、watchdog 审批失效与 `node.register` 活跃过滤（含 `worker_permission_cards`）、目录 `isFile()` 防护及 `Gateway.replay()` 批量头像查询是否正确且无回归？ | `change-code-review` | 独立审查 diff，复核新增 `apps/im-server/tests/windows-sqlite-loopback-and-watchdog.test.ts` 及既有 `usage-*.test.ts`、`work-sync.test.ts`、`watchdog.test.ts`、`solo-access-policy.test.ts`、`windows-static-and-error-logging.test.ts` 实跑结果与 `typecheck`。 |

**关键旅程录屏**: 不录：纯 IM Server 后端存储生命周期、回环安全头、WS 广播过滤与 Watchdog 状态收口修复，无前端或客户端界面变更。

## 修复

- `apps/im-server/src/work-sync.ts`、`apps/im-server/src/server.ts`、`apps/im-server/src/usage-store.ts`、`apps/im-server/src/usage-team.ts`（`IM-2`）：
  - `:memory:` 模式下为 `work-sync` 分配独立临时目录并在 `onClose` 钩子自动清理，`registerWorkRedactions` 通过与 `db` 关联的目录映射安全定位；
  - `:memory:` 模式下向 `Usage` 传递 `':memory:'`（且不传文件 `source`），`UsageStore` 对 `':memory:'` 跳过 `mkdirSync` 直接打开内存库，`TeamUsage` 在无文件 `source` 时安全短路并在只读打开文件库时启用 `{ readOnly: true, timeout: 5000 }`。
- `apps/im-server/src/usage.ts`、`apps/im-server/src/usage-worker.ts`、`apps/im-server/src/server.ts`（`IM-3`）：
  - `usage-worker.ts` 新增 `'close'` 操作以清理定时器、中止飞行请求并调用 `store.close()`；`Usage.close()` 改为幂等 `Promise<void>`，先通知 Worker 关闭 SQLite 连接再 `await worker.terminate()`，`server.ts` `onClose` 钩子显式 `await ctx.usage?.close()`。
- `apps/im-server/src/main.ts`、`apps/im-server/src/server.ts`（`IM-4`、`IM-8`）：
  - 新增 `defaultLoopbackPublicUrl(listenHost, port)` 按字面量回环地址（`127.0.0.1` / `::1`）推导默认 `publicUrl`；在 `loopback_http` 下将 `localhost`、`127.0.0.1`、`[::1]` 同端口 HTTP/WS Origin 纳入 `allowedBrowserOrigins` 与 CSP `connectHosts`；
  - 静态资源回退使用 `isRegularFile(file)`（`statSync(file).isFile()`）替代 `existsSync(file)`，避免带点目录触发 `EISDIR`。
- `apps/im-server/src/gateway.ts`、`apps/im-server/src/server.ts`（`IM-5`、`IM-6`、`IM-12a`）：
  - `Gateway.broadcast()` 对 `agent.work.updated` 在循环外按单次批量 SQL 预取 `workProjectViewerIds`（共享活跃原生私密群成员），既恢复 `project` 范围同项目成员的实时 Work 更新，又严格保持广播阶段 `O(1)` SQLite 查询次数不随在线接收人数增长；
  - Relay watchdog 超时更新消息为 `failed` 时同步将 `permission_request_json` 中 `pending`/`submitted` 条目置为 `invalidated`（`reason: 'relay_watchdog_timeout'`）并清空 `awaiting_permission_at`；`Gateway.replaySubmittedPermissions()`（供 `node.register` 调用）通过 `UNION` 仅查询 `delivery_status='running'` 消息及 `worker_permission_cards.pending_until IS NOT NULL` 的活跃审批卡；
  - `Gateway.replay()` 将 `attachHumanAvatars(db, replayData)` 移出事件循环进行单次批量投影。
- `apps/im-server/tests/windows-sqlite-and-loopback.test.ts`、`apps/im-server/tests/project-work-ws-and-watchdog-permissions.test.ts`、`apps/im-server/tests/selfhost-bootstrap.test.ts`：
  - 按行为拆分为两个 `<300` 行的专项回归测试文件，并同步更新 `selfhost-bootstrap.test.ts` 的同端口三元组回环（`localhost` / `127.0.0.1` / `[::1]`）断言。

## 验证

- 修复前先运行新增回归测试复现全部 4 组缺陷（`:memory:.work-sync` 落入当前目录、`Usage` Worker 关闭未等待、`[::1]` Origin/CSP 与带点目录 500、`project` 同事收不到 `agent.work.updated` 且 `replay()` 触发 15 次头像查询、watchdog 未失效审批卡且重连重放死消息）。
- 修复后通过：
  - `pnpm exec vitest run apps/im-server/tests/windows-sqlite-and-loopback.test.ts apps/im-server/tests/project-work-ws-and-watchdog-permissions.test.ts apps/im-server/tests/notification-parity.test.ts apps/im-server/tests/selfhost-bootstrap.test.ts`
  - 全量 `apps/im-server` Vitest 套件（`pnpm exec vitest run apps/im-server/tests`）
  - `NANO_TEST_BASE_REF=origin/develop pytest -q tests/contract/test_test_naming_and_size_contract.py`
  - `pnpm --filter @nano/im-server typecheck`

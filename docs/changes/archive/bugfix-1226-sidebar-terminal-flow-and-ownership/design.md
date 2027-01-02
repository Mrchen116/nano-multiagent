# bugfix-1226-sidebar-terminal-flow-and-ownership — 技术设计

## 整体思路

围绕 **R2-P05（高输出混合流控与显式截断提示，采纳决策 D3）** 与 **R2-P06（后端单飞锁 + 代次复验 + 前端所有权回收）** 分四层闭合根因：

1. **契约层（`packages/product-contracts/` + `generated_desktop_http.rs`）**：
   - 在 `packages/product-contracts/src/desktop-http.ts` 为 `POST /desktop/v1/sidebar/terminal/create` 请求体新增可选 `force_new?: boolean`，为响应 `sidebarTerminalCreateReply` 新增可选 `reattached: z.boolean().optional()`。
   - 按 Desktop Shell 协议演进规则将 `packages/product-contracts/src/desktop-shell-protocol.json` 与 `node-update.ts` 协议版本递增（macOS `11 -> 12`、Windows `12 -> 13`），运行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 同步生成 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`，并更新 `apps/desktop/src/updater/tests.rs` 与 `tests/unit/test_desktop_packaging.py` 对应断言。

2. **后端流控与代次所有权（`apps/desktop/src/sidebar_terminal_buffer.rs`, `sidebar_terminal.rs`, `host_server/sidebar_terminal.rs`）**：
   - **流控（R2-P05）**：
     - 在 `sidebar_terminal_buffer.rs` 引入 `TerminalFlowControl`（`AtomicBool` 快路径 + `Mutex<FlowControlState>` + `Condvar`）与 RAII `TerminalSubscriberGuard`。WS 建立订阅时获取 `TerminalSubscriberGuard`，收到 `"pause"` / `"resume"` 幂等更新 `paused_subscribers`；连接关闭/异常/失权退出时 `Drop` 必然递减 `active_subscribers` 与 `paused_subscribers` 并 `notify_all()`。
     - PTY reader 线程每次 `reader.read(&mut buf)` 前调用 `flow_reader.wait_while_paused(PTY_PAUSE_WAIT_TIMEOUT)`（单次最长 500 ms 有界等待）；当无活跃订阅、恢复或会话终止/退出（`mark_closed()`）时立即唤醒，杜绝后台子进程死锁。
     - `ReplayBuffer` 跟踪 `dropped_bytes`，WS 收到 `RecvError::Lagged(skipped)` 时下发 `{ type: "resync", data, skipped }`。
   - **代次所有权（R2-P06）**：
     - `SidebarTerminalManager` 新增单调 `teardown_generation: AtomicU64`（在 `teardown_conversation`、`teardown_storage_key`、`teardown_all_async`、`teardown_all_sync` 持 `sessions` 锁内递增）以及基于 `Weak<tokio::sync::Mutex<()>>` 的 per-tab 单飞锁 `tab_locks`（空闲自动回收无内存泄漏）。
     - `handle_sidebar_terminal_create` 在入口捕获 `(epoch, storage_key, user_id)` 与 `expected_teardown_gen`，持 per-tab 异步锁串行执行：
       - `!force_new` 时锁内复用运行中会话并返回 `reattached: true`，否则在 `resolve_terminal_cwd().await` 后二次核验上下文并通过 `create_session_checked` 在持 `sessions` 锁入表前再次原子核验，失效即终止新进程并返回 `409 desktop_session_changed`。
       - `force_new: true` 时在锁内先调用 `close_sessions_for_tab` 原子关闭旧会话，再新建会话返回 `reattached: false`。

3. **前端流层、运行时与视图（`desktop-api.ts`, `desktop-terminal-stream.ts`, `sidebar-terminal-runtime.ts`, `sidebar-terminal-view.tsx`）**：
   - **`DesktopTerminalStream`**：`try/catch` 仅包裹 `JSON.parse(event.data)`；`onResync(data, skipped)` 透传 `skipped`；提供幂等 `pause()` / `resume()` 控制方法并支持连接建立期排队与断连重置。
   - **`sidebar-terminal-runtime.ts`**：
     - 维护分片写入（`64 KiB` 单片，避免切裂 UTF-16 代理对）、高/低水位背压（`2 MiB` / `512 KiB`）与有界前端暂存上限（`8 MiB`）；极端队列溢出或 `terminal.write` 抛错时递增 `meta.truncatedCount` 并在流内合并写入单行暗色 ANSI 分隔提示（`\r\n\x1b[2m── Output omitted due to high throughput ──\x1b[0m\r\n`）而不静默丢弃。
     - `onResync(data, skipped)` 重置写入代次与缓冲、清屏并在 `skipped > 0` 时在重放 `data` 前写入暗色 ANSI 分隔行（`\x1b[2m── Earlier output omitted due to high throughput ──\x1b[0m\r\n`，`data` 为空时不附多余空行）、累加 `truncatedCount` 并自动恢复流控水位。
     - `connectSession` 按单调 `attemptSeq` 判定过时响应，仅在 `!adoptedByCurrent && (!created.reattached || !current)` 时回收后端会话；新增 `entry.restart()` 与 `restartPooledTerminal(tabId)` 以 `force_new: true` 原子重建。
   - **`SidebarTerminalView`**：`handleRestart` 优先调用原子 `restart()` / `restartPooledTerminal()` 并加装 `mountedRef` + `activeTabIdRef` 守卫；不增加顶部截断横幅，保持终端视口高度完整。

4. **规格增量（delta-spec）**：
   - 更新 `docs/specs/im/desktop-client.md` 中 `#### Scenario: 终端运行内保活、活跃子进程防误关、进程退出留存与优雅回收`，补充高速输出流控/显式截断提示与同标签单飞建连/原子重启/代次防复活要求。

## 五端对齐矩阵

| 端 | 处置状态 | 说明 |
|---|---|---|
| `Web` | `platform-exempt` | 本机 PTY 侧边栏终端仅在 Desktop 宿主内挂载运行，纯浏览器 Web 端无本机终端能力（本次修改的 `src/IM/frontend/src/desktop/desktop-terminal-stream.ts` 与 `sidebar-terminal-*` 均为 Desktop 专属侧栏终端模块） |
| `Desktop (macOS)` | `native-sync` | 同步更新 Rust Desktop 宿主终端管理与 WS 流控（`apps/desktop/src/sidebar_terminal*.rs`、`host_server/sidebar_terminal.rs`、`generated_desktop_http.rs`）及侧栏终端前端运行时/视图 |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共享同一套 Rust Desktop 宿主终端流控/单飞/代次逻辑（覆盖 Win32 ConPTY 读写线程）与侧栏终端前端实现，并在 Windows 真机环境通过 Rust 与 Vitest 回归 |
| `iOS` | `platform-exempt` | iOS 客户端不提供本机交互式 PTY 侧边栏终端，不消费 `sidebarTerminal*` 宿主接口 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 侧边栏本机终端由 Desktop 宿主直接托管，不涉及 `apps/node` 节点进程与协议改动 |

## 风险与回退

- **风险 1**：`wait_while_paused` 若缺少有界超时或断连唤醒，可能拖慢后台子进程。通过 `TerminalSubscriberGuard` 的 RAII `Drop`、`mark_closed()` 及 500 ms 单片超时彻底消除死锁风险。
- **风险 2**：`desktop-http.ts` 新增可选字段触发 `desktop-shell-protocol` 指纹变更。已同步递增双端 `shell_protocol` 并校验 `check:client-contracts` 与打包单测一致。
- **回退**：改动完全聚焦 Desktop 侧栏终端链路与对应可选字段，可整单元回退。

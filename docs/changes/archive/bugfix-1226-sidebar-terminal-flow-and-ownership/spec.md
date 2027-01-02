# bugfix-1226-sidebar-terminal-flow-and-ownership — 规格说明

## 问题背景

Desktop 侧边栏本机交互式终端存在两类高风险稳定性与生命周期缺陷（审计项 **R2-P05** 与 **R2-P06**）：

1. **R2-P05（高输出终端静默丢日志与缺乏流控背压）**：
   - 前端 `DesktopTerminalStream` 在 `ws.onmessage` 中用同一层 `try/catch` 同时包裹 `JSON.parse` 与业务回调 `onOutput`/`onResync`，导致 `@xterm/xterm` 6 在解析缓冲超 50 MiB 抛出 `"write data discarded..."` 时被静默吞掉；且服务端 `resync` 帧的 `skipped` 字段未透传，前端 `onResync` 仅静默清屏重放。
   - 后端 PTY reader 线程无背压地死循环读取 4 KiB 写入 512 帧 `broadcast::channel`，当客户端慢消费时反复触发 `RecvError::Lagged(skipped)` 并回退到 256 KiB 环形重放缓冲。
2. **R2-P06（终端初始化、重启与工作区切换的代次所有权竞态）**：
   - 前端迟到的 `create` 响应可能误杀正在被后续请求复用的共享终端会话；`isReconnect` 并发新建时可能泄漏旧会话；初始化尚未完成时点击 Restart 会静默复用到旧 shell；`handleRestart` 缺少组件卸载与 `tabId` 变更守卫。
   - 后端 `handle_sidebar_terminal_create` 在 `resolve_terminal_cwd().await` 耗时期间未二次核验 `context_epoch`、归属与 teardown 代次，切服/登出/失权后迟到请求会复活孤儿 PTY；且 `attach_running_session_for_tab` 与 `create_session` 之间存在 TOCTOU 竞态，并发创建可能双 spawn 孤儿 PTY。

## 产品决策（既定决策 D3）

- **D3（混合背压 + 终端流内暗色分隔提示）**：在前后端引入基于 xterm 写入完成回调的高/低水位背压（`pause` / `resume` 上行控制帧 + 后端 RAII 订阅者计数），同时保留服务端 256 KiB 追赶重同步能力；仅当真正发生流滞后 `skipped > 0` 或极端前端队列溢出丢弃时，在终端正文流内写入一行暗色 ANSI 系统分隔提示（不渲染顶部横幅、不占终端高度、无需手动关闭），绝不静默丢弃日志或卡死后台子进程。

## 用户可观察行为要求

### 1. 高速输出流控与非静默截断（R2-P05）
- 前端仅对 `JSON.parse` 捕获畸形帧错误，绝不静默吞掉 `onOutput` / `onResync` 业务异常。
- 前端以安全分片大小写入 xterm 并跟踪待解析字符水位；超过高水位时向宿主发送 `{ type: "pause" }`，消费回落至低水位时发送 `{ type: "resume" }`。
- 宿主 PTY reader 仅在存在活跃 WS 订阅且至少一个订阅处于暂停状态时做有界短暂等待；一旦收到 `resume`、订阅者断开或会话关闭立即唤醒恢复，绝不卡死无订阅的后台子进程。
- 若仍触发服务端 `RecvError::Lagged(skipped)`（`skipped > 0`）或极端前端缓冲队列溢出，前端透传 `skipped` 并在终端正文流内写入一行暗色 ANSI 系统分隔提示（连续溢出合并为单行），不额外占用终端顶部横幅空间。

### 2. 终端创建、重启与切换工作区的代次所有权（R2-P06）
- 宿主按 `(storage_key, user_id, conversation_id, tab_id)` 对创建、复用与重启操作单飞串行化，并在响应中返回 `reattached?: boolean` 区分复用与新建；支持可选请求字段 `force_new?: boolean` 用于重启时原子替换旧会话。
- 宿主维护单调 `teardown_generation`，在 `resolve_terminal_cwd().await` 之后及会话表入表前原子复验 `context_epoch`、归属与 `teardown_generation`，上下文变更时返回 `409 desktop_session_changed`，绝不复活孤儿 PTY。
- 前端仅在迟到/过时响应确实新建了独立后端会话（`!created.reattached`）或标签已销毁时才回收该会话，绝不误杀共享会话也不泄漏新建会话；重启入口通过 `force_new: true` 原子重建并具备卸载与 `tabId` 变更守卫。

## 验收标准

1. Rust 单测与宿主集成测试覆盖 `pause`/`resume`/断连 RAII 释放、`Lagged` 下发非零 `skipped` `resync`、并发同标签创建单飞只 spawn 1 个会话、`force_new: true` 原子替换、以及 `teardown`/epoch 变更后拒绝复活返回 `409`。
2. 前端 Vitest 覆盖 `DesktopTerminalStream` 不吞回调异常/透传 `skipped`/幂等 `pause`/`resume`、xterm 水位流控与终端流内暗色省略分隔行（且界面无顶部截断横幅）、迟到 `reattached` 与新建会话回收语义以及 `handleRestart` 卸载守卫。
3. 契约生成、类型检查、打包测试与文档/五端对齐门禁全部通过。

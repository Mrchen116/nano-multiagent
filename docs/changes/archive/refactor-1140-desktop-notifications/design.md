# refactor-1140 桌面通知技术方案

## Changelog

## 现状分析
host_server 与 tray 等通过 notifications 访问桥接和会话类型。WebSocket 所属文件受 transport-owners.ts 检查，原生点击仍交已有 host_server 路由。

## 架构总览
保留 notifications.rs 驱动生命周期、同步和事件循环。抽出 UI 桥、会话与投递、未读状态、分类与路由、凭据和入群读取等内聚子模块。按需具名导出原有入口，内部最宽 pub(super)，保留 macos_notify 原有 crate 可见路径。无新框架或外部依赖。

## 关键决策与接口数据流
spawn_notification_daemon → run_single_session_stream → sync_conversations_and_cursor 及帧处理仍在根文件。重试、游标和去重沿用原状态及更新顺序。读取沿用 desktop_http 与会话刷新，事件按原顺序更新角标和分类。共享投递检查当前身份并生成链接，平台模块分别执行 macOS 委托与 Windows Toast 注册、唤起和清理。保留隔离路径保护和测试可见的 XML、扫描逻辑。测试按读取、分类和未读、重连、平台拆分，保留断言和条件。

## 五端对齐矩阵
| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 未改浏览器或共享接口 |
| Desktop (macOS) | native-sync | Rust 通知测试及原生委托接线 |
| Desktop (Windows) | native-sync | 共享测试、Toast 路径与 Windows CI |
| iOS | platform-exempt | 不改 Swift 或协议 |
| Node (macOS / Windows / Linux) | platform-exempt | 不改节点职责 |

## 本次审查安排
| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 通知 | 双端作用域、事件顺序、测试及入口是否保真 | 实施后 change-code-review | 基线与分支 diff、隔离测试日志、源码契约与大小检查 |
纯文件拆分，未改变界面、旅程或交付载体，无需原型或录屏。

## 契约层增量 (delta-spec)
no spec delta，desktop-client 的提醒、点击、隔离及未读保证不变。

## 风险与回退
重点核对 cfg、资源相对路径、测试发现和跨模块引用。可整体回退，无部署迁移。

## Runbook for Reviewer
对照 a9c3dffe0 的函数与测试清单，核查 macOS 委托、Windows AUMID 和图标、身份检查及流恢复，复核 cargo test --lib notifications:: 与源码检查原始结果，Windows 编译由 PR CI 覆盖。

## Milestones
| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1-notifications | 无 | A | apps/desktop/src/notifications.rs 及同名子目录 | [reviewer] 提醒、角标、切换、重连和导航保持原语义。[worker] 逐函数对照、原测试与合同检查、各文件不超过 800 行。 |

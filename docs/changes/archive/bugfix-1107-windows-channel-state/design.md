# bugfix-1107 微信状态与测试资源生命周期

## Changelog

## 现状分析

- 涉及范围为 packages/channels/src/wechat 的 SQLite 创建和探测，以及 incident 列出的三个测试文件。
- 既有约束为 Channels 不依赖 Node 应用，状态根是 apps/node/src/main.ts 分配的专用 wechat-state 子目录，不能调整共享配置父目录。只用本地 iLink 替身，保持 CI 断言和预算。
- 可复用能力包括现有 stop、close、purge。Node 的 ensurePrivateDirectory 位于上层，两个宿主 helper 的 managed 操作仅处理目录，不能清除已有文件显式授权。沿用其 .NET ACL 原语和当前用户 SID 规则，在 Channels 内一次调用系统 Windows PowerShell，避免反向依赖和修改宿主协议。
- 相关历史为微信引用缓存设计的 0700/0600 与 bugfix-931 的托管连接保护。后者不能覆盖显式配置目录内所有旧文件。

## 架构总览与关键决策

在 WeChatConnection.start 打开库前准备权限。Windows 用固定系统路径、非交互、无 profile 的 execFile，路径通过环境变量传入，脚本出错即失败。为专用状态根建立受保护、仅当前 SID FullControl 且向子文件/目录继承的 DACL，已有本通道 sqlite3、-wal、-shm 及恢复日志若存在则消除旧显式授权，仅允许同 SID。检查并确保目录和既有文件所有者为当前用户 SID，设置或核验失败则拒绝使用，拒绝操作链接。新文件从受限目录继承，权限准备失败不打开 SQLite、不启动轮询。POSIX 目录 0700，提前以 0600 非截断创建并确保旧库 0600，保留 SQLite 按主库权限创建辅助文件。撤销探测用只读打开，避免创建未防护的空库。不改变 token、重绑与消息语义。

## 接口与数据流

不改公开签名。独立断言在轮询中观察真实文件，Windows 读取含继承的全部规则与当前用户 SID，比对对象所有者、授权及读写能力，POSIX 精确比对 mode。旧授权可由测试在两次启动间主动放宽并先证实反例。在有效可写临时目录单独令权限准备函数拒绝，验证 start 失败、未建库且回环端无轮询。撤销探测在缺库时不得创建空库。保留失效和清理断言，必要时按服务端实际请求事件等待，避免裸 sleep 错判。测试持有者用 finally 或 afterEach 保证调度器 stop，等待 Agent stop 再关闭所有已创建的 Store 后 rm，异常可见。

## 五端对齐矩阵

| 平台 | 处置方式 | 依据 | 验证投影 |
|---|---|---|---|
| Web | platform-exempt | 无浏览器行为变化 | 无 Web 改动 |
| Desktop (macOS) | shared | 复用节点通道 | POSIX 测试 |
| Desktop (Windows) | shared | 复用节点通道 | NTFS 实测 |
| iOS | platform-exempt | 不存节点状态 | 无 Swift 改动 |
| Node (macOS / Windows / Linux) | shared | 通道统一入口 | 三文件与平台权限 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 存储与回收 | 能否拒绝宽授权，是否停机再回收且保留行为 | change-code-review 实施后 | 核对受审 diff、真实文件权限、反例与三文件全量原始日志 |

无界面、模型信息、用户跨进程旅程或安装包改变，不录屏。PowerShell 是本地文件权限操作，需实测系统权限。

## 契约层增量 (delta-spec)

no spec delta。docs/specs/gateway/external-channels.md 已要求保护本地绑定状态、停止轮询并清除缓存。其余是测试生命周期。无随包 Skill、工具、协议和评测宿主变化。

## 风险与回退

Windows PowerShell 缺失或不允许修改权限时该通道启动失败，不能回退到宽授权。仅操作专用目录及当前通道文件。可回退本单代码，保留既有收紧权限。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。Node 24.22.1、pnpm 11.7.0，构建后运行 pnpm test --maxWorkers=1 packages/channels/tests/wechat.test.ts packages/cli-runtime/tests/cli-main-contracts.test.ts packages/personal-assistant/tests/credential-wakeup.test.ts。本地用临时目录与回环 HTTP，Windows 2025 用分支临时 workflow 和 #882 helper 准备命令，核对受审 SHA 与原始日志，交付移除 workflow。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-state | 权限及回收 | 无 | 单组 | 微信状态及三个测试 | [reviewer] 当前 SID 独占与 POSIX 0600，保留单轮询、清除及调度、唤醒结果和真实回收。[worker] Windows 和 POSIX 三文件全跑、宽权限反例、失败不轮询、构建与适用契约门禁。 |

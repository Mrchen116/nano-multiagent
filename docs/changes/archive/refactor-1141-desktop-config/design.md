# refactor-1141 桌面配置拆分

对齐 motivation.md v1

## Changelog

## 现状分析

### 涉及范围
config.rs 同时解析 CLI 与 IM 输入、决定路径、迁移工作区、写入状态并操作系统锁和对话框。lib.rs 的停止夹具收到 token 即回包，不能保证下次读取发生在发布之后。
### 既有约束
保持 config 路径、可见性、serde 属性、平台条件及重试期限。只改指定测试函数，单个配置源文件不超 800 行。
### 可复用能力
沿用 file_io 的 rename_with_retry、既有临时目录、真实 TCP、锁和 IPC 黄金向量。无需另建存储层。
### 相关历史
refactor-1114-desktop-host 已划分宿主职责，保留调用方。bugfix-819-desktop-windows-host-resilience 涉及 Windows 文件操作，保留错误处理。

## 架构总览

config 保留 CLI、共享编码与运行状态数据结构，按名导出私有子模块的原入口。origin 负责安全分类、深链和通知解析。workspace 持有工作区键、迁移与配置模型。paths 使用工作区键与来源规则生成目录和 IPC 地址。defaults 依赖 paths 与 origin 选择预设。storage 管理私有写入、残留清理与实例锁。diagnostics 负责日志、轮转、尾读和错误对话框。测试按对应职责归位。

## 关键决策

保留共享业务函数和原 cfg 系统调用分支，避免两套平台流程。逐项列出导出以限制可见性。测试用 Tokio 有界等待信号排序，避免以延时推测文件系统进度。

## 接口与数据流

两端 stop 通过 acquire_instance_or_forward 尝试 InstanceLock，忙时 forward_to_running_instance 重读状态。夹具记录每个请求，收到 stale 后在处理器等待发布信号，测试端核对 stale，write_private_json 临时写入并替换成功才放行 403。随后必须收到 live 并返回成功。保留静默窗口、锁持有及释放断言。单请求超时 1s，慢发布只在验证副本插入 250ms，保留原生产期限。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无页面或协议改动，检查差异范围 |
| Desktop (macOS) | native-sync | Rust 配置、IPC、真实锁和停止测试 |
| Desktop (Windows) | native-sync | 同源测试与 Windows CI，核对管道与独占打开 |
| iOS | platform-exempt | 无 Swift 或接口变化，检查差异范围 |
| Node (macOS / Windows / Linux) | platform-exempt | IPC 保持共享黄金向量 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 配置与停止 | 原行为、可见性及双端系统分支是否保留，测试能否发现错误重读和提前退出 | change-code-review 实施后 | 比对基线定义、测试清单、真实文件锁与回环 HTTP 测试原始日志、慢发布对照 |

关键旅程录屏不适用。仅内部代码搬移与测试排序，无界面或产品流程变更。

## 契约层增量 (delta-spec)

IM desktop-client.md 为 no spec delta。连接、工作区、停止和诊断保证均不变。

## 风险与回退

重点检查 cfg 专属引用、默认值和测试资源相对路径。发现漂移回退对应提交。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。前置为本机 Rust 和桌面依赖。复用 cargo test --manifest-path apps/desktop/Cargo.toml 产物与原始日志，按测试名复跑，临时目录和回环监听由测试管理。Windows 原生结果独立核对 CI。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 配置与发布 | 无 | 串行 | config.rs、config/、lib.rs 指定夹具 | [reviewer] 权限、预设与工作区、停止和诊断保持原行为。[worker] 逐项核对导出与定义、双端接线、原测试与慢发布、源文件行数及文档检查。 |

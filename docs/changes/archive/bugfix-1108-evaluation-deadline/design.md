# bugfix-1108 评测准备截止后的收尾

对应 [incident](incident.md) 三个场景。

## Changelog

2026-12-23 M1 根据独立验收的晚快照反例，补全同一准备阶段的交付检查。

## 现状分析

### 涉及范围

packages/dsh-integration/src/evaluation.ts 持有 NanoMemoryCandidate。prepareHistory 登记计时器，launch 启动 RuntimeClient，在评测管道请求 prepare。runtime.ts 写 usage.json，失败时控制器生成 failure.json，随后关闭 PA 与连接。tests/evaluation-runtime.test.ts 使用真实 DSH 与受控 provider，合成模型不访问外网。

### 既有约束

限额含冷启动。沿用公开 DSH 入口、产品装配、既有 RPC 和私有通道。不得更改调用计数、预算、时限、评分、IM 快照、权限及进程组边界。

### 可复用能力

RpcPeer.close 可拒绝未决请求，RuntimeClient.exited 确认实际退出，stop 对每个 run 已去重。需区分终止请求、子进程实际退出、通信关闭。沿用现有进程与持久化证据，不新增协议和服务。

### 相关历史

bugfix-1098 恢复 Windows 管道及一次性接入身份。本次不改变认证、ACL、逻辑时钟和评测 Worker 启动。

## 架构总览

一次 prepare 包含定时、启动、首次调用、挂起、取消、用量恢复与释放。时长使用本进程单调时间，保留墙钟及文件 mtime 只作独立诊断，不把 VM 调时或逻辑时间作为预算。单调计时也必须覆盖真实阻塞和收尾，无扣除、夹断或补偿。

## 关键决策

- 先在真实运行时记录阶段，临时诊断标出定时器触发、强杀、退出、失败审计和停止的相对时间，不输出配置和模型内容。对照旧实现，以定向扰动确定能复现的缺陷。若实际证据指向其他阶段，回到设计复核。
- 主动取消仅针对归本次操作所有的运行时。确认强杀后，自主结清本地在途评测请求，不要求对端另发 EOF。保留实际退出等待，不向已强杀进程再发优雅关闭请求。正常路径沿用原 shutdown 与超时兜底，未启动、无进程和自然退出保留原语义。控制面和运行时的关闭不得互相代替。错误不得伪装为成功。仅在存在反例的路径改实现。
- 全操作在调用方用单调时钟判定。保留原边界与实测日志，严格验证返回时已退出，保留一次调用、证据文件及可读用量。单独验证墙钟前移时计时正确及真实超界仍失败。用量的时间口径与评测逻辑时钟分离，不改变历史时间戳或文件日期。

- 运行时报告 ready 只证明其内部准备完成。封存快照、停止和复制记忆都在同一次准备内。在进入后续封存及交付前核对取消标记和单调时间。即使定时器回调晚于同步工作，也不得交付逾期结果。若最后写入跨越截止，删除本次未交付的 prepared.json，保留正确的非就绪收据与原计数。runner 现有 ready 分支保持不变。以真实快照人为延迟、正常短历史对照和原始挂起反例验证。

## 接口与数据流

真实模型替身挂起 → 准备截止 → 终止所属实例 → 在途请求拒绝、确认退出及资源回收 → 已持久化用量对应的失败回执 → 调用方检查真实耗时和 PID。正常路径不触发取消。无需改变公共接口或 RuntimeClient 其他用户。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 不更改浏览器行为 |
| Desktop (macOS) | platform-exempt | 不更改桌面运行时 |
| Desktop (Windows) | platform-exempt | 只用现有 helper 准备测试，无安装包变化 |
| iOS | platform-exempt | 不更改客户端协议 |
| Node (macOS / Windows / Linux) | shared | macOS 与 Windows 真实进程验证，Linux 由 PR 后端测试覆盖 |

## 本次审查安排

| 问题 | 能力与阶段 | 共享证据 |
|---|---|---|
| 定时、真实退出、失败证据、正常关闭与跨实例隔离 | change-code-review，独立 full 与必要复验 | 反例、两个平台原始日志、代码和运行版本 |

无新增用户旅程、界面、模型可见信息、工具或发布载体，无需录屏。测试沿用真实子进程和本地模型替身。

## 契约层增量 (delta-spec)

no spec delta。保留 evals/memory/README.md 所述预算耗尽返回 incomplete，未改 docs/specs/gateway 的记忆、模型能力或委派语义。无迁移或随包 Skill 改动。

## 风险与回退

最大风险是仅通过换计时器掩盖真实回收延迟，或提前返回。必须复验超时边界和进程退出并保留旧失败。独立回退本单，无数据格式变化。

## Runbook for Reviewer

Node 24.22.1 与冻结 pnpm 依赖，构建 workspace。先跑 evaluation-runtime.test.ts 的挂起模型用例与反例，再跑完整文件，核对日志与 PID。Windows 2025 临时 workflow 仅本分支，编译 #882 的两个 helper，独立临时目录，单 worker 定向，不运行六片。保留每轮完整结果，交付前删临时工作流。复核类型、生成契约、inventory 与归档。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-deadline | 诊断并验证准备截止 | 无 | G1 | Memory 控制器、计时与针对性回归 | [worker] 真实反例与修复对照，Windows 日志，窄测和门禁。[reviewer] 三个场景、退出时序及未改预算，独立复验。 |

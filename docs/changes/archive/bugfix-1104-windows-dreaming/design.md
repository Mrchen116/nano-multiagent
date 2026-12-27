# bugfix-1104 Windows 记忆回归技术方案

对齐 incident.md

## Changelog

## 现状分析

### 涉及范围

packages/dsh-integration/tests 中 dreaming-*、memory-*、long-horizon-memory-rules、proactive-dreaming-feedback、pa-representation-bindings 测试。基线与原始运行见 incident。

### 既有约束

不改共享审批、CLI、DSH 依赖、生产权限和 CI，不跳过平台、不打外网业务、不扩大全局超时。若定位到独立的产品故障，单列协调。

### 可复用能力

复用 RuntimeClient、prepareProfile、原生工具及实际 Git 和 Vitest 定时控制，保留真实运行时的隔离目录。

### 相关历史

bugfix-1081 的一小时上限、强制收尾和重跑均须继续验证。chore-1090 提供 Windows 验证准备命令。

## 架构总览

只校正测试输入和观察点。受控本地模型流经现有 DSH runtime 到原生 shell、正式记忆临时仓，读取请求、回执、Git 和磁盘核对结果。无新产品接口。

## 关键决策

- 分开断言主会话平台工具与维护 bash。用平台适用命令或跨平台 Node 文件操作，Git 仍由维护 Agent 在其 cwd 提交。慢命令须验证确实执行且可正确产生迟写，避免拼错命令也绿。
- 检查实际多轮工具结果并遵守读后写，复验修复次数、终态和真实提交。确定性索引用仓库局部换行设定，显式转换反例仍走真实 autoCRLF 和原始字节。按消息内语义区分系统路径与 Markdown 链接，保留权限与内容检查。
- 用可控时间和真实阶段信号分离 Git 耗时与 watchdog 时序，等迟到执行结束再回收。PA 测试显式挂载本地响应并断言完成，保持审批输入、绑定、shutdown 的检查。按两轮失败和后续定向证据定位，正常场景无依据不改。

## 接口与数据流

对比坏批次与合法批次的工具回执、HEAD、进度及清理结果。超时前等待句柄就绪，触发生产超时与宽限路径后释放迟到事件，复核持久化状态和锁。无模型信息、内置 Skill 或运行协议调整。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无网页变化，检查 diff |
| Desktop (macOS) | platform-exempt | 不动宿主，检查 diff |
| Desktop (Windows) | platform-exempt | 不动安装包与宿主，检查 diff |
| iOS | platform-exempt | 无客户端协议变化，检查 diff |
| Node (macOS / Windows / Linux) | shared | macOS 窄测、windows-2025 定向、Linux PR CI |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 记忆回归 | 原失败是否修复，反例是否仍能失败，断言是否等强 | change-code-review 实施后 | 比对两轮原始日志、受审 diff、本地反例与 Windows 全部指定文件日志 |

无界面、用户旅程或新交付载体，不录屏。

## 契约层增量 (delta-spec)

Gateway 的 docs/specs/gateway/agent-capabilities.md 原生维护工具与单写者、整合批次 Git 提交等约束不变。仅测试，no spec delta。

## 风险与回退

错误命令或未执行导致假绿，检查真实工具结果、反例及提交历史。出现回归回退本单测试改动。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。Node 24、pnpm 11.7、Git，安装锁定依赖并构建 dsh-integration 及其依赖。pnpm test --maxWorkers=1 后附范围内测试文件列表，自动启停隔离进程。Windows 用自有分支临时 workflow 及 #882 helper，移除后交付。对照 Actions 51091637783、51112347408 与定向运行扫描完整分母。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-windows | 跨平台记忆回归 | 无 | A | 上述 DSH tests | [reviewer] 核验两项 Scenario、真实 Git 与超时、授权、关停保持有效。[worker] 复现原失败、验证反例与合法对照，Windows 全指定文件通过，本地窄测和适用门禁通过。 |

# bugfix-1105 恢复验证方案

## Changelog

- 2026-12-23，pre_fix_head `d2e9e3234`。仅对 model-connection-retry 的 model/tool 两例重开 M1。新证据及门槛见 incident 的追加复验。用 Vitest 的独立有界生命周期隔离临时目录、回环服务器与首代冷启动。业务仍从提交至重启、恢复验证限 20 秒；原操作时限不变。清理等待客户端和服务器实际关闭，再释放目录。保留分段时间定位，并以受控慢准备、慢关停对照复核时限。无产品或契约变化，按原 A 组独立复验。
- 2026-12-23，M1 实测后细化。Windows 受管探针沿用 Node 的分发回执，保留 1500 ms 文件期限。Windows 关停时 `keepInbox` 仍保留待消费输入，额外执行一次真实停用并重启，继续验证所有者释放后的持久取消。POSIX 保留原检查。仅 Windows 的三组多次冷启动测试按实测单独给 45 秒总预算，保留业务阶段期限。线程送达在回合完成后核对总次数，原用例总时限不变。

## 现状分析

### 涉及范围
c8498c97b，packages/dsh-integration/tests 下 model-connection-retry、inbox-delivery、supervisor、runtime-profile、context-short-ids、task-thread-affinity、agent-deletion-native、agent-disable-native、cron、storage-recovery，加 apps/node/tests 下 runtime-fs-recovery 与 single-thread-recovery-native，均为 .test.ts。只对有证据的问题修改。
### 既有约束
真实 DSH 公开插件和进程接口，受控回环、本次临时 home。无生产变更、私有导入、通用超时放宽、跳过或重跑掩盖。工作流只在本分支临时取证，结束移除。
### 可复用能力
使用已有 nativeRuntimeHome、RuntimeClient、RuntimeSupervisor、session.lookup/observe 与 HTTP fixture，Windows helper 编译命令沿用 #882，路径与退出符合当前 client.ts 和运行时公开语义。
### 相关历史
#882 六片 51091637783、51112347408 及 51115615257、51116850215 同机对照；#883、#884、#886、#887 已在基线。CLI 和 Inspector 计时专项不动。

## 架构总览

测试驱动真实 runtime → 标记已到达故障点 → 注入连接、进程或文件错误 → 用持久回执、事件与副作用交叉判断。仅测试代码变更；多次事件等待不得混用不同输入的终态。

## 关键决策

- 将断连/暂停恢复与普通残缺流、HTTP 502 的验证做确定性隔离或显式等待取消收口。保留同一客户端的恢复、取消和继续工作验证。精确核对 submit 接收和对应 inputId 终态、请求次数、normal/always 分流、重试序列与延迟。对超时输出最小相位诊断；若真实没有结束不得视为通过。
- 保留 POSIX 暂停/继续。Windows 使用可控阻塞覆盖模型流在途的同等暂停窗口，要求 root 与两层 child 均在途、未早结束和两次 TIMEOUT。平台崩溃校验同时验证触发标记、非正常退出和重开后的原始 ID。区分 POSIX 文件锁与 Windows 内核租约，两端都必须实测冲突、释放与后续 purge。
- 针对原生 shell、PTY 与路径差异，配置可用的真实平台 shell，保留进程树、停止 A 时 B 继续、真实写入与 Git 结果。Windows 按安装目标记录构造受管理 junction，另测不受信内容拒绝。stdin 关闭校验本进程自停诊断；若生产日志丢失，保留失败升级。
- ENOSPC 使用平台规范路径筛选实际 open，独立证明目标命中，未命中、错误重试、重复执行或假恢复均须失败。FS 测试采用产品已有分发/执行阶段区分，确保运行时就绪再注入，断言实际回收及新旧输入。原超时单独检查；无定向证据不扩大等待。

## 接口与数据流

以本机同版本共享 store 安装，仅构建必要 TypeScript，单 worker；临时 Windows 分支工作流用 Node 24.22.1、pnpm 11.7、windows-2025，编译 GatewayHost 与 DesktopGatewayHost 到 lib 和 src，独立运行十二文件。先取原始失败与最小反例，按场景诊断，最后同范围复跑并保存分母。每个真实进程限自有 PID 或专属测试目录；关闭客户端、服务器，移除隔离数据。对非同因产品缺陷不越权修复。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无前端变更 |
| Desktop (macOS) | platform-exempt | 仅测试进程 |
| Desktop (Windows) | platform-exempt | 原生 helper 仅用于测试 |
| iOS | platform-exempt | 无客户端变更 |
| Node (macOS / Windows / Linux) | platform-exempt | 实测 Windows 与本地回归，保留 POSIX 原断言 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A | 三个场景是否真实触发并验证，前后断言是否等强，是否存在产品问题 | change-code-review 与 product-journey-review 实施后 | Windows 原生进程与文件、回环模型、实际 RPC 与重启后的可读回执，Actions 全量原始日志、反例和本地结果，核对未验项 |

无界面改动，验收对象为进程测试，不录屏。

## 契约层增量 (delta-spec)

no spec delta。沿用 gateway/service-lifecycle、gateway/agent-capabilities、gateway/routing-delivery，未改变运行时输入、模型可见信息、随包技能、协议及生产预算。

## 风险与回退

若 Windows 默认工具或控制输入本身失效，保留断言和 active 单元，记录最早失败点交主线程。仅回退本单测试 diff 即可。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。使用 GitHub hosted Windows 原始作业和本机测试日志，核对受审 SHA 与真实 DSH 版本。复验按 pnpm exec vitest run --maxWorkers=1 加上述文件。测试启动与停止由自身 finally 和临时 runner 回收。无私人凭据。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 原生恢复回归 | 无 | A | 上述十二个测试文件 | [reviewer] 原工作恢复、终态准确、存储和生命周期故障均有真实证据；[worker] 保存首轮、反例、定向复验分母及未关闭风险，临时 workflow 移除 |

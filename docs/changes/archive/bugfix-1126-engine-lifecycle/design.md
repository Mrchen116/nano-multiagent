# bugfix-1126 引擎历史清理与休眠
## Changelog

## 现状分析与关键决策
Node 的绑定没有引擎字段，history 前缀只证明轮换。CLI 当前注册表会在切出后丢失目标。DSH 原生清单与退休栅栏严格相等。故分开保存宿主汇总和原生清单，禁止用当前引擎或进程可用性判断历史。

## 接口与数据流
1. 保留 Node 非个人、停用双状态、修订、工作区独占检查。读取目标自有 CLI 账本（含已注销和 Dreaming），从绑定和 Work 排除这些 ID。纯 CLI 无候选时跳过 ordinary。当前 DSH 或有待核实历史时通过 RuntimePartitions 启动 ordinary。
2. 内部删除 RPC 可附带 Node 已证明停用的历史绑定（含 cwd、revision）。integration 用公开持久层核对原生 header 与目标 preset、绑定，冲突失败。无当前配置的目标须有可核实历史或同版本持久退休凭据，禁止凭裸 ID 放行。历史路径仅用于已停用非个人目标，在执行分区确认禁用、无存活目标、无更新版本，再走既有 begin/drain、归属与文件见证检查。当前 DSH 保留原停用要求。无原生依据的 CLI ID 不进入 DSH 清单。
3. Node receipt 持久化原样 DSH plan 或明确无 DSH、宿主汇总，先清 DSH 再清 CLI 与工具，失败不越过 runtimePurged。重启按原生栅栏恢复。旧未清理计划须重核或安全失败。最终通过既有 removeAgent 回收自有 Home，禁止沿子目录链接删除外部内容。
4. 生产懒启动与 provider 脱钩，保留现有 DSH 注册、待恢复配置、在用或启动中进程及后台工作，不在重连改写活跃状态。沿用显式模型操作、任务激活、按空闲回收，删除最后目标不因 provider 跳过。静态状态和升级跳过休眠分区。

## 五端对齐矩阵
| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 管理协议未变 |
| Desktop (macOS) | shared | Node 进程测试 |
| Desktop (Windows) | shared | 共用节点逻辑，实机另验 |
| iOS | platform-exempt | 无客户端状态新增 |
| Node (macOS / Windows / Linux) | shared | 分区与隔离删除测试 |

## 本次审查安排
| 编组 | 能力 | 问题与方法 |
|---|---|---|
| 生命周期 | change-code-review | 独立检查隔离删除、重试与唤醒矩阵，核实真实 RuntimeClient 与分区测试 |
| 删除管理 | product-journey-review | 隔离 Web 1280×800 修前失败、修后同路径短录屏。真实管理入口经 IM、Relay 删除合成停用 CLI 目标，核对终态、自有目录、邻居和外部哨兵。失败重试用隔离故障注入补验 |
后台进程计数无可见界面，不录屏。
## 契约层增量
no spec delta，恢复 gateway/service-lifecycle.md 482–500，无一次性迁移。
## 风险与回退
证据不足拒绝危险删除。回退代码前先完成在途删除，避免旧版本误解清单。
## Runbook for Reviewer
先按上表在隔离栈做管理删除和重试验收，再用临时目录合成 CLI、DSH 邻居及混合历史，复核相反方向切换、冲突、失败重放与外部哨兵。对照有无 provider、重连、模型操作与升级。
## Milestones
| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1-fix | 无 | A | apps/node 与 packages 下 CLI、integration、内部 RPC 及相关测试 | [reviewer] 管理入口删除终态正确，目标隔离且可重试，空分区按需启动 [worker] 合成删除与分区回归、类型检查 |

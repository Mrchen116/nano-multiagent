# 并行加载个人运行时

## 方案
仅在 ordinary 冷启动（dormant 或共享的首次 starting）时，start 对已有非空个人分区、startAgent 对目标个人分区提前调用 startPartition。沿用 starting 单飞。Relay 仍按 ordinary、cli-main 顺序完成前置项，个人初始化等待对应前置 Promise，定向入口仅依赖 ordinary。其他启动、重连、恢复走原路径。预启动结果立即接住，Relay 隔离个人失败，定向入口传播，普通失败等待清理并向调用者抛出。避免重复遍历时重启失败分区。

在节点侧保存仅本次启动的依赖，runtime-hosts 在启动回调入口捕获，记录 pid 后、launching 前等待。等待 ordinary 的完整启动任务（包括 onReady），不可用时拒绝，随后沿用 snapshot、sync、冻结计划、生命周期、initialize 与恢复。失败交给现有 supervisor 的首次 launch 清理，不进 recover；不把等待前置项的 PA 登记为待恢复快照依赖，避免反向等待。既有 snapshot 请求失败仍走 resumeModelDependents。保留 ROLE 初建保护，不在普通恢复中无条件等待自身。无新增调度器或 DSH 修改。

## 合约与验收
no spec delta。gateway/service-lifecycle 的按需启动和停用、personal-agent 的绑定隔离及模型输入均不变。无 UI、安装包、迁移或新用户旅程，无需画面录制。独立代码审查合并并发正确性、性能和回归证据审查，核对真实双子进程日志及节点测试，Windows 整机联验由委派方执行。

| ID | 依赖 | 并行组 | 文件 | 退出标准 |
|---|---|---|---|---|
| M1-overlap | 无 | 单组 | apps/node/src/runtime-{partitions,hosts}.ts 与节点测试 | [worker] 两入口并发单次加载，普通失败回收、重试、ROLE、注销回归与真实进程时序。[reviewer] 重开保留就绪和停用边界，零需求不唤醒。 |

## 配置恢复的顺序约束
M1 仅在 ConfigurationOperations.busy 为假时允许提前启动。已有排队或持久化 pending 操作沿用原路径，允许 ordinary 的 onReady 按原行为先按需启动 PA。覆盖回放 prepare、快照和单次启动。若启动中新增配置请求撞上正在等前置条件的个人分区，prepare/apply 快速报告恢复未完成，避免队列等待自身。只在前置等待期间生效，前置完成即解除，不能改变正常 PA 初始化期间的配置路由。

## 混合节点
代码审查发现 Relay 先到时，若共用含 CLI 的前置任务，定向 PA 会被 CLI 错误阻断。为保留原依赖关系，已有 cli-main 时 Relay 自身按原顺序启动，不将 CLI 等待附加到 PA 上。定向 startAgent 在混合节点仍可重叠，两个到达顺序均须在 CLI 失败时独立成功。无 CLI 的 Relay 直接以普通分区为前置。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无接口或页面变化 |
| Desktop (macOS) | platform-exempt | 无桌面宿主变化 |
| Desktop (Windows) | platform-exempt | 无宿主变化，整机另行联验 |
| iOS | platform-exempt | 无客户端变化 |
| Node (macOS / Windows / Linux) | shared | 共用启动链路，双进程回归 |

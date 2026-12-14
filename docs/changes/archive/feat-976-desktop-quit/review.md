# feat-976 桌面退出审查

## 范围与版本

- effective_through: f3cc76b6f

首轮 executed_base 为 b1495be56，validated_at 为 5ce646d66。修订 c7eed8a7d 后同步 develop，effective_base 为 2a961f0ba，effective_through 为 bde3eb3a0。独立代码审查 Approved。最终受审基线为 620d2f5fb，组合版本为 f3cc76b6f。416b25786 仅补充实测与复审记录。用户在确认 Windows 交互验收范围后明确要求“那先merge吧。”本次按用户决定归档，保留产品验收限制。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 归属、锁、强制回收和轮换 | change-code-review 独立 full + closure | pass | 见下方 C1–C3。正常 CLI、用户停止偏好不变 |
| 契约校对 | change-code-review 独立 patch | aligned | 保留关窗常驻及 Global 中断恢复，无模型权限扩展 |
| 关窗、退出、重开 | product-journey-review 独立实测证据复核 | inconclusive | 见 [实测记录](M1/verification.md)，User-Waived: 用户知悉实机验证缺口后要求先合入，Windows 交互、系统关机重启、物理托盘入口及响应与重开波动留作后续验收 |

## Findings 与关闭

- C1，Critical，Windows 代码路径。旧 PID 可令崩溃退避中的任务拒绝停止。修订后只向定义与实例均已验证的 Desktop 任务发出停止当前 Job 请求，保留普通 CLI 身份检查。独立源码复核关闭，原生测试未在本机执行。
- C2，Critical，macOS 已复现。只杀 Gateway 组令独立成组的 DSH 被 PID 1 收养。复用 terminateRuntimeTree，在核实受管启动、命令、组和出生时间后冻结并回收子树。独立复核挂起的真实 DSH 与 Gateway 均消失，另有独立组工具回归。
- C3，High，已复现。新令牌在第 7.5 秒返回时原候选七秒已退出。认证阶段改至第 8.75 秒，复审者重跑基线及最终候选均落盘，设计同步内部数字。

## 流程收口

- 最新 develop 的 ACP 会话身份恢复、Inbox 与 Work 修复不改退出信号。macOS 更新安装成功后也通过 shutdown_tx 进入同一路径，替换助手等原进程退出。未实际执行安装更新。
- 开放问题：User-Waived: 用户要求先合入，延后上述产品旅程补验，不视为实机验收通过。
- 临时服务与测试进程已停止。本次仅合入 develop，不部署。退出场景已归并到 docs/specs/im/desktop-client.md。

## CI 回归补验

最终 effective_base 为 b72e4857d，effective_through 为 39018d452。上游 Windows inspection 租约清理没有变更任务退出和恢复接口。独立 patch 复审 Approved，原产品旅程的证据缺口保留。

- b73f3bd17 的后端 1/6 在同一子会话重启时产生额外审批。关机时仅出队一条子任务完成通知，泛化续办令旧工作重开。首修排除所有未进入模型步骤的出队，又会漏掉再次退出时已出队的真实交办和续办提示。
- 以 inputIdsForTurn 还原实际出队，排除没有真实交办的纯完成通知。独立复跑 6 项通过，审批断言不变。三条合成事件测试覆盖判定和续办投递，不证明未入正文的原始交办逐字还原。

## 原生补验与最后集成

- 837c03dd7 仅调整 CI 冷启动准备期，专用退出截止时间和断言未变。两项独立复跑通过，旧版远端仅归档失败。
- 7f5badaf8 经独立 patch 复审 Approved，契约 aligned。明确退出在主线程跳过 NSWindow 动画，普通关窗原样。以 620d2f5fb 为 effective_base，f3cc76b6f 为 effective_through。上游 IM 无效交互卡片修复未改本机生命周期，更新 IM 后重跑原生消息旅程。
- 详见 [原生补验](M1/verification.md)。已补到 macOS 原生关窗后台接单、系统托盘菜单项、真实重开与会话回复。仍有慢样本及重开观察失败，未做物理点开托盘、Windows 用户侧交互或系统关机，产品旅程保留 Blocked (Inconclusive)。

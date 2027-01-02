# 设计审查

## Round 1

- reviewer: review_a，独立 Gate 2
- target: bugfix-1253-worker-policy，e5c7f5e80 工作树的 incident、design、specs/gateway/spec 与 M1-fix 骨架
- review_mode: full
- mode_reason: 首轮全量审查
- started_at: 2026-12-29T23:29:00+08:00
- completed_at: 2026-12-29T23:31:17.5000544+08:00
- duration: 138 秒
- Verdict: Issues Found (0 CRITICAL / 1 WARNING)

### Coverage 与证据

- 现状与用户目标。Node configuration.ts:348–366 在开放项外补主引擎，worker-catalog-service.ts:403–409 热更新又按节点全量赋值。CLI cli-worker-policy.ts:27–56 在空集时可放行请求。明确区分缺失旧目录与已知无候选、同款仅在兼容开放集合内优先、显式首选失效不换人，能保持 Super 下限、Native 休眠策略及在途工作。
- 组装与职责。apps/node/src/runtime-hosts.ts:231 装配 CliMainRuntime，后者在 :963 接目录并在 :2468 创建 LocalCliWorkers。cli-workers.ts:433 仅对显式策略以空目录校验且未消费解析值。复用 drivers/policy.ts:377 及 product-contracts 纯函数可对齐 DSH global-mode.ts:73，避免重复模型判定。worker-approvals.ts:80–96 按申请分支取名可修正主名称串入，绑定与权限保持原通路。无新增依赖、迁移或并行冲突。
- Context 设计。主 Agent 实际看到 host-gateway.ts:415 的 start 与可选 runtime、model、reasoning_effort。省略模型时应按已允许默认启动，撤销后新 start 明确拒绝，原 send 继续可用。M1 应对照真实模型首次调用、拒绝后的下一请求与运行参数，不能假定 CLI 已开放 DSH 的 list_runtimes。审查安排含真实模型与旅程。
- 前端设计。Web worker-policy-field.tsx:293–317、:410 与 Swift AgentWorkerPolicyView.swift:409 的首改应快照当前摘要，AgentModels.swift:305 的切换不得把空策略变回继承。既有选择器和审批卡恢复既定行为，无需另做原型。无基线画面，视觉与操作尚未验收。Runbook 的 Web / iOS 录屏需能直接辨别首改前后同一首选、空集恢复方式与异名申请者。
- M1 单组可覆盖四项行为、热更新与权限回归。缺模型或端侧实测时须保留未验证状态。契约归并见 R1-W1。

### 历史问题闭环

首次审查，无旧项。

### Issues

- R1-W1（WARNING）specs/gateway/spec.md 的 MODIFIED 标题在 current 包入口不存在。docs/specs/CONTRIBUTING.md 要求镜像真实 target。当前 gateway/agent-capabilities.md:1542 与 im/agents-nodes.md:1421 分别约定继承优先 DSH 与默认摘要，两处仍会要求外部主引擎优先内置，按现 delta 直接归并将保留冲突且遗漏既有场景。请在对应 area 镜像修改原 Requirement，保留仍适用的校验和界面场景。仅恢复既有模型与审批承诺时可引用现行条款。

### Recommendations

- R1-R1 在冷探测尚未完成时也检查撤销。worker-catalog-service.ts:423–459 的广播受 probesWarm 影响，drivers/policy.ts:119 在无 enabled 项时会回退到配置，验证应能区分明确空集和旧版缺失。

### Author Resolutions

- R1-W1 accepted。镜像两个具体 area 原条款及既有场景，修正继承、首改和兼容集合，审批和模型校验沿用现行保证。

## Round 2

- reviewer: review_a，独立 Gate 2
- target: bugfix-1253-worker-policy，e5c7f5e80 工作树修订的两个 area delta 及设计验收安排
- review_mode: delta
- mode_reason: 修复归并目标并调整平台验证深度，未变更生产接口或里程碑
- retained_from: Round 1，沿用现状、用户边界、模块职责、真实模型证据要求和 M1 范围
- started_at: 2026-12-29T23:32:01+08:00
- completed_at: 2026-12-29T23:32:25.1511027+08:00
- duration: 24 秒
### Verdict

Approved (0 CRITICAL / 0 WARNING)

### 历史问题闭环与 Coverage

- R1-W1，Author Resolution accepted，closed。已核实旧包入口 delta 移除。specs/gateway/agent-capabilities.md 与 current :1542 同题，保留动态跟随及显式校验两场景。specs/im/agents-nodes.md 与 current :1421 同题，保留摘要、定制、失效、Native 和 PA 五场景。两处均在兼容开放集合内优先同款，并覆盖 Super 下限和首次定制。替换内部排序或表单投影方法仍能满足用户结果。
- 资源与验证。scripts/e2e-up.sh 和 e2e-down.sh 支持所列 daily 与工作树路径参数。docs/development/frontend-experience.md:14 支持既有控件默认值用 Swift 编译和回归、Web 录制共享旅程。iOS CI 入口见 .github/workflows/ci.yml:377、:501。仅确认计划可执行，未据此声称平台编译、视觉或真实模型验收通过。

### Issues

无。

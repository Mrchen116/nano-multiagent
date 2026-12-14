# 百 PR 规模 CI

## 现状和决定
现有 workflow concurrency 在 develop 同组运行时仅保留最新 pending，已具备合批能力，但每批始终全量。保留串行和 PR 自动取消，不改 main、merge_group 的全量语义。仅 develop push 以 gh api 只读查询本仓 ci.yml 最近成功 develop push 的 SHA，校验为当前提交的严格祖先，用现有 git 完整差异分流累计变化。无可信基线、API 失败、未知路径全量。每跨 10 个 first-parent 提交计数边界额外全量，批次跨界也覆盖。非 PR 无候选包，原生契约不得因包输出而跳过。保留 tooling。归档作为 PR changes 前置，非 PR 允许 skipped。

PR 和增量批次将普通 product-contracts/src TS 和 contract-inventory TS 保持全部测试含 iOS journey，只在没有其他 archive 风险时省去重复 Release archive。混合 diff 先独立判断其余路径并取并集，保留工程、生成器、未知、构建配置兜底。仅既有 Nano 文档 Skill references 下原地编辑的普通 Markdown 免三包，仍跑基础及原生契约，新增删除改名和其他资产照旧，验证 tracked_release_assets 收录。保留发行工作流。iOS 保持一次编译，将专用模拟器 boot 延后到编译后，避免安装和编译资源竞争，保留重试边界、清理与全部断言。

## 验收
回放真实 first-parent 差异并给出 100 次负载估算，纯文档百次顺序合入最多 10 次全量（基线有效），归档失败不占用原生资源。以远端 PR 验证工作流并分离排队与执行，iOS 目标低于历史 22.1 分钟，披露样本与未达项。仅开发 CI 调度，no spec delta，更新 testing.md。无产品行为、模型信息或发行物变化，无录屏或迁移。
## 本次审查安排
| 编组 | 能力 | 阶段 | 问题与证据 |
|---|---|---|---|
| CI | change-code-review | 实施后 | 工作流语义、真实历史回放、故障与混合路径测试、保留原生保护 |
## Milestones
| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1-ci | 无 | 单组 | CI workflow、scope、iOS CI、测试及 testing | [reviewer] 连续合入覆盖与 PR 关键路径 [worker] 差异回放、契约测试、远端运行 |

### 同负载验收
用 fa46c369f 结束的 100 个 first-parent 变化作为固定混合样本，比较旧/新 PR (逐项)、develop (逐项及每四项一批) 的原生作业数及按同一历史中位数估的 Mac 分钟。包含十提交兜底，不将合批本身计作新增收益。目标逐项 develop Mac 用量降低至少 25%，PR 归档失败零原生，PR 共享 TS 降低 archive 开销。额外核对 #763 的实际变更。以同含 journey 的托管运行比较安装、编译、两阶段测试及 iOS 作业总时长，区分排队与执行；若缺证或总时长回退则不保留 boot 调整，单样本仅报告观察。同步 change-workflow.md 后端依赖说明。保留原生应用行为，只有 CI 运行方式变化。

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| Web | platform-exempt | 保留前端路由测试 |
| Desktop (macOS) | platform-exempt | 契约与候选包选择 |
| Desktop (Windows) | platform-exempt | 原生补位和候选包选择 |
| iOS | platform-exempt | 原有测试与旅程，调整模拟器时序 |
| Node (macOS / Windows / Linux) | platform-exempt | 不改节点，保留安装器验收 |

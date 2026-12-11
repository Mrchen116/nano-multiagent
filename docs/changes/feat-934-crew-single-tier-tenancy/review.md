# feat-934: 独立审查与交付记录

## 范围与版本

- 范围：一个 IM 服务一个团队、准入/对象隐私、迁移、Web/Desktop/iOS 加入体验与随包手册；按 design 的 G1/G2/G3 编组。
- executed_base: `d88e1b320`；目标分支 `preview/desktop-solo-all-phases`，2026-12-12 已重新 fetch 确认未前移。
- M1 validated_at: G1 `f174a81be`，G2 `54b4f6acf`，G3最终真实包 `ac303c3d8`；实际版本差异与补验见 [M1 review](M1/review.md)。M1 已 Approved。
- M2 Context validated_at: `e5a6b3626`，两份随包参考手册已冻结并投影到活的隔离 PA；独立真实问答进行中。
- 整体结论：M2 实施和审查进行中，尚未交付或归档。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| M1 单层权限、迁移、准入与跨团队功能 | change-code-review；feat934_m1_code_review；独立 full+closure | pass | f174a81be 无存活 findings，模型导入修复/部署顺序已复核；详见 M1 review |
| M1 默认范围与随包手册实际可见内容 | agent-context-review；feat934_m1_context_review；独立 full+closure | pass | DSH实际手册读取+回复；Solo Codex CLI真实创建owner_only；详见 M1 review |
| M1 指定真实旅程与全端体验 | product-journey-review + frontend-experience-review；feat934_m1_journey_review；独立 full+closure | pass | 真实 macOS 包、共享Web、iOS模拟器与Docker原始CI；ac303c3d8模型导入复验成功 |
| M2 加入体验代码、契约与最终delta | change-code-review；待冻结后派发 | pending | 实施进行中 |
| M2 随包加入指引实际可见与理解 | agent-context-review；feat934_m1_context_review；独立 delta | pending | 真实隔离PA问答进行中，e5a6b3626 |
| M2 加入/等待/审批/恢复与原型对照 | product-journey-review + frontend-experience-review；待最终安装包后派发 | pending | 必须真实macOS包、Web1280/390与原生iOS；未以单测替代 |

## Findings 与关闭

M1 历史问题与完整关闭证据保存在 [M1 review](M1/review.md)，无存活项。M2 尚未结束独立验收，不能提前判定无问题。

## 流程收口

- 重要目标和关键设计覆盖：M1 已完成；M2 实施中。
- 开放问题 / pending / inconclusive：M2 G1/G2/G3 尚未收口。
- 最终 delta 校对：待 M2 验收后统一归并 15 份 delta，并由 G1 校对。
- 版本变化后保留 / 补验：按真实 diff 判定，见每项记录；不以提交号改变机械重跑全部。
- 关键旅程录屏：M1证据保存在 `/Users/czj/.cache/nano-evidence/journeys/feat-934-m1-g3/`；最终M2三条关键旅程待录制。
- 测试资源：root 持有 daily IM52829 与专属模拟器，M1旧Desktop已停止，原始数据/录屏保留供M2复用。必要审查完成前不停止其依赖现场。
- 交付范围：完成 unit 后提交到用户指定 preview 目标的 draft PR，等待必需CI；不自动合并，不部署生产。worktree在PR合入前保留。

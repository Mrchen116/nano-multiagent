# chore-961 跨端场景防遗漏设计

> 对齐 motivation.md v1

## Changelog

2026-12-14（M1）根据独立代码审查补入请求层入口。原生创建在既有隔离 IM 上进一步点击提交，使用与 IM 测试相同的合成节点目录与回执核实 Codex 引擎、自动签名意图和创建完成状态。仍不调用实际 CLI 或发行服务。

## 现状分析

- 涉及范围为 scripts/check_platform_parity.py、ci_change_scope.py、ci.yml 和对应测试。当前 Web 的 native-sync 可由共享包满足，iOS 可由生成 JS 满足，豁免提前返回。
- 沿用五端矩阵和 review.md、现有工作树隔离规则。指定的 chore 编号未在文档、归档及平台门禁登记，按同一 Full 规则接入。
- 复用 Chromium team-membership、iOS contract-server 的真实 IM、NanoIMJourney、Swift 单测、前端 Vitest、IM 代建与 DSH 模型请求测试。只测试现有产品，不改变工具和模型输入。
- feat-951 为历史反例。#738 已修复引擎推荐、签名和帮助，#737、#739 已补统计与原生创建，作为现行回归基线。

## 架构总览

在已有 Python 选路脚本集中定义找人、创建与引擎、统计、设置保存的关键生产入口和测试投影。五端脚本使用相同映射做改动对账。CI 的变化检测输出额外场景开关，在既有 job 内执行，无新服务框架。

## 关键决策与接口数据流

1. 按明确的业务入口匹配，包含共享契约、IM 处理器、Web 与原生视图、相关 PA 工具和随包帮助。测试、文档、生成物及无关同目录文件不算业务实现。原有 native-sync 对 Web/iOS 要求实际客户端源码。场景检查先于全局豁免，不让 shared、platform-exempt 或 PR 声明跳过。
2. 每个受影响场景分端核对。没有同场景消费端改动时，允许在本单 review.md 结果表按场景和端列 retained、对应现有可执行测试路径及保留理由。路径须属于该场景和端且存在，CI 仍实际跑测试。开发者能从报错看到要补哪一项。无需制造客户端空改。常规矩阵规则仍独立适用。PA 工具与帮助通过真实请求中的参数、随包 Skill 和手册的关键约束以及服务端调用结果联合验证，不把自然语言相似度当作正确性证明。
3. 相关 PR 打开 Web、iOS 测试和选定的 Journey，创建/设置相关同时覆盖 PA 测试。沿用原有全量和失败兜底，普通聊天、纯文档不扩展范围。复用 iOS 安装和编译缓存，在独立临时 IM 和专属模拟器上运行指定 UI 测试，验证可搜索进入真人资料、创建草稿及统计选择实际保存/撤回，校验服务端观察防止零执行。Web 用浏览器进入真人资料。引擎的可用性、切换、设置保存失败及代建用现有组件、Swift 和真实 IM 处理器测试覆盖。无真实 Gateway、付费模型或发行包依赖。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| Web | shared | 现有界面无改动 | Chromium、Vitest |
| Desktop (macOS) | shared | 主窗口复用 Web | Web 结果与原宿主检查 |
| Desktop (Windows) | shared | 主窗口复用 Web | Web 结果与原宿主检查 |
| iOS | platform-exempt | 仅改检查与测试，客户端产品无变更 | NanoIMTests、NanoIMJourney |
| Node (macOS / Windows / Linux) | platform-exempt | 未改节点 | 原有契约与 PA 测试 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 门禁及执行 | 历史反例能否被发现、未改端能否正确复用、真实执行与 CI 范围是否一致 | change-code-review 实施后 | 核对 Git 样本、测试、选路输出、隔离 IM 上 Chromium 及 XCUITest 原始日志，位置见交接 |

只改变开发检查，不引入产品旅程或交付载体，不改变产品 UI 或模型 Context，无需原型、产品录屏或产品专项。

## 契约层增量 (delta-spec)

no spec delta。沿用 docs/specs/im 下 ios-client、personal-agent、agents-nodes 和 usage-telemetry 现行保证。维护者规则归入开发流程。

## 风险与回退

明确映射无法自动理解新功能或任意文案，入口迁移须同步更新。场景级保留理由由独立审查核真。失败时检查对应业务测试和选路，必要时回退本单。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。使用 Python 3.12 dev 依赖、pnpm、前端 npm ci 与 Chromium、Xcode 26.4 和独立 iOS 模拟器。pytest 运行选路、归档、平台检查用例。用 git diff 回放 feat-951 和已修复样本，比较真实分支 CLI 输出。按 CI 的前端浏览器和 iOS 旅程命令运行，监听器使用回环随机端口和临时库，命令退出时回收。保留本机日志供复核。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-journeys | 按场景验证跨端遗漏 | 无 | 单组 | 检查、CI、相关测试与开发说明 | [reviewer] 反例指明遗漏，合法保留和无关变更不误拦，关键结果有可执行验证。[worker] 历史差异回放、选路与门禁正反测、浏览器和原生 UI、组件与 PA 回归、文档检查通过。 |

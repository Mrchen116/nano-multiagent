# bugfix-1099 配置检查前置计时与初始化边界

对齐 incident.md v1

## Changelog

## 现状分析

### 涉及范围
只修改 packages/dsh-integration/tests/configuration-inspection-deadlines.test.ts，短期使用分支独占的 Windows 取证工作流。产品入口由 Node 配置检查经 ConfigurationInspector.run、RuntimeClient、生产进度 preload、runtime.health 和 initialize 组成。

### 既有约束
不改产品和现有 CI，不扩大测试全局时限，不模拟健康回包、进度、时钟或进程。保留全部原场景及断言。避开 #887 文件，不重跑 Windows 全片。

### 可复用能力
复用现有 NODE_OPTIONS preload 在真实子进程收到 initialize 帧时延迟，沿用真实计时、onLog、临时根目录、afterEach 和真实终止流程。复用公开 inspectionTimeouts(false) 取得较短的托管 POSIX 测试基准，两系统都受相同的严格测试预算约束。Windows 默认预算另有原用例检查。

### 相关历史
#879 区分加载进度与初始化，#884 将阶段和原因绑定。此次只修复复现时序。#880 和 #885 的证据边界见 incident.md。

## 架构总览
测试控制的等待位于输入帧到达后。运行时仍由现有 Inspector 启动，实际加载完成、初始化完成或失败、回收均来自真实事件与目录。无新进程接口。

## 关键决策

- **让前置加载有真实上报机会。** 使用 7 秒静默和 20 秒启动总上限。5000 ms 进度上报早于静默期限，保留原 25 秒单测上限。取消和未受管执行等其他时钟不变。
- **增强初始化判别。** 成功时帧延迟 8 秒，要求 loaded 到 ready 跨过完整 7 秒且不少于原 3 秒，无失败并返回工具。挂起延迟超过总上限，要求 loaded 到失败超过 7 秒，失败为 initialize / startup_limit，按实际启动起点核实达到 20 秒且不因进入 initialize 重置总预算。保留原无进展 400 ms、慢加载硬上限、有进度通过、调用者截止和扩展上限。增加真实初始化期间取消，并验证临时目录回收。
- **原始证据。** 在隔离副本或内存将 initialize 错误切回静默超时，验证新测试明确拒绝。定向 Windows 2025 使用全新托管 runner、Node 24.22.1、pnpm 冻结安装和定向构建，限定自身分支 push、contents read，运行完整目标文件，输出阶段耗时和回收证据。验证后删除临时工作流，核对测试与产品 diff 不变。

## 接口与数据流
测试请求 → 冷启动和真实进度采样 → health 停止采样并记录 loaded → initialize 帧注入阻塞 → ready / operation_failed → 清理。取消路径在加载完成后触发 AbortSignal，等待最终释放。检查宿主调度与阶段断言独立，失败按实际阶段报告。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响与验证投影 |
|---|---|---|
| Web | platform-exempt | 无客户端、展示或协议改动 |
| Desktop (macOS) | platform-exempt | 无宿主改动，底层 Inspector 在本机测 |
| Desktop (Windows) | platform-exempt | 无宿主改动，底层 Inspector 由 windows-2025 实跑 |
| iOS | platform-exempt | 无移动侧改动 |
| Node (macOS / Windows / Linux) | shared | 共用 integration 实现，本机与 Windows 实跑，Linux 由后端 CI 覆盖 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 时序回归 | 测试能否实际进入初始化、识别旧误用、保住各阶段与回收 | change-code-review 实施后 | 读基线与 Windows 原始日志，核对真实进程、反例、耗时、取消和清理，对照最终树与临时工作流版本 |

仅已有测试的时序修复，无新增用户旅程、界面、模型上下文、随包 Skill 或安装交付，不做原型和录屏。

## 契约层增量 (delta-spec)
gateway/agent-capabilities.md 的配置检查、临时租约与加载进度条款不变，no spec delta。没有新增线上行为。

## 风险与回退
高负载仍可能真实超时。保留实际阶段、预算和断言，不以重试遮盖失败。可回退测试修改。

## 一次性部署迁移
无。

## Runbook for Reviewer
无常驻服务。冻结安装依赖，pnpm --filter '@nano/dsh-integration...' -r build，pnpm exec vitest run packages/dsh-integration/tests/configuration-inspection-deadlines.test.ts --reporter=verbose。测试自建临时目录与子进程并自行回收。原始日志在 /private/tmp/nano-1099-evidence 和对应 GitHub Actions，复核 Windows 运行 SHA 及最终测试内容。无需真实凭据。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 配置检查时钟 | 无 | A | 期限测试和临时取证 | [reviewer] 慢初始化成功、挂起和取消有界、清理不变；[worker] 真实 Windows 与本机完整目标文件通过，反例生效，保留既有保护，移除临时工作流并核对生成契约、inventory 和适用门禁 |

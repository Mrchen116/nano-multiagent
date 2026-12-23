# perf-1122 工作区首次挂载去重 — 技术方案

## 现状分析与架构总览

3823f183c 的 workspace-tools.ts 中 create 已用当前 resolution 初始化 owner 独占的 PluginPackages。DSH watchConfig 监听已有文件时也分发 add。attach 在加入 mount 后通过 runExclusive 重新读取整个 profile。管理命令也可经 directContext 延迟创建 owner，不能整体禁用无挂载刷新。

## 关键决策与接口数据流

1. 两次 watchConfig 注册共享局部初始化标志，注册期间跳过无消费者的回调，两者完成立即放行，保留 changing 防止管理事务中间写入激活。首次 attach 不使用创建时缓存，仍显式刷新以覆盖注册窗口改写。注册后即使尚无 mount 也保留原有响应。
2. owner 私有发布方法按 app-boot 的 JSON.stringify([localPackageNames, entries, linkedRoots]) 比较完整有序数据与当前 resolution，变化才走公开 replace，成功后记录。首次已有表作为对照。先发布 retained，再更新树、审计、等待退休 fiber.inertia，最后发布 next；两处分别判等。不得短路刷新其余部分，同路由的 patch 仍需生效。无共享缓存，无额外依赖。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无网页和接口变化 |
| Desktop (macOS) | platform-exempt | 无宿主改动 |
| Desktop (Windows) | platform-exempt | 无宿主改动，整机计时另由主线程联验 |
| iOS | platform-exempt | 无客户端协议变化 |
| Node (macOS / Windows / Linux) | shared | 共用工作区逻辑，运行真实插件测试，平台 CI 按原选路 |

## 契约层增量 (delta-spec)

no spec delta。docs/specs/gateway/agent-capabilities.md 的 plugin_manager 安装、权限、可见性和诊断保持不变。不改模型可见内容、界面、跨进程协议或交付载体。

## 风险与回退

遗漏配置变化或提前释放映射时回退本项。无部署迁移、前端原型或 CI 调整。

## 本次审查安排与 Runbook for Reviewer

独立设计审查核对 DSH 公开接口、注册时序和管理路径。独立代码与性能复核同组，在本工作树用 vitest 运行 workspace-tools 测试，对比旧版与新版首挂载计数，核对真实配置编辑、外部插件、隔离与清理顺序，检查未改产品预算。不以固定耗时或受控模型为验收条件。

## Milestones

M1 单次交付两个去重点及回归。稳定首挂载一次刷新、零重复发布，真实变更仍生效，相关测试和类型检查通过后独立复核。
